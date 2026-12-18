package mysql

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/go-sql-driver/mysql"

	"github.com/ykan821/relvia/internal/domain"
)

// columnDefinition is one current column read whole: every attribute a
// full-definition ALTER must re-name to survive. MODIFY drops what it
// does not carry — auto_increment, collation, on-update clauses — so
// the plan reads them all and re-emits them.
type columnDefinition struct {
	Name                 string
	Type                 string // column_type verbatim ("int unsigned", "varchar(50)")
	Nullable             bool
	Comment              string
	Default              *string // column_default verbatim; nil = none
	Extra                string  // "auto_increment", "DEFAULT_GENERATED", "on update CURRENT_TIMESTAMP", ...
	Charset              sql.NullString
	Collation            sql.NullString
	GenerationExpression string
	Srid                 int // the spatial column's SRID binding; 0 = none
}

// spatialTypes are the column types that may carry an SRID attribute.
var spatialTypes = map[string]bool{
	"geometry": true, "point": true, "linestring": true, "polygon": true,
	"multipoint": true, "multilinestring": true, "multipolygon": true,
	"geometrycollection": true,
}

// sridLine matches one SHOW CREATE TABLE column line carrying an SRID:
// `name` type SRID n ... (the attribute may appear inside a version
// conditional comment, the server's own back-compat spelling).
var sridLine = regexp.MustCompile("^\\s*`(.+?)`\\s+\\S+.*?SRID\\s+(\\d+)")

// generated reports the server's marker for generated columns (the
// extra text carries "VIRTUAL GENERATED"/"STORED GENERATED"; expression
// defaults report DEFAULT_GENERATED, which is not a generated column).
func (definition *columnDefinition) generated() bool {
	return strings.Contains(definition.Extra, " GENERATED") ||
		definition.Extra == "GENERATED" ||
		definition.GenerationExpression != ""
}

// columnDefinitions reads the table's current columns with every
// definition attribute, in ordinal order. All structure reads and
// writes go through one pinned pool connection: session state (the
// sql_mode the quoting dialect probes) stays consistent from probe to
// render to execution.
//
//nolint:cyclop // linear read path; scan and error plumbing
func (conn *Conn) columnDefinitions(ctx context.Context, pooled *sql.Conn, schema, table string) ([]columnDefinition, error) {
	rows, err := pooled.QueryContext(ctx, `
		SELECT column_name, column_type, is_nullable, column_comment, column_default,
		       extra, character_set_name, collation_name, generation_expression
		FROM information_schema.columns
		WHERE table_schema = ? AND table_name = ?
		ORDER BY ordinal_position`, schema, table)
	if err != nil {
		return nil, conn.wrapQueryError(err)
	}
	defer rows.Close()

	definitions := make([]columnDefinition, 0)
	for rows.Next() {
		var definition columnDefinition
		var nullable string
		var defaultValue sql.NullString
		if err := rows.Scan(&definition.Name, &definition.Type, &nullable, &definition.Comment,
			&defaultValue, &definition.Extra, &definition.Charset, &definition.Collation,
			&definition.GenerationExpression); err != nil {
			return nil, fmt.Errorf("mysql: scan column definition: %w", err)
		}
		definition.Nullable = nullable == "YES"
		if defaultValue.Valid {
			definition.Default = &defaultValue.String
		}
		definitions = append(definitions, definition)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	// Spatial columns carry their SRID outside information_schema's
	// sight (column_type reads "geometry" plain); SHOW CREATE TABLE is
	// the only source that spells the binding. One extra read, only
	// when a spatial column exists.
	spatial := false
	for _, definition := range definitions {
		if spatialTypes[strings.ToLower(definition.Type)] {
			spatial = true
			break
		}
	}
	if spatial {
		srids, err := conn.currentSrids(ctx, pooled, schema, table)
		if err != nil {
			return nil, err
		}
		for index := range definitions {
			definitions[index].Srid = srids[definitions[index].Name]
		}
	}
	return definitions, nil
}

// currentSrids reads the SRID attributes of the table's spatial columns
// from SHOW CREATE TABLE.
func (conn *Conn) currentSrids(ctx context.Context, pooled *sql.Conn, schema, table string) (map[string]int, error) {
	ddl, err := conn.showCreateTable(ctx, pooled, schema, table)
	if err != nil {
		return nil, err
	}
	srids := map[string]int{}
	for _, line := range strings.Split(ddl, "\n") {
		if matched := sridLine.FindStringSubmatch(line); matched != nil {
			value, err := strconv.Atoi(matched[2])
			if err != nil {
				continue
			}
			srids[matched[1]] = value
		}
	}
	return srids, nil
}

// --- planning ---------------------------------------------------------

// currentPrimaryKey reads the PRIMARY index's member columns in order
// (the index list is the authoritative spelling; column_key marks
// only speak membership). Empty = no primary key.
func (conn *Conn) currentPrimaryKey(ctx context.Context, pooled *sql.Conn, schema, table string) ([]string, error) {
	rows, err := pooled.QueryContext(ctx, `
		SELECT column_name
		FROM information_schema.statistics
		WHERE table_schema = ? AND table_name = ? AND index_name = 'PRIMARY'
		ORDER BY seq_in_index`, schema, table)
	if err != nil {
		return nil, conn.wrapQueryError(err)
	}
	defer rows.Close()

	columns := make([]string, 0, 1)
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, fmt.Errorf("mysql: scan primary key column: %w", err)
		}
		columns = append(columns, name)
	}
	return columns, rows.Err()
}

// pkPlan is the primary-key change the draft asks for, resolved
// against the current key. The draft's marked rows are the intended key
// in draft order; the current key's surviving members — a claimed member
// carries its final name, a dropped member leaves with its column —
// are the key it would replace. Equal member lists need no clause;
// one ALTER carries the key clauses and the column clauses together,
// so placement is the clause order's only concern. Members is the key's
// final membership either way (the auto_increment membership union
// reads it whether or not the key itself changes).
type pkPlan struct {
	drop    bool     // a DROP PRIMARY KEY clause is part of the ALTER
	add     []string // the new key's member columns, draft order; nil = no clause
	members []string // the key's final members (the draft's intended key)
}

// primaryKeyChange resolves the draft's key intent against the current
// key; the run also has to keep every auto_increment column keyed
// (autoIncrementStaysKeyed).
func primaryKeyChange(current []columnDefinition, currentPK []string, draft domain.StructureDraft) (pkPlan, error) {
	claimed := make(map[string]domain.StructureColumn, len(draft.Columns))
	for _, column := range draft.Columns {
		if column.Origin != "" {
			claimed[column.Origin] = column
		}
	}
	surviving := make([]string, 0, len(currentPK))
	for _, member := range currentPK {
		if row, ok := claimed[member]; ok {
			surviving = append(surviving, strings.TrimSpace(row.Name))
		}
	}
	add := orderedPrimaryColumns(draft)
	if slices.Equal(surviving, add) {
		return pkPlan{members: add}, nil
	}
	if err := autoIncrementStaysKeyed(current, currentPK, claimed); err != nil {
		return pkPlan{}, err
	}

	drop := len(currentPK) > 0 && len(surviving) > 0
	return pkPlan{drop: drop, add: add, members: add}, nil
}

// autoIncrementStaysKeyed refuses a run that would leave an
// auto_increment column without key membership: the column must stay a
// primary-key member for as long as it exists — the server refuses the
// whole ALTER otherwise (the 1075 refusal), a locally provable failure.
// The membership requirement reads the final definition: a staged-off
// attribute leaves with the membership it loses, nothing refuses; a
// column dropping with the key needs no membership at all.
func autoIncrementStaysKeyed(current []columnDefinition, currentPK []string, claimed map[string]domain.StructureColumn) error {
	member := make(map[string]bool, len(currentPK))
	for _, name := range currentPK {
		member[name] = true
	}
	for index := range current {
		if !member[current[index].Name] || !strings.Contains(current[index].Extra, "auto_increment") {
			continue
		}
		row, ok := claimed[current[index].Name]
		if !ok {
			continue // the column drops with its key membership
		}
		if !row.Primary && row.AutoIncrement != "off" {
			return planConflict(domain.StructureReasonPkAutoIncrement,
				"the auto_increment column must stay a primary-key column: "+current[index].Name,
				map[string]any{"column": current[index].Name})
		}
	}
	return nil
}

// orderedPrimaryColumns reads the intended key order: the draft's
// explicit member list when it carries every primary-marked column,
// else the marked rows in draft order.
func orderedPrimaryColumns(draft domain.StructureDraft) []string {
	names := make([]string, 0, len(draft.Columns))
	for _, column := range draft.Columns {
		if column.Primary {
			names = append(names, strings.TrimSpace(column.Name))
		}
	}
	if len(names) == 0 {
		return nil
	}
	if len(draft.PrimaryColumns) == 0 {
		return names
	}
	marked := make(map[string]bool, len(names))
	for _, name := range names {
		marked[name] = true
	}
	ordered := make([]string, 0, len(names))
	seen := make(map[string]bool, len(names))
	for _, name := range draft.PrimaryColumns {
		name = strings.TrimSpace(name)
		if !marked[name] || seen[name] {
			continue
		}
		ordered = append(ordered, name)
		seen[name] = true
	}
	if len(ordered) != len(names) {
		return names // a stale or partial list falls back to the draft order
	}
	return ordered
}

// structureStep is one planned change before rendering: the draft row
// paired with the current column it edits (nil for an add), plus a
// placement intent when the draft's order differs from the current
// order — FIRST, or AFTER the named column (final names: renames
// apply first).
type structureStep struct {
	kind          string // domain statement kind
	column        string // display name
	current       *columnDefinition
	draft         domain.StructureColumn
	positionFirst bool
	positionAfter string
}

// planConflict/planFailed code their cause: the client renders the
// reason_code's locale entry with the params; detail keeps the plain
// phrasing for logs and unknown-code fallbacks.
func planConflict(reasonCode, detail string, params map[string]any) error {
	if params == nil {
		params = map[string]any{}
	}
	params["reason_code"] = reasonCode
	return domain.NewError(domain.ErrCodeStructurePlanConflict, params, detail)
}

func planFailed(reasonCode, detail string, params map[string]any) error {
	if params == nil {
		params = map[string]any{}
	}
	params["reason_code"] = reasonCode
	return domain.NewError(domain.ErrCodeStructurePlanFailed, params, detail)
}

// schemaNameCollision reports a new (or renamed) constraint name that
// collides with a same-kind constraint the run does not release. A
// name this run frees is available again — the whole-grid drop (an
// unclaimed current constraint) or a rename's origin drop precedes the
// add in statement order, and a same-name pair is legal for checks and
// triggers (unlike foreign keys' 1826). A name a surviving constraint
// holds collides: the server's own duplicate-name error would land at
// apply. owners maps every same-kind name of the schema to its owning
// table — the schema-scope uniqueness gate's catalog. The collision
// returns the held name and its owner; the caller codes the refusal
// (its reason_code stays a literal domain constant at the call site).
//
//nolint:cyclop // release/claim simulation; each loop is one rule
func schemaNameCollision[Draft, Current any](
	owners map[string]string,
	draft []Draft,
	current []Current,
	claimed map[string]bool,
	originOf func(Draft) (name, origin string),
	nameOf func(Current) string,
) (name, owner string, taken bool) {
	released := make(map[string]bool, len(current))
	for _, constraint := range current {
		if !claimed[nameOf(constraint)] {
			released[nameOf(constraint)] = true
		}
	}
	for _, row := range draft {
		name, origin := originOf(row)
		if origin != "" && name != origin {
			released[origin] = true
		}
	}
	for _, row := range draft {
		name, origin := originOf(row)
		if origin != "" && name == origin {
			continue
		}
		if owner, held := owners[name]; held && !released[name] {
			return name, owner, true
		}
	}
	return "", "", false
}

// PlanStructureChange diffs the draft against the snapshot the client
// loaded — the table state the user saw — and renders the ALTER
// statements it would run. The plan is pure review: nothing executes
// here, and no table read happens (only session probes: the quoting
// dialect, the catalog gates), so the same snapshot and draft always
// render the same statements. The reads the plan no longer does run on
// one pinned pool connection.
func (conn *Conn) PlanStructureChange(ctx context.Context, snapshot domain.StructureSnapshot, draft domain.StructureDraft) (domain.StructurePlan, error) {
	pooled, err := conn.db.Conn(ctx)
	if err != nil {
		return domain.StructurePlan{}, conn.wrapQueryError(err)
	}
	defer pooled.Close()
	return conn.planStructure(ctx, pooled, snapshot, draft)
}

func (conn *Conn) planStructure(ctx context.Context, pooled *sql.Conn, snapshot domain.StructureSnapshot, draft domain.StructureDraft) (domain.StructurePlan, error) {
	backslashEscapes, err := conn.backslashEscapes(ctx, pooled)
	if err != nil {
		return domain.StructurePlan{}, err
	}
	base := snapshotToInputs(snapshot)
	schema, table := snapshot.Schema, snapshot.Table

	steps, err := structureSteps(base.columns, draft, backslashEscapes)
	if err != nil {
		return domain.StructurePlan{}, err
	}
	if err := simulateNameEvolution(steps, base.columns); err != nil {
		return domain.StructurePlan{}, err
	}

	pk, err := primaryKeyChange(base.columns, base.primaryKey, draft)
	if err != nil {
		return domain.StructurePlan{}, err
	}
	indexChangePlan, err := indexChanges(base.indexes, draft.Indexes, base.tableOptions.engine, base.columns, steps, backslashEscapes)
	if err != nil {
		return domain.StructurePlan{}, err
	}
	foreignKeyChangePlan, err := conn.foreignKeyChanges(ctx, pooled, schema, table, base.tableOptions.engine, base.foreignKeys, base.columns, draft.ForeignKeys, steps)
	if err != nil {
		return domain.StructurePlan{}, err
	}
	checkChangePlan, err := conn.checkChanges(ctx, pooled, schema, base.checks, draft.Checks, backslashEscapes)
	if err != nil {
		return domain.StructurePlan{}, err
	}
	triggerChangePlan, err := conn.triggerChanges(ctx, pooled, schema, table, base.triggers, draft.Triggers)
	if err != nil {
		return domain.StructurePlan{}, err
	}
	optionClauses, optionTier, err := conn.tableOptionChanges(ctx, pooled, base.tableOptions, draft, backslashEscapes)
	if err != nil {
		return domain.StructurePlan{}, err
	}
	if err := simulateIndexNameEvolution(base.indexes, draft.Indexes); err != nil {
		return domain.StructurePlan{}, err
	}
	if err := autoIncrementKeyCheck(base.columns, pk, base.indexes, draft.Indexes, steps); err != nil {
		return domain.StructurePlan{}, err
	}

	qualified := quoteIdent(schema) + "." + quoteIdent(table)

	// One ALTER carries every clause — the server evaluates them as a
	// whole, so the run either applies completely or not at all (the
	// per-statement run's partial application is gone). Clause order
	// carries two semantic rules: the constraint drops come before the
	// column and index drops (a dropped constraint releases its
	// columns for the columns grid's drop verb), and the constraint
	// adds come last (a check validates the final column state; a
	// foreign key may reference columns and indexes this same ALTER
	// creates — the foreign key adds stay the very last).
	clauses := make([]string, 0, len(steps)+3)
	if len(foreignKeyChangePlan.drop) > 0 {
		clauses = append(clauses, foreignKeyChangePlan.drop...)
	}
	if len(checkChangePlan.drop) > 0 {
		clauses = append(clauses, checkChangePlan.drop...)
	}
	tier := domain.StructureTierInstant
	kind := ""
	for _, step := range steps {
		if grade := stepTier(step, backslashEscapes); tierRank(grade) > tierRank(tier) {
			tier = grade
		}
		placement := ""
		if step.positionFirst {
			placement = " FIRST"
		} else if step.positionAfter != "" {
			placement = " AFTER " + quoteIdent(step.positionAfter)
		}
		switch step.kind {
		case domain.StructureKindRename:
			clauses = append(clauses, "CHANGE COLUMN "+quoteIdent(step.draft.Origin)+" "+
				quoteIdent(step.draft.Name)+" "+renderColumnDefinition(step.draft, step.current, backslashEscapes)+placement)
		case domain.StructureKindModify:
			clauses = append(clauses, "MODIFY COLUMN "+quoteIdent(step.draft.Name)+" "+
				renderColumnDefinition(step.draft, step.current, backslashEscapes)+placement)
		case domain.StructureKindAdd:
			clauses = append(clauses, "ADD COLUMN "+quoteIdent(step.draft.Name)+" "+
				renderColumnDefinition(step.draft, nil, backslashEscapes)+placement)
		case domain.StructureKindDrop:
			clauses = append(clauses, "DROP COLUMN "+quoteIdent(step.column))
		}
		if kind == "" || (step.kind == domain.StructureKindDrop && kind != domain.StructureKindDrop) {
			// The statement's worst-visible kind: a drop outranks the rest.
			kind = step.kind
		}
	}
	if pk.drop {
		clauses = append(clauses, "DROP PRIMARY KEY")
		if tierRank(tier) < tierRank(domain.StructureTierRebuild) {
			tier = domain.StructureTierRebuild
		}
		if kind == "" {
			kind = domain.StructureKindDrop
		}
	}
	if len(pk.add) > 0 {
		members := make([]string, 0, len(pk.add))
		for _, name := range pk.add {
			members = append(members, quoteIdent(name))
		}
		clauses = append(clauses, "ADD PRIMARY KEY ("+strings.Join(members, ", ")+")")
		if tierRank(tier) < tierRank(domain.StructureTierRebuild) {
			tier = domain.StructureTierRebuild
		}
		if kind == "" {
			kind = domain.StructureKindAdd
		}
	}
	// Secondary-index clauses: all instant (online, reversible, no
	// rebuild) — drops, then renames, then adds. The foreign key
	// drops already placed ahead (see the clause order rules above).
	if indexClauses := indexChangePlan.clauses(); len(indexClauses) > 0 {
		clauses = append(clauses, indexClauses...)
		if kind == "" {
			kind = domain.StructureKindModify
		}
	}
	if len(foreignKeyChangePlan.drop) > 0 && kind == "" {
		kind = domain.StructureKindDrop
	}
	if len(checkChangePlan.drop) > 0 && kind == "" {
		kind = domain.StructureKindDrop
	}
	// Table options: engine, counter, charset, collation, row format,
	// comment — a fixed internal order, placed where the table comment
	// always sat (before the check clauses). An engine or row-format
	// clause rebuilds the table; the rest are metadata edits.
	if len(optionClauses) > 0 {
		clauses = append(clauses, optionClauses...)
		if tierRank(tier) < tierRank(optionTier) {
			tier = optionTier
		}
		if kind == "" {
			kind = domain.StructureKindModify
		}
	}
	// Check clauses sit just before the foreign key adds: an ALTER
	// CHECK or ADD CHECK validates the same ALTER's final column state.
	// All instant — the enforcement scan reads the table, it does not
	// rebuild it.
	if len(checkChangePlan.alter) > 0 {
		clauses = append(clauses, checkChangePlan.alter...)
		if kind == "" {
			kind = domain.StructureKindModify
		}
	}
	if len(checkChangePlan.add) > 0 {
		clauses = append(clauses, checkChangePlan.add...)
		if kind == "" {
			kind = domain.StructureKindAdd
		}
	}
	if len(foreignKeyChangePlan.add) > 0 {
		clauses = append(clauses, foreignKeyChangePlan.add...)
		if kind == "" {
			kind = domain.StructureKindAdd
		}
		if tierRank(tier) < tierRank(domain.StructureTierRebuild) {
			tier = domain.StructureTierRebuild // ADD FOREIGN KEY copies the table (checks on)
		}
	}

	statements := make([]domain.StructureStatement, 0,
		1+len(triggerChangePlan.drop)+len(triggerChangePlan.create))
	if len(clauses) > 0 {
		// The terminating semicolon ships in the statement text: what
		// the plan shows is what the user copies away — runnable as-is.
		head := "ALTER TABLE " + qualified
		body := ""
		if len(clauses) == 1 {
			body = " " + clauses[0]
		} else {
			body = "\n  " + strings.Join(clauses, ",\n  ")
		}
		column := table
		if len(steps) == 1 && len(optionClauses) == 0 && !pk.drop && len(pk.add) == 0 &&
			indexChangePlan.empty() && foreignKeyChangePlan.empty() && checkChangePlan.empty() {
			column = steps[0].column
		}
		statements = append(statements, domain.StructureStatement{
			Kind: kind, Column: column, Sql: head + body + ";", Tier: tier,
		})
	}
	// The trigger statements follow the ALTER: a CREATE TRIGGER
	// validates the column references in its body, so this run's
	// column renames must land first. Drops run before creates (a
	// released name is retaken, and a PRECEDES reference outlives the
	// drop); each statement carries its own tier, instant throughout —
	// trigger DDL touches metadata only.
	for _, statement := range triggerChangePlan.drop {
		statements = append(statements, domain.StructureStatement{
			Kind: domain.StructureKindDrop, Column: statement.name,
			Sql: statement.sql + ";", Tier: domain.StructureTierInstant,
		})
	}
	for _, statement := range triggerChangePlan.create {
		statements = append(statements, domain.StructureStatement{
			Kind: domain.StructureKindAdd, Column: statement.name,
			Sql: statement.sql + ";", Tier: domain.StructureTierInstant,
		})
	}

	return domain.StructurePlan{
		Statements:  statements,
		WorstTier:   worstTier(statements),
		ConfirmHash: confirmHashOf(statements),
	}, nil
}

// structureSteps matches draft rows to current columns and emits the
// steps in execution order: modifies and renames in ordinal order,
// then adds, then drops. A current column no draft row claims is
// dropped. backslashEscapes is the session's quoting dialect: the type
// text gate must read quoted values the way the server will.
func structureSteps(current []columnDefinition, draft domain.StructureDraft, backslashEscapes bool) ([]structureStep, error) {
	currentByName := make(map[string]*columnDefinition, len(current))
	claimed := make(map[string]bool, len(draft.Columns))
	modifySteps := make([]structureStep, 0, len(current))
	addSteps := make([]structureStep, 0)
	dropSteps := make([]structureStep, 0)

	for index := range current {
		currentByName[current[index].Name] = &current[index]
	}

	// Placement intents: the draft's order is the intended column
	// order. Over the claimed rows' current indices in draft order, the
	// longest already-sorted subsequence stays put (the fewest
	// statements); every other row gets an explicit placement — FIRST,
	// or AFTER the previous claimed row's final name (renames apply
	// first, and a MODIFY cannot anchor after an add that comes later
	// in the same ALTER). An add anchors after the row above it, add
	// or claimed alike — prior adds have already run by then. Dropped
	// columns close ranks without dragging their neighbors.
	currentIndex := make(map[string]int, len(current))
	for index, definition := range current {
		currentIndex[definition.Name] = index
	}
	claimedIndices := make([]int, 0, len(draft.Columns))
	for _, column := range draft.Columns {
		if column.Origin == "" {
			continue
		}
		if index, exists := currentIndex[column.Origin]; exists {
			claimedIndices = append(claimedIndices, index)
		}
	}
	stay := lisStay(claimedIndices)

	prevAnyName := ""    // anchor for an add: the row above, add or claimed
	prevOriginName := "" // anchor for a moving claimed row
	stayPos := 0
	for _, column := range draft.Columns {
		name := strings.TrimSpace(column.Name)
		if name == "" {
			return nil, planConflict(domain.StructureReasonNameEmpty, "every column needs a name", nil)
		}
		if typeText := strings.TrimSpace(column.Type); typeText != "" && !validTypeText(typeText, backslashEscapes) {
			return nil, planConflict(domain.StructureReasonTypeInvalid,
				"type text is not a plain type word: "+typeText, map[string]any{"type": typeText})
		}
		if typeText := strings.TrimSpace(column.Type); typeModifiersInvalid(typeText, backslashEscapes) {
			return nil, planConflict(domain.StructureReasonModifierInvalid,
				"the UNSIGNED/ZEROFILL modifiers apply to numeric types only: "+typeText,
				map[string]any{"type": typeText})
		}
		// The word-valued attributes gate like the table options: the
		// clause list is comma-separated, so a comma or a quote in a
		// staged value could splice a second clause into the ALTER. The
		// on-update clause additionally whitelists its only server word —
		// the render emits the text verbatim after "ON UPDATE ".
		if word := column.Charset; word != "" && !bareOptionWord(word) {
			return nil, planConflict(domain.StructureReasonValueInvalid,
				"the charset is not a bare word: "+word,
				map[string]any{"column": name, "field": "charset", "value": word})
		}
		if word := column.Collation; word != "" && !bareOptionWord(word) {
			return nil, planConflict(domain.StructureReasonValueInvalid,
				"the collation is not a bare word: "+word,
				map[string]any{"column": name, "field": "collation", "value": word})
		}
		if word := column.OnUpdate; word != "" && word != "none" && !validOnUpdateWord(word) {
			return nil, planConflict(domain.StructureReasonValueInvalid,
				"the on-update clause is not CURRENT_TIMESTAMP: "+word,
				map[string]any{"column": name, "field": "on_update", "value": word})
		}
		if column.Origin == "" {
			if strings.TrimSpace(column.Type) == "" {
				return nil, planConflict(domain.StructureReasonTypeMissing,
					"new column "+name+" needs a type", map[string]any{"column": name})
			}
			addSteps = append(addSteps, structureStep{
				kind: domain.StructureKindAdd, column: name, draft: column,
				positionFirst: prevAnyName == "", positionAfter: prevAnyName,
			})
			prevAnyName = name
			continue
		}
		definition := currentByName[column.Origin]
		if definition == nil {
			return nil, planConflict(domain.StructureReasonOriginMissing,
				"column no longer exists: "+column.Origin, map[string]any{"column": column.Origin})
		}
		if claimed[column.Origin] {
			return nil, planConflict(domain.StructureReasonOriginDuplicate,
				"duplicate draft row: "+column.Origin, map[string]any{"column": column.Origin})
		}
		slotMoved := !stay[stayPos]
		stayPos++
		// Generated columns edit like any other: their expression is
		// server-owned text the renderer carries verbatim, the plan
		// shown for review is the check. No entry-side refusal.
		claimed[column.Origin] = true
		prevAnyName = name

		fields := changedFields(definition, column)
		if fields.none() && column.Name == definition.Name && !slotMoved {
			prevOriginName = name
			continue
		}
		kind := domain.StructureKindModify
		if column.Name != definition.Name {
			kind = domain.StructureKindRename
		}
		positionFirst, positionAfter := false, ""
		if slotMoved {
			if prevOriginName == "" {
				positionFirst = true
			} else {
				positionAfter = prevOriginName
			}
		}
		modifySteps = append(modifySteps, structureStep{
			kind: kind, column: column.Name, current: definition, draft: column,
			positionFirst: positionFirst, positionAfter: positionAfter,
		})
		prevOriginName = name
	}
	for _, definition := range current {
		if claimed[definition.Name] {
			continue
		}
		dropSteps = append(dropSteps, structureStep{
			kind: domain.StructureKindDrop, column: definition.Name,
		})
	}

	steps := make([]structureStep, 0, len(modifySteps)+len(addSteps)+len(dropSteps))
	steps = append(steps, modifySteps...)
	steps = append(steps, addSteps...)
	steps = append(steps, dropSteps...)
	return steps, nil
}

// lisStay marks, over a sequence of current indices, the longest strictly
// increasing subsequence — those rows already sit in a mutual order
// the server keeps, so a reorder plan leaves them put (fewest
// statements).
func lisStay(indices []int) []bool {
	stay := make([]bool, len(indices))
	if len(indices) == 0 {
		return stay
	}
	tails := make([]int, 0, len(indices)) // candidate subsequence tails, by position
	prev := make([]int, len(indices))
	for index := range prev {
		prev[index] = -1
	}
	for index, value := range indices {
		low, high := 0, len(tails)
		for low < high {
			mid := (low + high) / 2
			if indices[tails[mid]] < value {
				low = mid + 1
			} else {
				high = mid
			}
		}
		if low > 0 {
			prev[index] = tails[low-1]
		}
		if low < len(tails) {
			tails[low] = index
		} else {
			tails = append(tails, index)
		}
	}
	for walk := tails[len(tails)-1]; walk >= 0; walk = prev[walk] {
		stay[walk] = true
	}
	return stay
}

// changedFields reports which of the edited attributes differ between
// the current column and the draft row. The type comparison normalizes
// spelling (case, inner whitespace) — the rendered statement keeps the
// draft's own text; the default comparison applies the nullable-column
// rule (an explicit "NULL" is the same clause as none).
type structureFields struct {
	name, typ, nullable, defaultClause, comment bool
	autoIncrement, onUpdate, charset, invisible bool
}

func (fields structureFields) none() bool {
	return !fields.name && !fields.typ && !fields.nullable && !fields.defaultClause &&
		!fields.comment && !fields.autoIncrement && !fields.onUpdate &&
		!fields.charset && !fields.invisible
}

// effectiveNullable is the draft row's nullability as rendered: a
// primary-key column is NOT NULL by the server's own rule, whatever
// the draft's nullable flag says.
func effectiveNullable(draft domain.StructureColumn) bool {
	return draft.Nullable && !draft.Primary
}

// stageState reads the wire's three-state stage words. Anything but
// the exact words reads as untouched (the server-side second check of
// a client's spelling).
func stageState(word string) (untouched, on, off bool) {
	switch word {
	case "on":
		return false, true, false
	case "off":
		return false, false, true
	}
	return true, false, false
}

// changedFields compares one claimed draft row against its current
// column. current is non-nil: only rows claiming a current column reach the
// comparison — adds plan without it.
//
//nolint:cyclop // one comparison per edited attribute
func changedFields(current *columnDefinition, draft domain.StructureColumn) structureFields {
	currentAuto := strings.Contains(current.Extra, "auto_increment")
	_, autoOn, autoOff := stageState(draft.AutoIncrement)
	currentInvisible := strings.Contains(current.Extra, "INVISIBLE")
	_, invisibleOn, invisibleOff := stageState(draft.Invisible)
	// OnUpdate's stage words differ from the on/off fields: "none"
	// stages the clause off, anything else non-empty is the expression.
	onUpdateNone := draft.OnUpdate == "none"
	currentOnUpdate := ""
	if marker := strings.Index(current.Extra, "on update"); marker >= 0 {
		currentOnUpdate = strings.TrimSpace(current.Extra[marker+len("on update"):])
	}
	return structureFields{
		name: strings.TrimSpace(draft.Name) != current.Name,
		// An empty type text on a claimed row carries the current type
		// (renderColumnDefinition's own rule) — it is not an edit.
		typ: strings.TrimSpace(draft.Type) != "" &&
			normalizeTypeText(draft.Type) != normalizeTypeText(current.Type),
		nullable:      effectiveNullable(draft) != current.Nullable,
		defaultClause: !defaultEqual(current.Default, current.Nullable, draft.Default, draft.Nullable),
		comment:       draft.Comment != current.Comment,
		autoIncrement: (autoOn && !currentAuto) || (autoOff && currentAuto),
		// "" = untouched; "none" stages the clause off; text stages the
		// expression.
		onUpdate: (onUpdateNone && currentOnUpdate != "") ||
			(!onUpdateNone && draft.OnUpdate != "" && draft.OnUpdate != currentOnUpdate),
		// "" charset = carry the current pair; comparison in the wire's
		// own empty-when-absent shape.
		charset:   draft.Charset != currentCharset(current) || draft.Collation != currentCollation(current),
		invisible: (invisibleOn && !currentInvisible) || (invisibleOff && currentInvisible),
	}
}

// The current charset/collation in the wire's own shape: empty when the
// column has none (binary kinds, non-strings).
func currentCharset(current *columnDefinition) string {
	if current == nil || !current.Charset.Valid {
		return ""
	}
	return current.Charset.String
}

func currentCollation(current *columnDefinition) string {
	if current == nil || !current.Collation.Valid {
		return ""
	}
	return current.Collation.String
}

// simulateNameEvolution walks the steps in execution order against the
// current name set, catching collisions the server would reject mid-run
// (a rename onto a current name, an add onto a name a drop has not
// reached yet — the honest answer there is a two-step edit).
func simulateNameEvolution(steps []structureStep, current []columnDefinition) error {
	names := make(map[string]bool, len(current))
	for _, definition := range current {
		names[definition.Name] = true
	}
	for _, step := range steps {
		switch step.kind {
		case domain.StructureKindRename:
			if !names[step.draft.Origin] {
				return planConflict(domain.StructureReasonOriginMissing,
					"column no longer exists: "+step.draft.Origin, map[string]any{"column": step.draft.Origin})
			}
			if step.draft.Name != step.draft.Origin && names[step.draft.Name] {
				return planConflict(domain.StructureReasonRenameCollision,
					"renamed column collides with an existing one: "+step.draft.Name,
					map[string]any{"column": step.draft.Name})
			}
			delete(names, step.draft.Origin)
			names[step.draft.Name] = true
		case domain.StructureKindAdd:
			if names[step.draft.Name] {
				return planConflict(domain.StructureReasonNameExists,
					"column already exists: "+step.draft.Name, map[string]any{"column": step.draft.Name})
			}
			names[step.draft.Name] = true
		case domain.StructureKindDrop:
			delete(names, step.column)
		}
	}
	return nil
}

// --- rendering --------------------------------------------------------

// renderColumnDefinition rebuilds one column's full definition from
// the draft row, in the attribute order SHOW CREATE TABLE uses (the
// server's own spelling of a column: SRID hugs the type, charset and
// collation follow, comment comes last). Attributes the draft does not
// edit carry over from the current column (nil on an add): auto_increment,
// the on-update clause, the character set and collation, the spatial
// SRID binding. That carry-over is the point of full-definition
// rendering — a MODIFY naming only the edited fields silently resets
// the rest.
func renderColumnDefinition(draft domain.StructureColumn, current *columnDefinition, backslashEscapes bool) string {
	typeText := strings.TrimSpace(draft.Type)
	if typeText == "" && current != nil {
		typeText = current.Type
	}
	parts := []string{typeText}
	// SRID: the draft does not edit the binding, and a MODIFY without
	// the attribute silently drops it — carry the current one whenever
	// the column has one.
	if current != nil && current.Srid > 0 {
		parts = append(parts, fmt.Sprintf("SRID %d", current.Srid))
	}
	// Charset: the draft's staged pair when it stages one, the current
	// pair carried whole when it stages none — a partial pair renders
	// as staged (collation binds to its charset server-side).
	if isStringTypeName(typeText) {
		if draft.Charset != "" {
			if draft.Collation != "" {
				parts = append(parts, "CHARACTER SET "+draft.Charset, "COLLATE "+draft.Collation)
			} else {
				parts = append(parts, "CHARACTER SET "+draft.Charset)
			}
		} else if current != nil && current.Collation.Valid {
			parts = append(parts, "CHARACTER SET "+current.Charset.String,
				"COLLATE "+current.Collation.String)
		}
	}
	if current != nil && current.generated() {
		// A generated column's expression is server-owned text; carry
		// it verbatim (the server's own spelling, backticks and all) —
		// a MODIFY without the AS clause silently turns the column
		// plain. NOT NULL follows the storage keyword (SHOW CREATE's
		// own order).
		parts = append(parts, "GENERATED ALWAYS AS "+current.GenerationExpression)
		if strings.Contains(current.Extra, "STORED") {
			parts = append(parts, "STORED")
		} else {
			parts = append(parts, "VIRTUAL")
		}
	}
	if draft.Nullable && !draft.Primary {
		parts = append(parts, "NULL")
	} else {
		parts = append(parts, "NOT NULL")
	}

	defaultValue := draft.Default
	generated := false
	if current != nil && defaultEqual(current.Default, current.Nullable, draft.Default, draft.Nullable) {
		// Unchanged: carry the current clause verbatim — an expression
		// default must not re-render as a quoted literal.
		defaultValue = current.Default
		generated = strings.Contains(current.Extra, "DEFAULT_GENERATED")
	}
	// A NOT NULL render (including the NOT NULL a primary member
	// gets by the server's own rule) cannot carry a NULL default — the
	// server drops the clause itself when it forces NOT NULL; emitting
	// it would refuse the whole statement.
	if defaultValue != nil && *defaultValue == "NULL" && !(draft.Nullable && !draft.Primary) {
		defaultValue = nil
	}
	if clause := renderDefaultClause(defaultValue, generated, backslashEscapes); clause != "" {
		parts = append(parts, clause)
	}

	// AUTO_INCREMENT: staged on renders it; untouched carries the current
	// attribute (an unrelated edit must not silently drop it — the
	// whole point of full-definition rendering); staged off drops it.
	// An untouched-with-current modify step is the one case changedFields
	// does NOT flag, so the carry here is load-bearing.
	untouchedAuto, autoOn, _ := stageState(draft.AutoIncrement)
	if autoOn || (untouchedAuto && current != nil && strings.Contains(current.Extra, "auto_increment")) {
		parts = append(parts, "AUTO_INCREMENT")
	}
	// ON UPDATE: staged text renders the clause; staged "none" drops
	// it (renders nothing); empty carries the current clause (absent on a
	// column that never had one).
	onUpdateNone := draft.OnUpdate == "none"
	if onUpdateNone {
		// the clause drops
	} else if draft.OnUpdate != "" {
		parts = append(parts, "ON UPDATE "+draft.OnUpdate)
	} else if current != nil {
		if marker := strings.Index(current.Extra, "on update"); marker >= 0 {
			parts = append(parts, current.Extra[marker:])
		}
	}
	// INVISIBLE goes after the comment, the SHOW CREATE TABLE order —
	// a plain MODIFY without it would flip the column visible. Staged
	// on renders it; staged off drops it; untouched carries the current
	// attribute (same load-bearing carry as auto_increment).
	untouchedInvisible, invisibleOn, _ := stageState(draft.Invisible)
	currentInvisible := current != nil && strings.Contains(current.Extra, "INVISIBLE")
	if invisibleOn || (untouchedInvisible && currentInvisible) {
		parts = append(parts, "INVISIBLE")
	}
	if draft.Comment != "" {
		parts = append(parts, "COMMENT "+quoteString(draft.Comment, backslashEscapes))
	}
	return strings.Join(parts, " ")
}

// renderDefaultClause renders a default value onto its clause. Server
// words (CURRENT_TIMESTAMP and friends) and numerics pass through; an
// explicitly spelled "NULL" is the NULL default; everything else
// renders as a quoted literal — wrong for a raw expression, but wrong
// visibly: the plan review sees the text before the server judges it.
func renderDefaultClause(value *string, generated bool, backslashEscapes bool) string {
	if value == nil {
		return ""
	}
	text := *value
	if generated {
		return "DEFAULT " + text
	}
	if text == "NULL" {
		return "DEFAULT NULL"
	}
	if defaultWordPattern.MatchString(text) || numericPattern.MatchString(text) {
		return "DEFAULT " + text
	}
	return "DEFAULT " + quoteString(text, backslashEscapes)
}

var (
	defaultWordPattern = regexp.MustCompile(`(?i)^(CURRENT_TIMESTAMP|NOW|LOCALTIME|LOCALTIMESTAMP)(\(\d*\))?$`)
	numericPattern     = regexp.MustCompile(`^-?\d+(\.\d+)?$`)
)

// defaultEqual compares a current clause with the draft's three-state
// value under the nullable-column rule: an explicit "NULL" and no
// clause at all are the same default on a nullable column (servers
// report both spellings).
func defaultEqual(current *string, currentNullable bool, draftValue *string, draftNullable bool) bool {
	currentNorm := current
	if currentNullable && current != nil && *current == "NULL" {
		currentNorm = nil
	}
	draftNorm := draftValue
	if draftNullable && draftValue != nil && *draftValue == "NULL" {
		draftNorm = nil
	}
	if currentNorm == nil || draftNorm == nil {
		return currentNorm == nil && draftNorm == nil
	}
	return *currentNorm == *draftNorm
}

// normalizeTypeText normalizes a type's spelling for comparison:
// lowercase with whitespace dropped outside quoted values ("VARCHAR
// ( 20 )" equals "varchar(20)"; enum('a b') and enum('ab') stay
// different — dropping an inner space would silently discard the
// edit). The draft's own text still renders. Backslash escape pairs
// fold as units regardless of dialect: comparisons only, and reading
// \' as two bare chars would desync the quote scan (a folded-away
// space in a value that never held one).
//
//nolint:cyclop // quote-aware scanner; the branches are its states
func normalizeTypeText(text string) string {
	var folded strings.Builder
	lowered := strings.ToLower(text)
	inQuote := false
	for index := 0; index < len(lowered); index++ {
		ch := lowered[index]
		if inQuote {
			if ch == '\\' && index+1 < len(lowered) {
				folded.WriteByte(ch)
				folded.WriteByte(lowered[index+1])
				index++
				continue
			}
			folded.WriteByte(ch)
			if ch == '\'' {
				if index+1 < len(lowered) && lowered[index+1] == '\'' {
					index++
					folded.WriteByte('\'')
				} else {
					inQuote = false
				}
			}
			continue
		}
		switch ch {
		case '\'':
			inQuote = true
			folded.WriteByte(ch)
		case ' ', '\t', '\n', '\r':
		default:
			folded.WriteByte(ch)
		}
	}
	return folded.String()
}

// stringTypePrefixes are the type families a character set and
// collation may attach to.
var stringTypePrefixes = []string{"char", "varchar", "text", "enum", "set"}

func isStringTypeName(typeText string) bool {
	folded := normalizeTypeText(typeText)
	for _, prefix := range stringTypePrefixes {
		if strings.HasPrefix(folded, prefix) {
			return true
		}
	}
	return false
}

// quoteString renders a string literal for DDL: the quote always
// doubles, and so does the backslash when the session's sql_mode
// treats it as an escape (the MySQL default; NO_BACKSLASH_ESCAPES
// servers read a doubled one literally). Quoting must match the
// server's dialect or a Windows-style comment corrupts silently.
func quoteString(value string, backslashEscapes bool) string {
	escaped := strings.ReplaceAll(value, "'", "''")
	if backslashEscapes {
		escaped = strings.ReplaceAll(escaped, `\`, `\\`)
	}
	return "'" + escaped + "'"
}

// backslashEscapes reports whether the session's sql_mode treats a
// backslash as an escape inside literals. The probe runs on the pinned
// structure connection (its dialect is the statement's dialect); a
// failed probe fails the plan — quoting under the wrong dialect
// silently corrupts string values, so no fallback guesses here.
func (conn *Conn) backslashEscapes(ctx context.Context, pooled *sql.Conn) (bool, error) {
	var mode string
	if err := pooled.QueryRowContext(ctx, "SELECT @@sql_mode").Scan(&mode); err != nil {
		return false, conn.wrapQueryError(err)
	}
	return !strings.Contains(strings.ToUpper(mode), "NO_BACKSLASH_ESCAPES"), nil
}

// validTypeText accepts a plain type word: letters and spaces outside
// at most one parameter group, and inside it digits, commas, dots, and
// quoted values — enum('a','b') is a type; a clause separator, a
// comment marker, or a statement break is not. Type text goes into
// the DDL verbatim, and a comma there is a second ALTER clause in
// disguise. backslashEscapes decides whether \' is an escaped quote
// inside a parameter value (the default dialect) or two bare chars:
// reading it the wrong way either mis-kills a legal enum value or
// lets spliced text through the quote scan.
//
//nolint:cyclop // type-text gate; one branch per syntax rule
func validTypeText(text string, backslashEscapes bool) bool {
	depth := 0
	inQuote := false
	for index := 0; index < len(text); index++ {
		ch := text[index]
		if inQuote {
			if backslashEscapes && ch == '\\' {
				index++
				continue
			}
			if ch == '\'' {
				if index+1 < len(text) && text[index+1] == '\'' {
					index++
				} else {
					inQuote = false
				}
			}
			continue
		}
		switch ch {
		case '\'':
			if depth == 0 {
				return false
			}
			inQuote = true
		case '(':
			if depth > 0 {
				return false
			}
			depth = 1
		case ')':
			if depth != 1 {
				return false
			}
			depth = 0
		default:
			if depth == 0 {
				if !isTypeWordByte(ch) {
					return false
				}
			} else if !isTypeParamByte(ch) {
				return false
			}
		}
	}
	return depth == 0 && !inQuote
}

func isTypeWordByte(ch byte) bool {
	return ch >= 'a' && ch <= 'z' || ch >= 'A' && ch <= 'Z' || ch == ' '
}

func isTypeParamByte(ch byte) bool {
	return ch >= '0' && ch <= '9' || ch == ',' || ch == '.' || ch == ' '
}

// onUpdateWordPattern is the ON UPDATE whitelist: the clause renders
// the staged text verbatim after "ON UPDATE ", and CURRENT_TIMESTAMP
// (optionally with a fractional-seconds precision) is the only server
// word it takes.
var onUpdateWordPattern = regexp.MustCompile(`(?i)^current_timestamp(\(\d+\))?$`)

func validOnUpdateWord(word string) bool {
	return onUpdateWordPattern.MatchString(strings.TrimSpace(word))
}

// validExpressionText gates the texts that render inside one pair of
// parentheses (a check condition, a functional index part): the
// parentheses must balance — an early close would splice the rest of
// the text into the ALTER's clause list — and the comment markers are
// refused outside quotes (a marker would eat the closing parenthesis
// and everything after it). Quoted strings and backtick identifiers
// hide their contents, \' escapes per the session dialect, and the
// doubled spellings stay literal — a double quote reads as a string
// quote, the default sql_mode's word (an ANSI_QUOTES identifier in
// double quotes is not recognized). A lone semicolon inside
// the parentheses stays: it is a server syntax error there, not a
// second statement.
//
//nolint:cyclop // expression gate; one branch per syntax rule
func validExpressionText(text string, backslashEscapes bool) bool {
	depth := 0
	inQuote, inBacktick := false, false
	quoteByte := byte('\'')
	for index := 0; index < len(text); index++ {
		ch := text[index]
		if inBacktick {
			if ch == '`' {
				if index+1 < len(text) && text[index+1] == '`' {
					index++
				} else {
					inBacktick = false
				}
			}
			continue
		}
		if inQuote {
			if backslashEscapes && ch == '\\' {
				index++
				continue
			}
			if ch == quoteByte {
				if index+1 < len(text) && text[index+1] == quoteByte {
					index++
				} else {
					inQuote = false
				}
			}
			continue
		}
		switch ch {
		case '\'', '"':
			inQuote = true
			quoteByte = ch
		case '`':
			inBacktick = true
		case '(':
			depth++
		case ')':
			depth--
			if depth < 0 {
				return false
			}
		case '-':
			if index+1 < len(text) && text[index+1] == '-' {
				return false
			}
		case '#':
			return false
		case '/':
			if index+1 < len(text) && text[index+1] == '*' {
				return false
			}
		}
	}
	return depth == 0 && !inQuote && !inBacktick
}

// numericTypeFamilies are the families UNSIGNED and ZEROFILL apply to.
var numericTypeFamilies = map[string]bool{
	"tinyint": true, "smallint": true, "mediumint": true, "int": true, "integer": true,
	"bigint": true, "decimal": true, "numeric": true, "float": true, "double": true, "real": true,
}

// typeModifiersInvalid reports a type text carrying UNSIGNED/ZEROFILL
// outside the numeric families: the server rejects the whole ALTER, a
// locally provable failure the plan refuses up front. Parameters hide
// inside parentheses (quote-aware, the same dialect rule as
// validTypeText), the modifiers live outside them.
//
//nolint:cyclop // modifier scan; quote-aware, one rule per position
func typeModifiersInvalid(typeText string, backslashEscapes bool) bool {
	var outside strings.Builder
	depth := 0
	inQuote := false
	lowered := strings.ToLower(typeText)
	for index := 0; index < len(lowered); index++ {
		ch := lowered[index]
		if inQuote {
			if backslashEscapes && ch == '\\' {
				index++
				continue
			}
			if ch == '\'' {
				if index+1 < len(lowered) && lowered[index+1] == '\'' {
					index++
				} else {
					inQuote = false
				}
			}
			continue
		}
		switch ch {
		case '\'':
			if depth > 0 {
				inQuote = true
			}
		case '(':
			depth++
		case ')':
			depth--
		default:
			if depth == 0 {
				outside.WriteByte(ch)
			}
		}
	}
	words := strings.Fields(outside.String())
	if len(words) == 0 {
		return false
	}
	family := words[0]
	for _, word := range words[1:] {
		if (word == "unsigned" || word == "zerofill") && !numericTypeFamilies[family] {
			return true
		}
	}
	return false
}

// --- tiers -------------------------------------------------------------

// integerWidths ranks the integer families by width; a move to a
// narrower family can lose data.
var integerWidths = map[string]int{
	"tinyint": 1, "smallint": 2, "mediumint": 3, "int": 4, "integer": 4, "bigint": 5,
}

var (
	varcharPattern  = regexp.MustCompile(`^(varchar|char)\s*\(\s*(\d+)\s*\)`)
	decimalPattern  = regexp.MustCompile(`^(decimal|numeric)\s*\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?\)`)
	kindPattern     = regexp.MustCompile(`^[a-z]+`)
	enumSetFamilies = map[string]bool{"enum": true, "set": true}
)

// stepTier grades one step's worst consequence. Narrowings and NOT
// NULL tightenings lose data; type text and charset changes and
// default changes grade by their own classifier; comments, renames,
// and adds stay metadata-only — a new column rewrites nothing stored
// (NOT NULL without a default reads the type's implicit default).
//
//nolint:cyclop // one grade rule per changed field group
func stepTier(step structureStep, backslashEscapes bool) string {
	switch step.kind {
	case domain.StructureKindDrop:
		return domain.StructureTierDataLoss
	case domain.StructureKindAdd:
		return domain.StructureTierInstant
	}

	current := step.current
	fields := changedFields(current, step.draft)
	if fields.none() {
		// A pure placement move: same definition at a new position —
		// the server rebuilds the table to reorder columns.
		if step.positionFirst || step.positionAfter != "" {
			return domain.StructureTierRebuild
		}
		return domain.StructureTierInstant
	}

	tier := domain.StructureTierInstant
	if fields.typ {
		if narrowing(current.Type, step.draft.Type, backslashEscapes) {
			tier = maxTier(tier, domain.StructureTierDataLoss)
		} else {
			tier = maxTier(tier, domain.StructureTierRebuild)
		}
	}
	if fields.nullable {
		// The render's nullability (a primary member renders NOT NULL)
		// is what tightens — the raw flag would miss the tightening a
		// primary mark adds.
		if !current.Nullable && effectiveNullable(step.draft) {
			tier = maxTier(tier, domain.StructureTierRebuild)
		} else if current.Nullable && !effectiveNullable(step.draft) {
			tier = maxTier(tier, domain.StructureTierDataLoss)
		}
	}
	if fields.defaultClause {
		tier = maxTier(tier, domain.StructureTierRebuild)
	}
	// A charset change re-encodes the stored values; its grade is the
	// re-encoding's own (charsetChangeTier).
	if fields.charset {
		tier = maxTier(tier, charsetChangeTier(current, step.draft))
	}
	// Any repositioning grades as rebuild too, whatever else changed.
	if step.positionFirst || step.positionAfter != "" {
		tier = maxTier(tier, domain.StructureTierRebuild)
	}
	return tier
}

// narrowing reports whether the new type text narrows the old one in
// a way that can lose data. The classifier proves the known-safe
// widenings — a grown varchar limit, an integer family moving up, an
// enum/set growing by appended members — and grades everything it
// cannot prove safe as a narrowing: cross-family moves, a dropped
// unsigned, precision edits on the time types. A non-strict server
// truncates silently what a strict one rejects, so the review surface
// must not promise these safe.
//
//nolint:cyclop // one proof rule per type family
func narrowing(oldText, newText string, backslashEscapes bool) bool {
	oldType, newType := normalizeTypeText(oldText), normalizeTypeText(newText)
	oldKind, newKind := typeKind(oldType), typeKind(newType)

	if oldKind == newKind && varcharPattern.MatchString(oldType) && varcharPattern.MatchString(newType) {
		oldWidth, _ := strconv.Atoi(varcharPattern.FindStringSubmatch(oldType)[2])
		newWidth, _ := strconv.Atoi(varcharPattern.FindStringSubmatch(newType)[2])
		return newWidth < oldWidth
	}
	// decimal and numeric are one family under two spellings. A smaller
	// scale loses the digits after the point even at full precision —
	// strict mode rounds them away without an error.
	if decimalPattern.MatchString(oldType) && decimalPattern.MatchString(newType) {
		oldParts := decimalPattern.FindStringSubmatch(oldType)
		newParts := decimalPattern.FindStringSubmatch(newType)
		return atoiOr0(newParts[2]) < atoiOr0(oldParts[2]) || atoiOr0(newParts[3]) < atoiOr0(oldParts[3])
	}
	if oldKind == newKind && enumSetFamilies[oldKind] {
		return !enumSetExtends(oldText, newText, backslashEscapes)
	}
	// A dropped unsigned halves the value range within any family.
	if strings.HasSuffix(oldType, "unsigned") && !strings.HasSuffix(newType, "unsigned") {
		return true
	}
	// Integer families rank across words: bigint to int loses width.
	oldWidth, oldOK := integerWidths[oldKind]
	newWidth, newOK := integerWidths[newKind]
	if oldOK && newOK {
		return newWidth < oldWidth
	}
	return true
}

// enumSetExtends reports whether one enum/set type's member list is
// the other's with values appended at the end — the only enum/set
// edit that provably keeps every stored member reference (an enum's
// index, a set's bit) meaning what it meant. Members compare as the
// raw literal text between the quotes, byte for byte: both spellings
// were gated under the same dialect, so equal text means equal value,
// and a spelling that merely resembles another is not trusted equal.
func enumSetExtends(oldText, newText string, backslashEscapes bool) bool {
	oldMembers, oldOK := enumSetMembers(oldText, backslashEscapes)
	newMembers, newOK := enumSetMembers(newText, backslashEscapes)
	if !oldOK || !newOK || len(newMembers) < len(oldMembers) {
		return false
	}
	for index, member := range oldMembers {
		if member != newMembers[index] {
			return false
		}
	}
	return true
}

// enumSetMembers extracts one enum/set type's member literals: the
// quoted texts inside its parameter group. The type gate has already
// proven one balanced parameter group of quoted values, so a scan
// that still cannot read the list reports not-ok and the caller
// grades the edit as a narrowing — a member list it cannot read is
// one it cannot prove safe.
//
//nolint:cyclop,funlen // member-list scanner; the branches are its states
func enumSetMembers(typeText string, backslashEscapes bool) ([]string, bool) {
	open := strings.IndexByte(typeText, '(')
	if open < 0 || !strings.HasSuffix(typeText, ")") {
		return nil, false
	}
	body := typeText[open+1 : len(typeText)-1]
	members := make([]string, 0, 8)
	expectQuote := true
	inQuote := false
	var member strings.Builder
	for index := 0; index < len(body); index++ {
		ch := body[index]
		if !inQuote {
			switch ch {
			case ' ':
			case ',':
				if expectQuote {
					return nil, false
				}
				expectQuote = true
			case '\'':
				if !expectQuote {
					return nil, false
				}
				inQuote = true
				member.Reset()
			default:
				return nil, false
			}
			continue
		}
		if backslashEscapes && ch == '\\' {
			if index+1 >= len(body) {
				return nil, false
			}
			member.WriteByte(ch)
			member.WriteByte(body[index+1])
			index++
			continue
		}
		if ch == '\'' {
			if index+1 < len(body) && body[index+1] == '\'' {
				index++
				member.WriteByte('\'')
				continue
			}
			inQuote = false
			members = append(members, member.String())
			expectQuote = false
			continue
		}
		member.WriteByte(ch)
	}
	if inQuote || expectQuote {
		return nil, false
	}
	return members, true
}

// charsetChangeTier grades a column charset/collation edit by what the
// rendered statement does. A collation change inside one charset
// reorders comparisons and re-encodes nothing; a charset change
// re-encodes every stored value — the proven expansions cannot lose a
// character, everything else is unproven (a strict server refuses the
// lossy ones, a non-strict one rewrites them silently) and grades
// data_loss. A clause the render will not emit (a charset staged on a
// non-string type) stays instant.
func charsetChangeTier(current *columnDefinition, draft domain.StructureColumn) string {
	typeText := strings.TrimSpace(draft.Type)
	if typeText == "" && current != nil {
		typeText = current.Type
	}
	if !isStringTypeName(typeText) {
		return domain.StructureTierInstant
	}
	from := strings.ToLower(currentCharset(current))
	to := strings.ToLower(strings.TrimSpace(draft.Charset))
	if to == "" || to == from {
		return domain.StructureTierInstant
	}
	if provableCharsetExpansions[to][from] {
		return domain.StructureTierRebuild
	}
	return domain.StructureTierDataLoss
}

// provableCharsetExpansions holds the charset moves where every source
// value has a representation in the target, keyed by target — latin1
// (cp1252) and ascii sit inside the utf8 spellings, utf8mb3 inside
// utf8mb4 — so the re-encoding cannot lose a character.
var provableCharsetExpansions = map[string]map[string]bool{
	"utf8mb4": {"latin1": true, "ascii": true, "utf8": true, "utf8mb3": true},
	"utf8mb3": {"latin1": true, "ascii": true},
}

func atoiOr0(text string) int {
	value, _ := strconv.Atoi(text)
	return value
}

func typeKind(typeText string) string {
	return kindPattern.FindString(typeText)
}

func maxTier(one, other string) string {
	if tierRank(one) >= tierRank(other) {
		return one
	}
	return other
}

func tierRank(tier string) int {
	switch tier {
	case domain.StructureTierDataLoss:
		return 2
	case domain.StructureTierRebuild:
		return 1
	default:
		return 0
	}
}

func worstTier(statements []domain.StructureStatement) string {
	worst := domain.StructureTierInstant
	for _, statement := range statements {
		worst = maxTier(worst, statement.Tier)
	}
	return worst
}

func confirmHashOf(statements []domain.StructureStatement) string {
	sqls := make([]string, len(statements))
	for index := range statements {
		sqls[index] = statements[index].Sql
	}
	return domain.ConfirmHash(sqls)
}

// --- applying ---------------------------------------------------------

// ApplyStructureChange replans the draft against the snapshot the plan
// came from, refuses a hash that no longer matches the reviewed plan
// (the client's fingerprint check makes that unreachable in practice —
// the check stays as the invariant's guard), then runs the statements
// one by one — replan and execution on one pinned pool connection. A
// read-only connection refuses up front: the server-side
// transaction_read_only switch does not cover DDL (implicit commit
// runs outside it), so the client gate is the only DDL line. The
// first failure stops the run; applied statements stay applied — DDL
// commits implicitly, there is no rollback to offer, and the report
// says exactly how far it reached.
func (conn *Conn) ApplyStructureChange(ctx context.Context, snapshot domain.StructureSnapshot, draft domain.StructureDraft, confirmHash string) (domain.StructureApplyResult, error) {
	if conn.readOnly {
		return domain.StructureApplyResult{}, domain.NewError(domain.ErrCodeConnReadOnly,
			map[string]any{"host": conn.host, "port": conn.port}, "")
	}
	pooled, err := conn.db.Conn(ctx)
	if err != nil {
		return domain.StructureApplyResult{}, conn.wrapQueryError(err)
	}
	defer pooled.Close()

	plan, err := conn.planStructure(ctx, pooled, snapshot, draft)
	if err != nil {
		return domain.StructureApplyResult{}, err
	}
	if plan.ConfirmHash != confirmHash {
		return domain.StructureApplyResult{}, domain.NewError(domain.ErrCodeStructureDrifted, nil, "")
	}

	result := domain.StructureApplyResult{
		Statuses: make([]domain.StructureStatementStatus, len(plan.Statements)),
	}
	for index, statement := range plan.Statements {
		if _, err := pooled.ExecContext(ctx, statement.Sql); err != nil {
			if errors.Is(err, context.Canceled) {
				// The transport maps this to query.cancelled; the current
				// table is the record of how far the run reached.
				return domain.StructureApplyResult{}, err
			}
			result.Statuses[index] = domain.StructureStatementStatus{
				Index: index, Status: domain.StructureStatusFailed,
				Error: statementError(fmt.Sprintf("statement[%d]", index), err),
			}
			for skipped := index + 1; skipped < len(plan.Statements); skipped++ {
				result.Statuses[skipped] = domain.StructureStatementStatus{
					Index: skipped, Status: domain.StructureStatusSkipped,
				}
			}
			return result, nil
		}
		result.Statuses[index] = domain.StructureStatementStatus{
			Index: index, Status: domain.StructureStatusApplied,
		}
		result.Applied++
	}
	return result, nil
}

// statementError shapes one failed statement's error like the edit
// channel's apply failures: the raw reason and the protocol error
// code, which survives server localization.
func statementError(where string, err error) *domain.Error {
	params := map[string]any{"reason": err.Error(), "where": where}
	var mysqlErr *mysql.MySQLError
	if errors.As(err, &mysqlErr) {
		params["err_code"] = mysqlErr.Number
	}
	return domain.NewError(domain.ErrCodeQueryApplyFailed, params, "")
}
