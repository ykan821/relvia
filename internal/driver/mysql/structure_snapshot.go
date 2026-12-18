package mysql

import (
	"context"
	"database/sql"
	"errors"

	"github.com/ykan821/relvia/internal/domain"
)

// ReadStructureSnapshot reads the table's whole current state as the
// snapshot the client holds and later sends back as the plan's diff
// base.
func (conn *Conn) ReadStructureSnapshot(ctx context.Context, schema, table string) (domain.StructureSnapshot, error) {
	pooled, err := conn.db.Conn(ctx)
	if err != nil {
		return domain.StructureSnapshot{}, conn.wrapQueryError(err)
	}
	defer pooled.Close()
	return conn.readStructureSnapshot(ctx, pooled, schema, table)
}

// readStructureSnapshot reads the exact field set planning consumes:
// the wire type and the diff's inputs mirror one another, so the
// conversion back is lossless. The table gate lives here, not in the
// plan — the plan reads no table — so a load refuses a missing table
// or a view up front, and a table dropped after the load fails at
// apply with the execution's own error.
//
//nolint:cyclop,funlen // linear read path: gate, definition reads, mapping
func (conn *Conn) readStructureSnapshot(ctx context.Context, pooled *sql.Conn, schema, table string) (domain.StructureSnapshot, error) {
	var tableType string
	var tableComment, engine, collation, rowFormat, charset sql.NullString // NULL on a view row
	err := pooled.QueryRowContext(ctx, `
		SELECT t.table_type, t.table_comment, t.engine, t.table_collation, t.row_format, c.character_set_name
		FROM information_schema.tables t
		LEFT JOIN information_schema.collations c
		  ON c.collation_name = t.table_collation
		WHERE t.table_schema = ? AND t.table_name = ?`, schema, table).
		Scan(&tableType, &tableComment, &engine, &collation, &rowFormat, &charset)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.StructureSnapshot{}, planFailed(domain.StructureReasonTableMissing,
			"table not found: "+table, map[string]any{"table": table})
	}
	if err != nil {
		return domain.StructureSnapshot{}, conn.wrapQueryError(err)
	}
	if tableType != "BASE TABLE" {
		return domain.StructureSnapshot{}, planFailed(domain.StructureReasonNotBaseTable,
			"not a base table: "+table, map[string]any{"table": table})
	}

	columns, err := conn.columnDefinitions(ctx, pooled, schema, table)
	if err != nil {
		return domain.StructureSnapshot{}, err
	}
	primaryKey, err := conn.currentPrimaryKey(ctx, pooled, schema, table)
	if err != nil {
		return domain.StructureSnapshot{}, err
	}
	indexes, err := conn.indexDefinitions(ctx, pooled, schema, table)
	if err != nil {
		return domain.StructureSnapshot{}, err
	}
	foreignKeys, err := conn.foreignKeyDefinitions(ctx, pooled, schema, table)
	if err != nil {
		return domain.StructureSnapshot{}, err
	}
	checks, err := conn.checkDefinitions(ctx, pooled, schema, table)
	if err != nil {
		return domain.StructureSnapshot{}, err
	}
	triggers, err := conn.triggerDefinitions(ctx, pooled, schema, table)
	if err != nil {
		return domain.StructureSnapshot{}, err
	}

	snapshot := domain.StructureSnapshot{
		Schema:      schema,
		Table:       table,
		PrimaryKey:  primaryKey,
		ForeignKeys: foreignKeys,
		Checks:      checks,
	}
	snapshot.Options = domain.StructureSnapshotOptions{
		Engine:    engine.String,
		Charset:   charset.String,
		Collation: collation.String,
		RowFormat: rowFormat.String,
		Comment:   tableComment.String,
	}
	snapshot.Columns = make([]domain.StructureSnapshotColumn, len(columns))
	for index, column := range columns {
		snapshot.Columns[index] = domain.StructureSnapshotColumn{
			Name:                 column.Name,
			Type:                 column.Type,
			Nullable:             column.Nullable,
			Comment:              column.Comment,
			Default:              column.Default,
			Extra:                column.Extra,
			Charset:              column.Charset.String,
			Collation:            column.Collation.String,
			GenerationExpression: column.GenerationExpression,
			Srid:                 column.Srid,
		}
	}
	snapshot.Indexes = make([]domain.StructureSnapshotIndex, len(indexes))
	for index, definition := range indexes {
		parts := make([]domain.StructureSnapshotIndexPart, len(definition.Parts))
		for part, keyPart := range definition.Parts {
			parts[part] = domain.StructureSnapshotIndexPart{
				Column:     keyPart.Column,
				Prefix:     keyPart.Prefix,
				Desc:       keyPart.Desc,
				Expression: keyPart.Expression,
			}
		}
		snapshot.Indexes[index] = domain.StructureSnapshotIndex{
			Name:      definition.Name,
			Primary:   definition.Primary,
			Unique:    definition.Unique,
			Kind:      definition.Kind,
			Parts:     parts,
			Invisible: definition.Invisible,
			Comment:   definition.Comment,
		}
	}
	snapshot.Triggers = make([]domain.StructureSnapshotTrigger, len(triggers))
	for index, trigger := range triggers {
		snapshot.Triggers[index] = domain.StructureSnapshotTrigger{
			Name:   trigger.Name,
			Timing: trigger.Timing,
			Event:  trigger.Event,
			Body:   trigger.Body,
			Order:  trigger.Order,
		}
	}
	return snapshot, nil
}

// snapshotInputs is the diff's whole input bundle, rebuilt from the
// base the caller named. The options carry no auto-increment counter —
// the snapshot has none (it moves with every insert), so a staged
// counter always renders.
type snapshotInputs struct {
	tableOptions tableOptionsDefinition
	columns      []columnDefinition
	primaryKey   []string
	indexes      []indexDefinition
	foreignKeys  []domain.ForeignKeyMeta
	checks       []domain.CheckMeta
	triggers     []triggerDefinition
}

// snapshotToInputs rebuilds the driver's read shapes from the wire
// snapshot. The field sets mirror one another exactly (the read fills
// the one shape, the conversion fills the other), so a plan against a
// round-tripped snapshot renders byte-identical statements to the plan
// that read the table live.
func snapshotToInputs(snapshot domain.StructureSnapshot) snapshotInputs {
	inputs := snapshotInputs{
		tableOptions: tableOptionsDefinition{
			engine:    snapshot.Options.Engine,
			charset:   snapshot.Options.Charset,
			collation: snapshot.Options.Collation,
			rowFormat: snapshot.Options.RowFormat,
			comment:   snapshot.Options.Comment,
		},
		primaryKey:  snapshot.PrimaryKey,
		foreignKeys: snapshot.ForeignKeys,
		checks:      snapshot.Checks,
	}
	inputs.columns = make([]columnDefinition, len(snapshot.Columns))
	for index, column := range snapshot.Columns {
		inputs.columns[index] = columnDefinition{
			Name:                 column.Name,
			Type:                 column.Type,
			Nullable:             column.Nullable,
			Comment:              column.Comment,
			Default:              column.Default,
			Extra:                column.Extra,
			Charset:              sql.NullString{String: column.Charset, Valid: column.Charset != ""},
			Collation:            sql.NullString{String: column.Collation, Valid: column.Collation != ""},
			GenerationExpression: column.GenerationExpression,
			Srid:                 column.Srid,
		}
	}
	inputs.indexes = make([]indexDefinition, len(snapshot.Indexes))
	for index, definition := range snapshot.Indexes {
		parts := make([]indexPart, len(definition.Parts))
		for part, keyPart := range definition.Parts {
			parts[part] = indexPart{
				Column:     keyPart.Column,
				Prefix:     keyPart.Prefix,
				Desc:       keyPart.Desc,
				Expression: keyPart.Expression,
			}
		}
		inputs.indexes[index] = indexDefinition{
			Name:      definition.Name,
			Primary:   definition.Primary,
			Unique:    definition.Unique,
			Kind:      definition.Kind,
			Parts:     parts,
			Invisible: definition.Invisible,
			Comment:   definition.Comment,
		}
	}
	inputs.triggers = make([]triggerDefinition, len(snapshot.Triggers))
	for index, trigger := range snapshot.Triggers {
		inputs.triggers[index] = triggerDefinition{
			Name:   trigger.Name,
			Timing: trigger.Timing,
			Event:  trigger.Event,
			Body:   trigger.Body,
			Order:  trigger.Order,
		}
	}
	return inputs
}
