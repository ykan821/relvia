package mysql

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"github.com/go-sql-driver/mysql"

	"github.com/ykan821/relvia/internal/domain"
)

// maxReadBackRows caps post-commit per-row read-backs so large bulk
// commits skip N+1 SELECTs and let the client refresh the page instead.
const maxReadBackRows = 50

// ApplyChanges commits the buffered edits as one transaction: updates,
// deletes, and inserts each run as their own parameterized statements
// in one batch; any statement error rolls the whole set back. Writes
// are last-write-wins — no version check, and a zero-match update or
// delete (the row vanished concurrently) commits as a no-op rather
// than failing the set.
//
//nolint:cyclop // one guarded loop per change kind
func (conn *Conn) ApplyChanges(ctx context.Context, changes domain.ChangeSet) (domain.ApplyResult, error) {
	if len(changes.KeyColumns) == 0 {
		// Every row pins by its key values; a set without keys has no
		// anchor to write through.
		return domain.ApplyResult{}, domain.NewError(domain.ErrCodeRpcBadParams,
			map[string]any{"reason": "at least one key column is required"}, "")
	}
	if len(changes.Updates)+len(changes.Deletes)+len(changes.Inserts) == 0 {
		return domain.ApplyResult{}, domain.NewError(domain.ErrCodeRpcBadParams,
			map[string]any{"reason": "change set is empty"}, "")
	}

	result := domain.ApplyResult{}
	err := runWatched(ctx, conn.db, conn.dsn, func(leased *sql.Conn) error {
		tx, err := leased.BeginTx(ctx, nil)
		if err != nil {
			return applyError(err)
		}
		// The deferred rollback is a no-op once Commit succeeds.
		defer func() { _ = tx.Rollback() }()
		updatedKeys := make([][]any, 0, len(changes.Updates))
		for _, update := range changes.Updates {
			if err := applyRowUpdate(ctx, tx, changes, update); err != nil {
				return applyError(err)
			}
			result.UpdatedRows++
			updatedKeys = append(updatedKeys, postUpdateKeys(changes, update))
		}
		for _, delete := range changes.Deletes {
			if err := applyRowDelete(ctx, tx, changes, delete); err != nil {
				return applyError(err)
			}
			result.DeletedRows++
		}
		insertedKeyTuples := make([][]any, 0, len(changes.Inserts))
		for _, insert := range changes.Inserts {
			key, err := applyRowInsert(ctx, tx, changes, insert)
			if err != nil {
				return applyError(err)
			}
			result.InsertedRows++
			result.InsertedKeys = append(result.InsertedKeys, key)
			tuple, _ := insertedRowKeys(changes, insert, key)
			insertedKeyTuples = append(insertedKeyTuples, tuple)
		}
		if err := tx.Commit(); err != nil {
			return applyError(err)
		}
		// Read back fresh rows after Commit so a read-back failure never
		// rolls back an already-valid write, and skip read-back on large
		// batches to avoid N+1 overhead (the client refreshes the page).
		if len(updatedKeys)+len(insertedKeyTuples) <= maxReadBackRows {
			if len(updatedKeys) > 0 {
				if rows, err := readRowsByKeys(ctx, leased, changes, updatedKeys); err == nil {
					result.UpdatedData = rows
				}
			}
			if len(insertedKeyTuples) > 0 {
				if rows, err := readRowsByKeys(ctx, leased, changes, insertedKeyTuples); err == nil {
					result.InsertedData = rows
				}
			}
		}
		return nil
	})
	if err != nil {
		return domain.ApplyResult{}, err
	}
	return result, nil
}

func applyRowUpdate(ctx context.Context, tx *sql.Tx, changes domain.ChangeSet, update domain.RowUpdate) error {
	if len(update.Sets) == 0 {
		return fmt.Errorf("row has no changes")
	}
	sets := make([]string, len(update.Sets))
	args := make([]any, 0, len(update.Sets)+1)
	for index, set := range update.Sets {
		sets[index] = quoteIdent(set.Column) + " = ?"
		args = append(args, set.Value)
	}
	table, whereArgs, err := keyedTable(changes, update.KeyValues)
	if err != nil {
		return err
	}
	args = append(args, whereArgs...)

	query := "UPDATE " + table + " SET " + strings.Join(sets, ", ") + " WHERE " + keyWhere(changes)
	_, err = tx.ExecContext(ctx, query, args...)
	return err
}

func applyRowDelete(ctx context.Context, tx *sql.Tx, changes domain.ChangeSet, delete domain.RowDelete) error {
	table, whereArgs, err := keyedTable(changes, delete.KeyValues)
	if err != nil {
		return err
	}
	query := "DELETE FROM " + table + " WHERE " + keyWhere(changes)
	_, err = tx.ExecContext(ctx, query, append([]any{}, whereArgs...)...)
	return err
}

// applyRowInsert inserts one row and reports the server-assigned key
// where MySQL offers one: auto-increment columns surface through
// LastInsertId; natural-key inserts (the value came in the change set)
// report nil — the caller refreshes by query when it cares.
func applyRowInsert(ctx context.Context, tx *sql.Tx, changes domain.ChangeSet, insert domain.RowInsert) (any, error) {
	query, args := insertStatement(changes, insert)
	result, err := tx.ExecContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	id, err := result.LastInsertId()
	if err != nil || id == 0 {
		return nil, nil
	}
	return id, nil
}

// insertStatement renders one insert: zero values is the user's empty
// insert row — one row of column defaults; otherwise the typed cells
// go through placeholders.
func insertStatement(changes domain.ChangeSet, insert domain.RowInsert) (string, []any) {
	table := qualifiedTable(changes)
	if len(insert.Values) == 0 {
		return "INSERT INTO " + table + " () VALUES ()", nil
	}
	columns := make([]string, len(insert.Values))
	placeholders := make([]string, len(insert.Values))
	args := make([]any, len(insert.Values))
	for index, value := range insert.Values {
		columns[index] = quoteIdent(value.Column)
		placeholders[index] = "?"
		args[index] = value.Value
	}
	return "INSERT INTO " + table + " (" + strings.Join(columns, ", ") +
		") VALUES (" + strings.Join(placeholders, ", ") + ")", args
}

func keyedTable(changes domain.ChangeSet, keyValues []any) (string, []any, error) {
	if len(keyValues) != len(changes.KeyColumns) {
		return "", nil, fmt.Errorf("key values must align with key columns")
	}
	return qualifiedTable(changes), keyValues, nil
}

// One equality per key column, AND-joined — a composite key pins its
// row with every member.
func keyWhere(changes domain.ChangeSet) string {
	parts := make([]string, len(changes.KeyColumns))
	for index, column := range changes.KeyColumns {
		parts[index] = quoteIdent(column) + " = ?"
	}
	return strings.Join(parts, " AND ")
}

func qualifiedTable(changes domain.ChangeSet) string {
	return quoteIdent(changes.Schema) + "." + quoteIdent(changes.Table)
}

func postUpdateKeys(changes domain.ChangeSet, update domain.RowUpdate) []any {
	keys := append([]any(nil), update.KeyValues...)
	for _, set := range update.Sets {
		for index, column := range changes.KeyColumns {
			if set.Column == column {
				keys[index] = set.Value
			}
		}
	}
	return keys
}

func insertedRowKeys(changes domain.ChangeSet, insert domain.RowInsert, lastID any) ([]any, bool) {
	keys := make([]any, len(changes.KeyColumns))
	for index, column := range changes.KeyColumns {
		for _, cell := range insert.Values {
			if cell.Column == column && cell.Value != nil {
				keys[index] = cell.Value
				break
			}
		}
		if keys[index] == nil && len(changes.KeyColumns) == 1 && lastID != nil {
			keys[index] = lastID
		}
		if keys[index] == nil {
			return nil, false
		}
	}
	return keys, true
}

func readRowsByKeys(ctx context.Context, conn *sql.Conn, changes domain.ChangeSet, keyTuples [][]any) ([][]any, error) {
	query := "SELECT * FROM " + qualifiedTable(changes) + " WHERE " + keyWhere(changes) + " LIMIT 1"
	out := make([][]any, len(keyTuples))
	for index, tuple := range keyTuples {
		if len(tuple) != len(changes.KeyColumns) {
			continue
		}
		row, err := readSingleRow(ctx, conn, query, tuple)
		if err != nil {
			return nil, err
		}
		out[index] = row
	}
	return out, nil
}

func readSingleRow(ctx context.Context, conn *sql.Conn, query string, args []any) ([]any, error) {
	rows, err := conn.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	columnNames, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	columnTypes, err := rows.ColumnTypes()
	if err != nil {
		return nil, err
	}
	if !rows.Next() {
		return nil, rows.Err()
	}
	scanArgs, rawValues := rawScanArgs(columnNames)
	if err := rows.Scan(scanArgs...); err != nil {
		return nil, err
	}
	encoded := make([]any, len(columnNames))
	for index, raw := range rawValues {
		encoded[index] = encodeCell(raw, columnTypes[index].DatabaseTypeName())
	}
	return encoded, rows.Err()
}

func applyError(err error) error {
	err = mapKilled(err)
	if errors.Is(err, context.Canceled) {
		// Cancellation escapes the coding funnel as the context error
		// itself; the query service maps it to query.cancelled.
		return err
	}
	params := map[string]any{"reason": err.Error()}
	// The protocol-level code survives server localization; the text
	// message does not.
	var mysqlErr *mysql.MySQLError
	if errors.As(err, &mysqlErr) {
		params["err_code"] = mysqlErr.Number
	}
	return domain.NewError(domain.ErrCodeQueryApplyFailed, params, "")
}
