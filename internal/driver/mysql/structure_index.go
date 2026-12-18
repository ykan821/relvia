package mysql

import (
	"context"
	"database/sql"
	"fmt"
	"sort"
	"strconv"
	"strings"

	"github.com/ykan821/relvia/internal/domain"
)

// indexKindWord maps statistics' index_type to the DDL spelling:
// statistics reports RTREE for SPATIAL indexes while DDL (and SHOW
// CREATE) spell SPATIAL. Mapped once at the read path so the plan
// compare, the display echo, and the render all speak one word.
func indexKindWord(kind string) string {
	if kind == "RTREE" {
		return "SPATIAL"
	}
	return kind
}

// indexPart is one key part of a current index: either a column (possibly
// prefix-length, possibly descending) or a functional expression
// (8.0 functional index, read verbatim).
type indexPart struct {
	Column     string // "" for a functional part
	Prefix     *int   // sub_part; nil = whole column
	Desc       bool   // collation == "D"
	Expression string // verbatim server text; "" for a column part
}

// indexDefinition is one current index read whole: every attribute a
// DROP+ADD redefine must re-name to survive (the same mind as
// columnDefinition for MODIFY).
type indexDefinition struct {
	Name      string
	Primary   bool
	Unique    bool
	Kind      string // indexKindWord(statistics index_type): BTREE/HASH/FULLTEXT/SPATIAL
	Parts     []indexPart
	Invisible bool
	Comment   string
}

// indexDefinitionOrder reads the table's index names in definition
// order from SHOW CREATE TABLE: information_schema.statistics carries
// no creation-order column, and the alphabetical read order would
// reshuffle the grid on every add and rename. Names missing from the
// body (a concurrent DDL between the two reads) rank to the end.
func (conn *Conn) indexDefinitionOrder(ctx context.Context, exec catalogExecutor, schema, table string) (map[string]int, error) {
	ddl, err := conn.showCreateTable(ctx, exec, schema, table)
	if err != nil {
		return nil, err
	}
	return indexDefinitionOrderOf(ddl), nil
}

// indexDefinitionOrderOf extracts index names from a SHOW CREATE TABLE
// body in definition order (the KEY clause lines' first appearance).
func indexDefinitionOrderOf(create string) map[string]int {
	order := make(map[string]int)
	next := 0
	for _, line := range strings.Split(create, "\n") {
		line = strings.TrimSpace(line)
		keyword := ""
		for _, candidate := range []string{"PRIMARY KEY ", "UNIQUE KEY ", "FULLTEXT KEY ", "SPATIAL KEY ", "KEY ", "CONSTRAINT "} {
			if strings.HasPrefix(line, candidate) {
				keyword = candidate
				break
			}
		}
		if keyword == "" {
			continue
		}
		start := strings.IndexByte(line, '`')
		if start < 0 {
			continue
		}
		end := strings.IndexByte(line[start+1:], '`')
		if end < 0 {
			continue
		}
		name := line[start+1 : start+1+end]
		if _, seen := order[name]; !seen {
			order[name] = next
			next++
		}
	}
	return order
}

// sortByDefinitionOrder ranks items by SHOW CREATE's KEY clause order
// (indexDefinitionOrder's map). Names missing from the body rank last,
// so an index a concurrent DDL adds between the two reads lands at the
// end instead of reshuffling the grid.
func sortByDefinitionOrder[T any](items []T, nameOf func(T) string, order map[string]int) {
	rank := func(name string) int {
		if position, ok := order[name]; ok {
			return position
		}
		return len(order)
	}
	sort.SliceStable(items, func(i, j int) bool {
		return rank(nameOf(items[i])) < rank(nameOf(items[j]))
	})
}

// indexDefinitions reads the table's current indexes with every definition
// attribute, ordered by definition order then key position — one
// statistics row per key part, grouped under the repeated index name.
// Same pinned connection discipline as columnDefinitions.
//
//nolint:cyclop,funlen // scan plumbing plus the modern/legacy query pair
func (conn *Conn) indexDefinitions(ctx context.Context, exec catalogExecutor, schema, table string) ([]indexDefinition, error) {
	modern, err := conn.modernStatisticsColumns(ctx)
	if err != nil {
		return nil, err
	}
	// The 8.0-only columns (is_visible, expression) get fixed defaults
	// on the legacy read (5.7 / MariaDB: always visible, no functional
	// parts) so one scan shape serves both versions.
	statsQuery := `SELECT index_name, non_unique, index_type, column_name, sub_part,
		       collation, NULL, 'YES', index_comment
		FROM information_schema.statistics
		WHERE table_schema = ? AND table_name = ?
		ORDER BY index_name, seq_in_index`
	if modern {
		statsQuery = `SELECT index_name, non_unique, index_type, column_name, sub_part,
		       collation, expression, is_visible, index_comment
		FROM information_schema.statistics
		WHERE table_schema = ? AND table_name = ?
		ORDER BY index_name, seq_in_index`
	}
	rows, err := exec.QueryContext(ctx, statsQuery, schema, table)
	if err != nil {
		return nil, conn.wrapQueryError(err)
	}
	defer rows.Close()

	definitions := make([]indexDefinition, 0)
	for rows.Next() {
		var name, indexType, visible string
		var nonUnique int
		var column sql.NullString
		var subPart sql.NullInt64
		var direction sql.NullString
		var expression sql.NullString
		var comment sql.NullString
		if err := rows.Scan(&name, &nonUnique, &indexType, &column, &subPart,
			&direction, &expression, &visible, &comment); err != nil {
			return nil, fmt.Errorf("mysql: scan index definition: %w", err)
		}
		// A functional key part reports no column: true SQL NULL on some
		// builds, the four-character string "NULL" on others — both mean
		// the part is an expression.
		part := indexPart{Desc: direction.Valid && direction.String == "D"}
		if column.Valid && column.String != "NULL" {
			part.Column = column.String
			part.Prefix = prefixLength(subPart)
		} else {
			part.Expression = expression.String
		}
		if last := len(definitions) - 1; last >= 0 && definitions[last].Name == name {
			definitions[last].Parts = append(definitions[last].Parts, part)
			continue
		}
		definitions = append(definitions, indexDefinition{
			Name:      name,
			Primary:   name == "PRIMARY",
			Unique:    nonUnique == 0,
			Kind:      indexKindWord(indexType),
			Parts:     []indexPart{part},
			Invisible: visible == "NO",
			Comment:   comment.String,
		})
	}
	order, err := conn.indexDefinitionOrder(ctx, exec, schema, table)
	if err != nil {
		return nil, err
	}
	sortByDefinitionOrder(definitions,
		func(definition indexDefinition) string { return definition.Name }, order)
	if err := rows.Err(); err != nil {
		return nil, conn.wrapQueryError(err)
	}
	return definitions, nil
}

// prefixLength converts sub_part into a pointer: NULL and 0 both mean
// the whole column.
func prefixLength(subPart sql.NullInt64) *int {
	if !subPart.Valid || subPart.Int64 == 0 {
		return nil
	}
	value := int(subPart.Int64)
	return &value
}

// --- planning ---------------------------------------------------------

// indexPlan is the secondary-index change the draft asks for, as
// rendered clause text. Emission order: drops, renames, adds (each
// sorted by name) — deterministic, so confirm_hash stays stable across
// unrelated draft touches.
type indexPlan struct {
	rename []string
	drop   []string
	add    []string
}

func (plan indexPlan) clauses() []string {
	clauses := make([]string, 0, len(plan.drop)+len(plan.rename)+len(plan.add))
	clauses = append(clauses, plan.drop...)
	clauses = append(clauses, plan.rename...)
	clauses = append(clauses, plan.add...)
	return clauses
}

func (plan indexPlan) empty() bool {
	return len(plan.drop) == 0 && len(plan.rename) == 0 && len(plan.add) == 0
}

// indexKindValues are the staged kinds the wire accepts, mapped to
// the DDL words. BTREE is the default and never spells out.
var indexKindValues = map[string]string{
	"btree": "BTREE", "hash": "HASH", "fulltext": "FULLTEXT", "spatial": "SPATIAL",
}

// hashKindEngines are the engines that actually store a HASH index;
// elsewhere the parser accepts USING HASH and silently stores BTREE —
// a phantom diff on the next plan, so the plan refuses up front.
var hashKindEngines = map[string]bool{"MEMORY": true, "NDB": true}

// indexChanges resolves the draft's index rows against the current
// secondary indexes. Whole-grid semantics: a current index no draft row
// claims is dropped; a claimed row whose definition changed renders a
// DROP+ADD pair; a name-only change renders RENAME INDEX. Column
// renames pass through key parts (MySQL rewrites them on column
// rename), a dropped column shrinks untouched indexes the way the
// server would, and an explicitly edited part naming a missing column
// is refused.
func indexChanges(
	current []indexDefinition,
	draft []domain.StructureIndex,
	engine string,
	currentColumns []columnDefinition,
	steps []structureStep,
	backslashEscapes bool,
) (indexPlan, error) {
	// A nil draft carries no index edits at all (the field's absent
	// form); a non-nil slice is the target set, empty included.
	if draft == nil {
		return indexPlan{}, nil
	}
	if len(draft) == 0 && len(current) == 0 {
		return indexPlan{}, nil
	}

	// Column-side resolution: renames pass through key parts, drops
	// shrink them.
	renameMap := make(map[string]string, len(steps))
	dropped := make(map[string]bool, len(steps))
	for _, step := range steps {
		switch step.kind {
		case domain.StructureKindRename:
			renameMap[step.draft.Origin] = strings.TrimSpace(step.draft.Name)
		case domain.StructureKindDrop:
			dropped[step.column] = true
		}
	}
	currentColumnNames := make(map[string]bool, len(currentColumns))
	for _, column := range currentColumns {
		currentColumnNames[column.Name] = true
	}
	// The columns grid's final state: a renamed member's final name is
	// also a valid key-part target, a dropped member is not.
	for _, final := range renameMap {
		currentColumnNames[final] = true
	}
	for _, step := range steps {
		if step.kind == domain.StructureKindDrop {
			delete(currentColumnNames, step.column)
		}
	}

	currentByName := make(map[string]*indexDefinition, len(current))
	for index := range current {
		currentByName[current[index].Name] = &current[index]
	}
	claimed := make(map[string]bool, len(draft))
	for _, row := range draft {
		if row.Origin != "" {
			claimed[row.Origin] = true
		}
	}

	plan := indexPlan{}
	seen := make(map[string]bool, len(draft))
	for _, row := range draft {
		name := strings.TrimSpace(row.Name)
		if row.Origin == "PRIMARY" {
			return indexPlan{}, planConflict(domain.StructureReasonIndexPrimaryReserved,
				"PRIMARY is the columns grid's key marks, not an index row: "+name,
				map[string]any{"index": name})
		}
		if name == "" {
			return indexPlan{}, planConflict(domain.StructureReasonIndexNameEmpty,
				"index name is empty", nil)
		}
		if seen[name] {
			return indexPlan{}, planConflict(domain.StructureReasonIndexNameExists,
				"duplicate index name in the draft: "+name,
				map[string]any{"index": name})
		}
		seen[name] = true
		currentRow := currentByName[row.Origin]

		// --- validation gates ---------------------------------------

		// Kind: staged text maps to the DDL word; "" means untouched.
		stagedKind := indexKindValues[strings.ToLower(strings.TrimSpace(row.Kind))]
		if row.Kind != "" && stagedKind == "" {
			return indexPlan{}, planConflict(domain.StructureReasonIndexKindInvalid,
				"unknown index kind: "+row.Kind, map[string]any{"index": name})
		}

		// FULLTEXT/SPATIAL cannot be unique; HASH only stores on the
		// engines that have it (elsewhere USING HASH silently stores
		// BTREE — a phantom diff on the next plan). A current HASH index
		// proves its engine already stores one.
		if uniqueStaged(row.Unique) && (stagedKind == "FULLTEXT" || stagedKind == "SPATIAL") {
			return indexPlan{}, planConflict(domain.StructureReasonIndexKindUnique,
				"a FULLTEXT/SPATIAL index cannot be unique: "+name,
				map[string]any{"index": name})
		}
		if stagedKind == "HASH" && engine != "" && !hashKindEngines[engine] &&
			(currentRow == nil || currentRow.Kind != "HASH") {
			return indexPlan{}, planConflict(domain.StructureReasonIndexKindUnsupported,
				"HASH indexes store only on MEMORY/NDB: "+name,
				map[string]any{"index": name, "engine": engine})
		}

		// --- part resolution ----------------------------------------

		// Staged parts resolve through the column-side resolution too:
		// renames pass through, and a dropped column leaves every part
		// list (staged or carried) — an ADD naming a column the same
		// ALTER drops would be an illegal statement. Absent parts carry
		// the current list; a present-but-empty list is an explicit clear
		// and the plan refuses it (an index needs at least one part).
		if row.Parts != nil && len(row.Parts) == 0 {
			return indexPlan{}, planConflict(domain.StructureReasonIndexPartsEmpty,
				"an index needs at least one key part: "+name,
				map[string]any{"index": name})
		}
		var parts []indexPart
		if len(row.Parts) > 0 {
			parts = make([]indexPart, 0, len(row.Parts))
			for _, wire := range row.Parts {
				if wire.Expression != "" {
					parts = append(parts, indexPart{
						Expression: wire.Expression, Desc: wire.Desc,
					})
					continue
				}
				column := strings.TrimSpace(wire.Column)
				if dropped[column] {
					continue
				}
				if resolved := renameMap[column]; resolved != "" {
					column = resolved
				}
				if !currentColumnNames[column] {
					return indexPlan{}, planConflict(domain.StructureReasonIndexColumnMissing,
						"index part names a missing column: "+wire.Column,
						map[string]any{"index": name, "column": wire.Column})
				}
				var prefixPtr *int
				if wire.Prefix > 0 {
					value := wire.Prefix
					prefixPtr = &value
				}
				parts = append(parts, indexPart{Column: column, Prefix: prefixPtr, Desc: wire.Desc})
			}
		}

		// --- classification -----------------------------------------

		if row.Origin == "" {
			// A new index: the staged parts (or the BTREE default) are
			// the whole definition.
			if len(parts) == 0 {
				return indexPlan{}, planConflict(domain.StructureReasonIndexPartsEmpty,
					"an index needs at least one key part: "+name,
					map[string]any{"index": name})
			}
			if err := gateIndexExpressions(row, name, backslashEscapes); err != nil {
				return indexPlan{}, err
			}
			plan.add = append(plan.add, renderAddIndexClause(
				row, name, effectiveKind(row.Kind, ""), effectiveUnique(row.Unique, false),
				nil, parts, backslashEscapes))
			continue
		}
		if currentRow == nil {
			return indexPlan{}, planConflict(domain.StructureReasonIndexOriginMissing,
				"index no longer exists: "+row.Origin,
				map[string]any{"index": row.Origin})
		}

		// Effective definition: untouched fields carry the current ones;
		// the comparison baseline is the current parts after the
		// column-side projection (a renamed member or a shrunk list is
		// not the draft's edit — MySQL rewrites those parts itself).
		kind := effectiveKind(row.Kind, currentRow.Kind)
		unique := effectiveUnique(row.Unique, currentRow.Unique)
		if len(parts) == 0 {
			parts = shrinkParts(currentRow.Parts, dropped, renameMap)
			if len(parts) == 0 {
				// Every part left with its column: the server would
				// drop the index implicitly — spell the drop in the
				// plan instead of leaving it invisible.
				plan.drop = append(plan.drop, "DROP INDEX "+quoteIdent(row.Origin))
				continue
			}
		}

		definitionSame := kind == currentRow.Kind && unique == currentRow.Unique &&
			sameParts(shrinkParts(currentRow.Parts, dropped, renameMap), parts)
		nameChanged := name != row.Origin
		decorationsChanged := commentChanged(row, currentRow) || invisibleChanged(row, currentRow)
		switch {
		case definitionSame && !decorationsChanged && !nameChanged:
			// untouched
		case definitionSame && !decorationsChanged:
			// A rename carries no definition change; MySQL rewrites
			// the DDL.
			plan.rename = append(plan.rename,
				"RENAME INDEX "+quoteIdent(row.Origin)+" TO "+quoteIdent(name))
		default:
			// A definition or decoration change: MySQL has no in-place
			// rewrite for key parts, the kind, or the decorations —
			// the redefinition is a DROP+ADD pair, and the ADD carries
			// the final name and the full definition (decorations
			// included, current ones carried). The staged functional
			// parts render in this branch, so the clause-splice gate
			// runs here — an unchanged echo (whose staged parts render
			// nothing) stays ungated.
			if err := gateIndexExpressions(row, name, backslashEscapes); err != nil {
				return indexPlan{}, err
			}
			plan.drop = append(plan.drop, "DROP INDEX "+quoteIdent(row.Origin))
			plan.add = append(plan.add,
				renderAddIndexClause(row, name, kind, unique, currentRow, parts, backslashEscapes))
		}
	}

	// Whole-grid semantics: a current secondary index no draft row claims
	// is dropped (the plan review is the guard).
	for _, definition := range current {
		if definition.Primary || claimed[definition.Name] {
			continue
		}
		plan.drop = append(plan.drop, "DROP INDEX "+quoteIdent(definition.Name))
	}

	sort.Strings(plan.drop)
	sort.Strings(plan.rename)
	sort.Strings(plan.add)
	return plan, nil
}

// gateIndexExpressions runs the clause-splice gate (the one the check
// conditions run) on the row's staged functional parts — the parts a
// rendered ADD clause wraps in their own paren pair. Absent parts carry
// the current list, and current text is server-owned: it skips.
func gateIndexExpressions(row domain.StructureIndex, name string, backslashEscapes bool) error {
	for _, wire := range row.Parts {
		if wire.Expression == "" || validExpressionText(wire.Expression, backslashEscapes) {
			continue
		}
		return planConflict(domain.StructureReasonValueInvalid,
			"the index part expression is invalid: "+wire.Expression,
			map[string]any{"index": name, "field": "index_expression", "value": wire.Expression})
	}
	return nil
}

// effectiveKind merges the staged kind onto the current one: "" carries
// the current kind (or BTREE on an add — the server default). The staged
// text maps through indexKindValues; the unknown-word case was
// already refused in the validation gates.
func effectiveKind(staged, current string) string {
	if staged != "" {
		if folded := indexKindValues[strings.ToLower(strings.TrimSpace(staged))]; folded != "" {
			return folded
		}
	}
	if current != "" {
		return current
	}
	return "BTREE"
}

// effectiveUnique merges the staged unique onto the current one.
func effectiveUnique(staged *bool, current bool) bool {
	if staged != nil {
		return *staged
	}
	return current
}

// uniqueStaged reports a staged unique flip (nil = untouched).
func uniqueStaged(staged *bool) bool {
	return staged != nil && *staged
}

// shrinkParts projects a current part list through the column-side
// resolution: renamed members take their final names, dropped members
// leave the list.
func shrinkParts(parts []indexPart, dropped map[string]bool, renameMap map[string]string) []indexPart {
	shrunk := make([]indexPart, 0, len(parts))
	for _, part := range parts {
		if part.Expression != "" {
			shrunk = append(shrunk, part)
			continue
		}
		if dropped[part.Column] {
			continue
		}
		if resolved := renameMap[part.Column]; resolved != "" {
			part.Column = resolved
		}
		shrunk = append(shrunk, part)
	}
	return shrunk
}

// sameParts compares two part lists under the plan's normalization
// rules: prefix nil≡0, and expression text through the quote-aware
// type normalization.
//
//nolint:cyclop // one comparison per part attribute
func sameParts(current []indexPart, draft []indexPart) bool {
	if len(current) != len(draft) {
		return false
	}
	for index := range current {
		if current[index].Desc != draft[index].Desc {
			return false
		}
		if current[index].Expression != "" || draft[index].Expression != "" {
			if normalizeTypeText(current[index].Expression) != normalizeTypeText(draft[index].Expression) {
				return false
			}
			continue
		}
		if current[index].Column != draft[index].Column {
			return false
		}
		currentPrefix, draftPrefix := 0, 0
		if current[index].Prefix != nil {
			currentPrefix = *current[index].Prefix
		}
		if draft[index].Prefix != nil {
			draftPrefix = *draft[index].Prefix
		}
		if currentPrefix != draftPrefix {
			return false
		}
	}
	return true
}

// commentChanged/invisibleChanged report staged decoration edits.
func commentChanged(row domain.StructureIndex, current *indexDefinition) bool {
	if row.Comment == nil {
		return false
	}
	return *row.Comment != current.Comment
}

func invisibleChanged(row domain.StructureIndex, current *indexDefinition) bool {
	_, on, off := stageState(row.Invisible)
	if on {
		return !current.Invisible
	}
	if off {
		return current.Invisible
	}
	return false
}

// renderAddIndexClause spells one ADD INDEX clause: the UNIQUE prefix
// (the effective unique on a non-FULLTEXT/SPATIAL kind), the parts,
// then USING HASH only when the kind is HASH (BTREE is the default and
// FULLTEXT/SPATIAL take no USING), then COMMENT and INVISIBLE in the
// SHOW CREATE order. Untouched decorations carry the current ones (nil
// current on an add) — a DROP+ADD redefine that dropped the comment or
// the INVISIBLE flag would silently reset them, the very reset the
// full-definition render exists to prevent.
//
//nolint:cyclop // one block per attribute in SHOW CREATE order
func renderAddIndexClause(
	row domain.StructureIndex,
	name, kind string,
	unique bool,
	current *indexDefinition,
	parts []indexPart,
	backslashEscapes bool,
) string {
	head := "ADD "
	if unique && kind != "FULLTEXT" && kind != "SPATIAL" {
		head = "ADD UNIQUE "
	}
	switch kind {
	case "FULLTEXT":
		head += "FULLTEXT "
	case "SPATIAL":
		head += "SPATIAL "
	}
	head += "INDEX "
	body := make([]string, 0, len(parts))
	for _, part := range parts {
		body = append(body, renderIndexPart(part))
	}
	clause := head + quoteIdent(name) + " (" + strings.Join(body, ", ") + ")"
	if kind == "HASH" {
		clause += " USING HASH"
	}
	comment := ""
	if row.Comment != nil {
		comment = *row.Comment
	} else if current != nil {
		comment = current.Comment
	}
	if comment != "" {
		clause += " COMMENT " + quoteString(comment, backslashEscapes)
	}
	on, _, off := false, false, false
	if row.Invisible != "" {
		_, on, off = stageState(row.Invisible)
	} else if current != nil {
		on = current.Invisible
	}
	if on && !off {
		clause += " INVISIBLE"
	}
	return clause
}

// renderIndexPart spells one key part: `col`, `col`(10), `col` DESC,
// or the functional expression parenthesized once (the server's own
// verbatim text, GenerationExpression's precedent).
func renderIndexPart(part indexPart) string {
	if part.Expression != "" {
		text := "(" + part.Expression + ")"
		if part.Desc {
			text += " DESC"
		}
		return text
	}
	text := quoteIdent(part.Column)
	if part.Prefix != nil {
		text += "(" + strconv.Itoa(*part.Prefix) + ")"
	}
	if part.Desc {
		text += " DESC"
	}
	return text
}

// autoIncrementKeyCheck refuses a draft that would leave an
// auto_increment column with no key membership: the column must be a
// member of the primary key or of any surviving secondary index, in
// the run's final state (the 1075 refusal, locally provable). This is
// the union guard — primaryKeyChange's own check only sees PK
// membership.
//
//nolint:cyclop,funlen // membership bookkeeping: pk slots, index slots, column fate
func autoIncrementKeyCheck(
	current []columnDefinition,
	pk pkPlan,
	indexes []indexDefinition,
	draft []domain.StructureIndex,
	steps []structureStep,
) error {
	// The primary key's final membership — the draft's intended key,
	// whether or not the key itself changes (an unchanged key still
	// counts its members in).
	pkMembers := make(map[string]bool, len(pk.members))
	for _, name := range pk.members {
		pkMembers[name] = true
	}

	// Index membership: each surviving index's effective parts, through
	// the column-side resolution (renames pass through, drops shrink).
	renameMap := make(map[string]string, len(steps))
	dropped := make(map[string]bool, len(steps))
	for _, step := range steps {
		switch step.kind {
		case domain.StructureKindRename:
			renameMap[step.draft.Origin] = strings.TrimSpace(step.draft.Name)
		case domain.StructureKindDrop:
			dropped[step.column] = true
		}
	}
	indexSlots := make(map[string]bool)
	for _, definition := range indexes {
		if definition.Primary {
			continue
		}
		if !indexSurvives(definition, draft) {
			continue
		}
		for _, part := range definition.Parts {
			if part.Expression != "" || dropped[part.Column] {
				continue
			}
			name := part.Column
			if resolved := renameMap[name]; resolved != "" {
				name = resolved
			}
			indexSlots[name] = true
		}
	}
	for _, row := range draft {
		for _, part := range row.Parts {
			if part.Expression != "" {
				continue
			}
			name := strings.TrimSpace(part.Column)
			if resolved := renameMap[name]; resolved != "" {
				name = resolved
			}
			indexSlots[name] = true
		}
	}

	for index := range current {
		if !strings.Contains(current[index].Extra, "auto_increment") {
			continue
		}
		name := current[index].Name
		if resolved := renameMap[name]; resolved != "" {
			name = resolved
		}
		if dropped[name] || dropped[current[index].Name] {
			continue // the column drops with its membership
		}
		if pkMembers[name] || indexSlots[name] {
			continue
		}
		return planConflict(domain.StructureReasonPkAutoIncrement,
			"the auto_increment column must stay a key column: "+name,
			map[string]any{"column": name})
	}
	return nil
}

// indexSurvives reports whether any draft row claims this index (whole-
// grid semantics: unclaimed = dropped). A nil draft edits no indexes —
// every current index survives.
func indexSurvives(definition indexDefinition, draft []domain.StructureIndex) bool {
	if draft == nil {
		return true
	}
	for _, row := range draft {
		if row.Origin == definition.Name {
			return true
		}
	}
	return false
}

// simulateIndexNameEvolution refuses a new (or renamed) index name a
// surviving index still holds. A name this run frees is available
// again — the whole-grid drop (a current index no draft row claims)
// and a rename's origin drop both precede the takes in the clause
// order (drops, then renames, then adds), and a same-name DROP+ADD is
// legal for indexes (unlike foreign keys' 1826). The draft's names
// are unique here: indexChanges refuses duplicates first.
//
//nolint:cyclop // release/claim simulation; each loop is one rule
func simulateIndexNameEvolution(current []indexDefinition, draft []domain.StructureIndex) error {
	names := make(map[string]bool, len(current))
	for _, definition := range current {
		if !definition.Primary {
			names[definition.Name] = true
		}
	}
	claimed := make(map[string]bool, len(draft))
	for _, row := range draft {
		if row.Origin != "" {
			claimed[row.Origin] = true
		}
	}
	released := make(map[string]bool, len(current))
	for _, definition := range current {
		if !definition.Primary && !claimed[definition.Name] {
			released[definition.Name] = true
		}
	}
	for _, row := range draft {
		if row.Origin != "" && strings.TrimSpace(row.Name) != row.Origin {
			released[row.Origin] = true
		}
	}
	for _, row := range draft {
		name := strings.TrimSpace(row.Name)
		switch {
		case row.Origin == "":
			if names[name] && !released[name] {
				return planConflict(domain.StructureReasonIndexNameExists,
					"index already exists: "+name, map[string]any{"index": name})
			}
			names[name] = true
		case name != row.Origin:
			if names[name] && !released[name] {
				return planConflict(domain.StructureReasonIndexRenameCollision,
					"renamed index collides with an existing one: "+name,
					map[string]any{"index": name})
			}
			delete(names, row.Origin)
			names[name] = true
		}
	}
	return nil
}
