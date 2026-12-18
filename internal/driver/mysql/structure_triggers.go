package mysql

// The triggers section's plan: the draft's trigger rows resolve
// against the current triggers, and MySQL's missing ALTER or RENAME
// TRIGGER means every edit renders a DROP+CREATE pair of standalone
// statements — never ALTER clauses. Each CREATE carries a PRECEDES
// clause pinning the trigger back into its original execution slot
// (the slot is the trigger's position among the table's triggers of
// the same timing and event, read off ACTION_ORDER): without it a
// recreated trigger would land at the group's tail and silently
// reorder execution. A PRECEDES reference must exist at create time,
// so the creates run with the deepest slot first.

import (
	"context"
	"database/sql"
	"fmt"
	"sort"
	"strings"

	"github.com/ykan821/relvia/internal/domain"
)

// triggerGroupKey identifies one execution-order group: the table's
// triggers of the same timing and event run in creation order, and a
// PRECEDES reference never crosses a group boundary.
type triggerGroupKey struct {
	timing string
	event  string
}

// triggerDefinition is one current trigger read whole for planning. Order
// is the trigger's slot inside its group (the catalog's ACTION_ORDER);
// it orders recreated triggers and stays internal — the wire's
// TriggerMeta carries no order.
type triggerDefinition struct {
	Name   string
	Timing string // ACTION_TIMING verbatim: BEFORE / AFTER
	Event  string // EVENT_MANIPULATION verbatim: INSERT / UPDATE / DELETE
	Body   string // ACTION_STATEMENT verbatim
	Order  int64
}

// triggerStatement is one standalone statement with the trigger name
// it belongs to (a trigger statement is not an ALTER clause, so each
// statement carries its own display name).
type triggerStatement struct {
	name string
	sql  string
}

// triggerPlan carries the section's statements in the mandated order:
// every drop precedes every create (a drop releases a name; a
// create's PRECEDES reference must exist by then).
type triggerPlan struct {
	drop   []triggerStatement
	create []triggerStatement
}

func (plan triggerPlan) empty() bool {
	return len(plan.drop) == 0 && len(plan.create) == 0
}

// triggerCreate is one pending CREATE with the slot-restore inputs:
// the claimed trigger's slot and whether the row's target group is
// still the claimed trigger's catalog group (a row that edits timing
// or event left its group, and a PRECEDES reference across groups is
// not legal SQL — it appends last in its new group instead).
type triggerCreate struct {
	name       string
	timing     string
	event      string
	body       string
	originName string
	originSlot int64
	stayGroup  bool
	precedes   string
}

// claimedTrigger is one claimed origin's draft target: the post-draft
// name and the normalized target group. A surviving successor is
// referenced under its post-draft name, so a renamed sibling is
// referenced by its new name.
type claimedTrigger struct {
	name   string
	timing string
	event  string
}

// triggerDefinitions reads the table's current triggers, name order. A
// read failure fails its caller whole — an empty set must never read
// as "no triggers" downstream.
func (conn *Conn) triggerDefinitions(ctx context.Context, exec catalogExecutor, schema, table string) ([]triggerDefinition, error) {
	rows, err := exec.QueryContext(ctx, `
		SELECT trigger_name, action_timing, event_manipulation, action_statement, action_order
		FROM information_schema.triggers
		WHERE trigger_schema = ? AND event_object_table = ?
		ORDER BY trigger_name`, schema, table)
	if err != nil {
		return nil, conn.wrapQueryError(err)
	}
	defer rows.Close()

	triggers := make([]triggerDefinition, 0, 2)
	for rows.Next() {
		var trigger triggerDefinition
		if err := rows.Scan(&trigger.Name, &trigger.Timing, &trigger.Event,
			&trigger.Body, &trigger.Order); err != nil {
			return nil, fmt.Errorf("mysql: scan trigger: %w", err)
		}
		triggers = append(triggers, trigger)
	}
	if err := rows.Err(); err != nil {
		return nil, conn.wrapQueryError(err)
	}
	return triggers, nil
}

// triggerChanges resolves the draft's trigger rows against the current
// triggers. Whole-grid semantics: a current trigger no draft row claims
// is dropped; a claimed row whose effective definition changed renders
// a DROP+CREATE pair (MySQL has no rename or in-place rewrite, and no
// narrow form — unlike checks there is no isolated flip). The body is
// opaque text — no column gate; the server's own error carries at
// apply.
func (conn *Conn) triggerChanges(
	ctx context.Context,
	pooled *sql.Conn,
	schema, table string,
	current []triggerDefinition,
	draft []domain.StructureTrigger,
) (triggerPlan, error) {
	// A nil draft carries no trigger edits at all (the field's absent
	// form); a non-nil slice is the target set, empty included. The nil
	// path also skips the local gates on purpose: a draft that edits no
	// triggers cannot collide.
	if draft == nil {
		return triggerPlan{}, nil
	}
	if len(draft) == 0 && len(current) == 0 {
		return triggerPlan{}, nil
	}

	currentByName := make(map[string]*triggerDefinition, len(current))
	for index := range current {
		currentByName[current[index].Name] = &current[index]
	}
	claimed := make(map[string]bool, len(draft))
	for _, row := range draft {
		if row.Origin != "" {
			claimed[row.Origin] = true
		}
	}
	// claimRow maps every claimed origin to the draft row's target: the
	// post-draft name and the normalized target group. A surviving
	// successor is referenced under its post-draft name, so a renamed
	// sibling is referenced by its new name.
	claimRow := make(map[string]claimedTrigger, len(draft))

	plan := triggerPlan{}
	// Whole-grid drops: a current trigger no draft row claims. A claimed-
	// and-changed trigger drops with its pair below.
	for _, trigger := range current {
		if !claimed[trigger.Name] {
			plan.drop = append(plan.drop, triggerStatement{
				name: trigger.Name,
				sql:  triggerDropClause(schema, trigger.Name),
			})
		}
	}

	creates := make([]triggerCreate, 0, len(draft))
	seen := make(map[string]bool, len(draft))
	for _, row := range draft {
		name := strings.TrimSpace(row.Name)
		if name == "" {
			return triggerPlan{}, planConflict(domain.StructureReasonTriggerNameEmpty,
				"trigger name is empty", nil)
		}
		if seen[name] {
			return triggerPlan{}, planConflict(domain.StructureReasonTriggerNameExists,
				"duplicate trigger name in the draft: "+name,
				map[string]any{"name": name})
		}
		seen[name] = true

		// A stale origin — the current trigger the row claims to edit is
		// gone (dropped by another session since the load) — refuses
		// instead of silently rebuilding it as a new trigger.
		if row.Origin != "" && currentByName[row.Origin] == nil {
			return triggerPlan{}, planConflict(domain.StructureReasonTriggerOriginMissing,
				"the trigger "+row.Origin+" no longer exists: the table may have been altered by another session; refresh and retry",
				map[string]any{"name": row.Origin})
		}
		currentRow := currentByName[row.Origin]

		// The unchanged trigger runs first: a row the server already
		// holds renders no statements — and no validation either, the
		// current trigger is its own proof. The words compare after
		// normalization (the server stores them upper-case); the body
		// compares trimmed on both sides, so incidental catalog
		// whitespace never stages a pair.
		timing := strings.ToUpper(strings.TrimSpace(row.Timing))
		event := strings.ToUpper(strings.TrimSpace(row.Event))
		if currentRow != nil && name == row.Origin &&
			timing == currentRow.Timing && event == currentRow.Event &&
			strings.TrimSpace(row.Body) == strings.TrimSpace(currentRow.Body) {
			claimRow[row.Origin] = claimedTrigger{name: name, timing: timing, event: event}
			continue
		}
		if row.Origin != "" {
			claimRow[row.Origin] = claimedTrigger{name: name, timing: timing, event: event}
		}

		// The words: canonical upper-case is what renders, whatever the
		// draft's spelling. The body: the draft's text verbatim
		// (trimmed), no column gate — an unknown column is the
		// database's error to raise at apply, verbatim.
		body := strings.TrimSpace(row.Body)
		if body == "" {
			return triggerPlan{}, planConflict(domain.StructureReasonTriggerBodyEmpty,
				"the trigger "+name+" has no body",
				map[string]any{"name": name})
		}
		if timing != "BEFORE" && timing != "AFTER" {
			return triggerPlan{}, planConflict(domain.StructureReasonTriggerTimingInvalid,
				"the trigger "+name+" stages an invalid timing: "+row.Timing,
				map[string]any{"name": name})
		}
		if event != "INSERT" && event != "UPDATE" && event != "DELETE" {
			return triggerPlan{}, planConflict(domain.StructureReasonTriggerEventInvalid,
				"the trigger "+name+" stages an invalid event: "+row.Event,
				map[string]any{"name": name})
		}

		next := triggerCreate{
			name:       name,
			timing:     timing,
			event:      event,
			body:       body,
			originSlot: -1,
		}
		if currentRow != nil {
			// The definition change drops the trigger it edits — the
			// same name (the drop precedes the create) or the rename's
			// origin name.
			plan.drop = append(plan.drop, triggerStatement{
				name: row.Origin,
				sql:  triggerDropClause(schema, row.Origin),
			})
			next.originName = row.Origin
			next.originSlot = currentRow.Order
			next.stayGroup = timing == currentRow.Timing && event == currentRow.Event
		}
		creates = append(creates, next)
	}

	// The schema-scope name gate: trigger names are unique across every
	// table of the schema, so a new (or renamed) name must not collide
	// with any existing trigger.
	newNames := make([]string, 0, len(draft))
	for _, row := range draft {
		if row.Origin == "" || strings.TrimSpace(row.Name) != row.Origin {
			newNames = append(newNames, strings.TrimSpace(row.Name))
		}
	}
	if len(newNames) > 0 {
		owners, err := conn.schemaTriggerOwners(ctx, pooled, schema)
		if err != nil {
			return triggerPlan{}, err
		}
		if name, owner, taken := schemaNameCollision(owners, draft, current, claimed,
			func(row domain.StructureTrigger) (string, string) {
				return strings.TrimSpace(row.Name), row.Origin
			},
			func(definition triggerDefinition) string { return definition.Name }); taken {
			return triggerPlan{}, planConflict(domain.StructureReasonTriggerNameExists,
				"the trigger name "+name+" is already used by "+owner,
				map[string]any{"name": name, "table": owner})
		}
	}

	plan.create = orderTriggerCreates(schema, table, creates, current, claimRow)

	// Drops emit in name order: the block reads as one sorted list,
	// and a row reorder does not move the statements, so the confirm
	// hash stays stable.
	sort.SliceStable(plan.drop, func(i, j int) bool {
		return plan.drop[i].name < plan.drop[j].name
	})
	return plan, nil
}

// orderTriggerCreates resolves each staying create's PRECEDES clause
// and orders the creates for execution. Within one (timing, event)
// group the recreated triggers run deepest slot first: a PRECEDES
// reference names a trigger that must exist by then, and that trigger
// — the nearest surviving successor — sits at a higher slot, created
// earlier in this descending order. Rows without a usable original
// slot (draft adds and group movers) append after them, name order;
// groups iterate in word order — the order across groups is inert,
// only kept deterministic.
//
//nolint:cyclop,funlen // slot ordering and precedes resolution; one rule per branch
func orderTriggerCreates(
	schema, table string,
	creates []triggerCreate,
	current []triggerDefinition,
	claimRow map[string]claimedTrigger,
) []triggerStatement {
	// The current groups in slot order: the successor scan walks a group
	// ascending, and the first candidate past the slot is the nearest.
	groups := make(map[triggerGroupKey][]triggerDefinition)
	for _, trigger := range current {
		key := triggerGroupKey{trigger.Timing, trigger.Event}
		groups[key] = append(groups[key], trigger)
	}
	for key := range groups {
		defs := groups[key]
		sort.SliceStable(defs, func(i, j int) bool {
			if defs[i].Order != defs[j].Order {
				return defs[i].Order < defs[j].Order
			}
			return defs[i].Name < defs[j].Name
		})
	}

	// Precedes resolution: the nearest same-group survivor past the
	// claimed slot — claimed by a row that stays in this group, and
	// never the row's own origin. Nothing qualifies (a sole trigger, a
	// dropped or moved-out tail): no clause, the append lands where
	// the group's end already orders the trigger.
	for index := range creates {
		create := &creates[index]
		if !create.stayGroup {
			continue
		}
		for _, def := range groups[triggerGroupKey{create.timing, create.event}] {
			if def.Order <= create.originSlot || def.Name == create.originName {
				continue
			}
			sibling, ok := claimRow[def.Name]
			if !ok || sibling.timing != create.timing || sibling.event != create.event {
				continue
			}
			create.precedes = sibling.name
			break
		}
	}

	// Group the creates by their target group and emit them group by
	// group: the stayers deepest slot first, then the rows without a
	// usable slot in name order.
	targetGroups := make(map[triggerGroupKey][]triggerCreate)
	for _, create := range creates {
		key := triggerGroupKey{create.timing, create.event}
		targetGroups[key] = append(targetGroups[key], create)
	}
	keys := make([]triggerGroupKey, 0, len(targetGroups))
	for key := range targetGroups {
		keys = append(keys, key)
	}
	sort.Slice(keys, func(i, j int) bool {
		if keys[i].timing != keys[j].timing {
			return keys[i].timing < keys[j].timing
		}
		return keys[i].event < keys[j].event
	})

	statements := make([]triggerStatement, 0, len(creates))
	emit := func(item triggerCreate) {
		statements = append(statements, triggerStatement{
			name: item.name,
			sql:  triggerCreateClause(schema, table, item.name, item.timing, item.event, item.body, item.precedes),
		})
	}
	for _, key := range keys {
		items := targetGroups[key]
		var stayers, others []triggerCreate
		for _, item := range items {
			if item.stayGroup {
				stayers = append(stayers, item)
			} else {
				others = append(others, item)
			}
		}
		sort.SliceStable(stayers, func(i, j int) bool {
			if stayers[i].originSlot != stayers[j].originSlot {
				return stayers[i].originSlot > stayers[j].originSlot
			}
			return stayers[i].name < stayers[j].name
		})
		sort.SliceStable(others, func(i, j int) bool {
			return others[i].name < others[j].name
		})
		for _, item := range stayers {
			emit(item)
		}
		for _, item := range others {
			emit(item)
		}
	}
	return statements
}

// triggerCreateClause renders the CREATE TRIGGER statement: schema-
// qualified name and table, the timing and event words canonical
// upper-case, the optional PRECEDES reference between FOR EACH ROW
// and the body (the grammar's slot), and the body verbatim — the plan
// shows what will run, never a server default.
func triggerCreateClause(schema, table, name, timing, event, body, precedes string) string {
	var clause strings.Builder
	clause.WriteString("CREATE TRIGGER ")
	clause.WriteString(quoteIdent(schema))
	clause.WriteString(".")
	clause.WriteString(quoteIdent(name))
	clause.WriteString(" ")
	clause.WriteString(timing)
	clause.WriteString(" ")
	clause.WriteString(event)
	clause.WriteString(" ON ")
	clause.WriteString(quoteIdent(schema))
	clause.WriteString(".")
	clause.WriteString(quoteIdent(table))
	clause.WriteString(" FOR EACH ROW")
	if precedes != "" {
		clause.WriteString(" PRECEDES ")
		clause.WriteString(quoteIdent(precedes))
	}
	clause.WriteString(" ")
	clause.WriteString(body)
	return clause.String()
}

// triggerDropClause renders the DROP TRIGGER statement,
// schema-qualified like its create.
func triggerDropClause(schema, name string) string {
	return "DROP TRIGGER " + quoteIdent(schema) + "." + quoteIdent(name)
}

// schemaTriggerOwners maps every trigger name of the schema to its
// owning table — the schema-scope uniqueness gate's catalog.
func (conn *Conn) schemaTriggerOwners(ctx context.Context, pooled *sql.Conn, schema string) (map[string]string, error) {
	rows, err := pooled.QueryContext(ctx, `
		SELECT trigger_name, event_object_table FROM information_schema.triggers
		WHERE trigger_schema = ?`, schema)
	if err != nil {
		return nil, conn.wrapQueryError(err)
	}
	defer rows.Close()

	owners := make(map[string]string)
	for rows.Next() {
		var name, owner string
		if err := rows.Scan(&name, &owner); err != nil {
			return nil, err
		}
		owners[name] = owner
	}
	return owners, rows.Err()
}
