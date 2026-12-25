package mysql

import (
	"context"
	"database/sql"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/ykan821/relvia/internal/domain"
)

// defaultPageLimit applies when the request leaves the limit unset.
const defaultPageLimit = 100

// Query executes one bounded, structured query. Cell encoding follows
// the wire's contract (domain/query.go): values that would lose
// precision in JavaScript (BIGINT, DECIMAL) travel as strings;
// date-times keep database display format.
//
//nolint:cyclop,funlen // linear pipeline; one section per paging concern
func (conn *Conn) Query(ctx context.Context, spec domain.QuerySpec) (domain.Result, error) {
	if spec.Schema == "" || spec.Table == "" {
		return domain.Result{}, domain.NewError(domain.ErrCodeRpcBadParams,
			map[string]any{"reason": "schema and table are required"}, "")
	}
	// Cursor pages append to a result whose total the first page already
	// set; the combination has no meaning and would poison the COUNT
	// arguments (the keyset predicate never reaches countRows), so the
	// contract rejects it up front.
	if spec.Cursor != nil && spec.IncludeTotal {
		return domain.Result{}, domain.NewError(domain.ErrCodeRpcBadParams,
			map[string]any{"reason": "cursor and include_total are mutually exclusive"}, "")
	}
	// Last page shares the same conflict surface: the mode derives the
	// offset from COUNT itself, a cursor would fight the derived window.
	if spec.Cursor != nil && spec.Page.Mode == domain.PageModeLast {
		return domain.Result{}, domain.NewError(domain.ErrCodeRpcBadParams,
			map[string]any{"reason": "cursor and page mode last are mutually exclusive"}, "")
	}
	var where string
	var args []any
	if raw := strings.TrimSpace(spec.Where); raw != "" {
		where = raw // verbatim; channel controls see QuerySpec.Where
	} else {
		var err error
		where, args, err = renderFilter(spec.Filter)
		if err != nil {
			return domain.Result{}, err
		}
	}

	limit := spec.Page.Limit
	if limit <= 0 {
		limit = defaultPageLimit
	}
	if limit > domain.MaxPageLimit {
		limit = domain.MaxPageLimit
	}
	spec.Page.Limit = limit // echo the resolved window back
	offset := spec.Page.Offset
	if offset < 0 {
		offset = 0
	}

	// Last page: COUNT resolves the window first, the fetch follows.
	// Counting before seeking keeps the order monotone — a failed count
	// short-circuits before any page work — and the count's cost is
	// what the mode asked for; the seek itself stays a plain offset
	// window at the derived position.
	if spec.Page.Mode == domain.PageModeLast {
		total, err := conn.countRows(ctx, spec, where, args)
		if err != nil {
			return domain.Result{}, err
		}
		if total == 0 {
			offset = 0
		} else {
			offset = int(((total - 1) / int64(limit)) * int64(limit))
		}
		spec.Page.Offset = offset // echo the resolved window back
		spec.IncludeTotal = false // total already paid for; no second COUNT
	}

	// Probe one row past the page limit so the driver knows whether
	// another page exists without a separate COUNT(*); keep the readout
	// SQL at the requested page limit so it matches the returned rows.
	displayQuery, _, err := buildSelect(spec, where, nil, limit, offset)
	if err != nil {
		return domain.Result{}, err
	}
	execQuery, args, err := buildSelect(spec, where, args, limit+1, offset)
	if err != nil {
		return domain.Result{}, err
	}

	started := time.Now()
	var result domain.Result
	err = runWatched(ctx, conn.db, conn.dsn, func(leased *sql.Conn) error {
		rows, err := leased.QueryContext(ctx, execQuery, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		collected, err := collectRows(rows, int64(limit), time.Since(started).Milliseconds(), spec.Page)
		if err != nil {
			return err
		}
		// A full page is the normal pagination case, not a truncation —
		// Truncated belongs to the free-SQL channel; the +1 probe row
		// becomes HasMore here.
		hasMore := collected.Truncated
		collected.HasMore = &hasMore
		collected.Truncated = false
		collected.Sql = displayQuery
		result = collected
		return nil
	})
	if err != nil {
		// Cancellation escapes the coding funnels as the context
		// error itself; the query service maps it to query.cancelled.
		return domain.Result{}, conn.classifyQueryError(err)
	}
	if spec.IncludeTotal {
		total, err := conn.countRows(ctx, spec, where, args)
		if err != nil {
			return domain.Result{}, err
		}
		result.Total = &total
	}
	return result, nil
}

// buildSelect assembles the final statement from a resolved WHERE. With
// a cursor the OFFSET window becomes a keyset predicate: `(a, b) > (?, ?)`
// positions the next page at the sort index instead of rescanning and
// discarding offset rows — deep pages cost the same as the first one.
//
//nolint:cyclop,funlen // cursor contract checks, then statement assembly
func buildSelect(spec domain.QuerySpec, where string, whereArgs []any, limit, offset int) (string, []any, error) {
	args := whereArgs
	if spec.Cursor != nil {
		if len(spec.Order) == 0 {
			return "", nil, domain.NewError(domain.ErrCodeRpcBadParams,
				map[string]any{"reason": "cursor requires order"}, "")
		}
		if len(spec.Cursor.Columns) == 0 || len(spec.Cursor.Columns) != len(spec.Cursor.Values) {
			return "", nil, domain.NewError(domain.ErrCodeRpcBadParams,
				map[string]any{"reason": "cursor columns and values must be non-empty and aligned"}, "")
		}
		for _, value := range spec.Cursor.Values {
			if value == nil {
				return "", nil, domain.NewError(domain.ErrCodeRpcBadParams,
					map[string]any{"reason": "cursor values must not be null"}, "")
			}
		}
		// The keyset contract: cursor columns are the
		// order prefix. A row constructor carries one comparison for
		// every column, so an order mixing directions over the cursor
		// prefix has no correct single comparison — it must fail loudly
		// instead of paginating wrong.
		for index, column := range spec.Cursor.Columns {
			if index >= len(spec.Order) || spec.Order[index].Column != column {
				return "", nil, domain.NewError(domain.ErrCodeRpcBadParams,
					map[string]any{"reason": "cursor columns must be the order prefix"}, "")
			}
		}
		for _, term := range spec.Order[:len(spec.Cursor.Columns)] {
			if term.Dir != spec.Order[0].Dir {
				return "", nil, domain.NewError(domain.ErrCodeRpcBadParams,
					map[string]any{"reason": "cursor requires a single-direction order"}, "")
			}
		}
		// The comparison direction follows the ORDER BY terms — all one
		// direction, per the checks above.
		comparison := ">"
		if spec.Order[0].Dir == domain.SortDesc {
			comparison = "<"
		}
		quoted := make([]string, len(spec.Cursor.Columns))
		placeholders := make([]string, len(spec.Cursor.Values))
		for index, column := range spec.Cursor.Columns {
			quoted[index] = quoteIdent(column)
			placeholders[index] = "?"
		}
		predicate := fmt.Sprintf("(%s) %s (%s)",
			strings.Join(quoted, ", "), comparison, strings.Join(placeholders, ", "))
		if where != "" {
			// Parenthesized: the raw WHERE may contain OR at its top level.
			predicate = "(" + where + ") AND " + predicate
		}
		where = predicate
		args = append(args, spec.Cursor.Values...)
		offset = 0
	}

	query := fmt.Sprintf("SELECT %s FROM %s.%s",
		columnList(spec.Columns),
		quoteIdent(spec.Schema), quoteIdent(spec.Table))
	if where != "" {
		query += " WHERE " + where
	}
	if orderBy := orderList(spec.Order); orderBy != "" {
		query += " ORDER BY " + orderBy
	}
	// A limit of zero or less emits no LIMIT clause. Only the export's
	// stream path passes it — the query channel clamps limit above
	// zero before paging — and that statement must run unbounded.
	if limit > 0 {
		if offset == 0 {
			query += fmt.Sprintf(" LIMIT %d", limit)
		} else {
			query += fmt.Sprintf(" LIMIT %d OFFSET %d", limit, offset)
		}
	}
	return query, args, nil
}

func columnList(columns []string) string {
	if len(columns) == 0 {
		return "*"
	}
	quoted := make([]string, len(columns))
	for index, column := range columns {
		quoted[index] = quoteIdent(column)
	}
	return strings.Join(quoted, ", ")
}

func orderList(order []domain.OrderTerm) string {
	if len(order) == 0 {
		return ""
	}
	terms := make([]string, len(order))
	for index, term := range order {
		dir := "ASC"
		if term.Dir == domain.SortDesc {
			dir = "DESC"
		}
		terms[index] = quoteIdent(term.Column) + " " + dir
	}
	return strings.Join(terms, ", ")
}

func (conn *Conn) countRows(ctx context.Context, spec domain.QuerySpec, where string, args []any) (int64, error) {
	query := fmt.Sprintf("SELECT COUNT(*) FROM %s.%s",
		quoteIdent(spec.Schema), quoteIdent(spec.Table))
	if where != "" {
		query += " WHERE " + where
	}
	var total int64
	err := runWatched(ctx, conn.db, conn.dsn, func(leased *sql.Conn) error {
		return leased.QueryRowContext(ctx, query, args...).Scan(&total)
	})
	if err != nil {
		return 0, conn.classifyQueryError(err) // cancellation stays itself
	}
	return total, nil
}

func collectRows(rows *sql.Rows, rowCap, elapsedMs int64, page domain.Page) (domain.Result, error) {
	columnTypes, err := rows.ColumnTypes()
	if err != nil {
		return domain.Result{}, fmt.Errorf("mysql: column types: %w", err)
	}
	columnNames, err := rows.Columns()
	if err != nil {
		return domain.Result{}, fmt.Errorf("mysql: column names: %w", err)
	}

	columns := make([]domain.ResultColumn, len(columnNames))
	for index := range columnNames {
		nullable, _ := columnTypes[index].Nullable()
		columns[index] = domain.ResultColumn{
			Name:     columnNames[index],
			Type:     columnTypes[index].DatabaseTypeName(),
			Nullable: nullable,
		}
	}
	scanArgs, rawValues := rawScanArgs(columnNames)

	rowList := make([][]any, 0, rowCap)
	truncated := false
	for rows.Next() {
		// A queued next row beyond the cap means the statement produced
		// more than the reader will take.
		if int64(len(rowList)) >= rowCap {
			truncated = true
			break
		}
		if err := rows.Scan(scanArgs...); err != nil {
			return domain.Result{}, fmt.Errorf("mysql: scan row: %w", err)
		}
		row := make([]any, len(columnNames))
		for index, raw := range rawValues {
			row[index] = encodeCell(raw, columnTypes[index].DatabaseTypeName())
		}
		rowList = append(rowList, row)
	}
	if err := rows.Err(); err != nil {
		return domain.Result{}, fmt.Errorf("mysql: iterate rows: %w", err)
	}

	return domain.Result{
		Columns:   columns,
		Rows:      rowList,
		Page:      page,
		ElapsedMs: elapsedMs,
		Truncated: truncated,
	}, nil
}

// poolFor returns the pool whose connections open with schema as the
// default database. The default cannot travel on the shared pool: a
// `USE` would hand the next borrower a session whose unqualified names
// resolve against the previous schema — the default is baked into a
// per-schema DSN instead, and the shared pool keeps the configured
// one, untouched.
func (conn *Conn) poolFor(schema string) (*sql.DB, error) {
	if schema == "" {
		return conn.db, nil
	}
	conn.schemaMutex.Lock()
	defer conn.schemaMutex.Unlock()
	if conn.closed {
		// Close already drained the pools — a fresh one here would
		// outlive the connection with nothing left to release it.
		return nil, fmt.Errorf("mysql: connection closed")
	}
	if pool, ok := conn.schemaPools[schema]; ok {
		return pool, nil
	}
	cfg := *conn.dsn
	cfg.DBName = schema
	pool, err := sql.Open("mysql", cfg.FormatDSN())
	if err != nil {
		return nil, domain.NewError(domain.ErrCodeDriverDial,
			map[string]any{"schema": schema}, err.Error())
	}
	conn.schemaPools[schema] = pool
	return pool, nil
}

// ExecSql runs one free-form statement (the SQL editor channel); the
// server's own privileges are the only gate. A schema runs the
// statement with that database as the session default (a per-schema
// pool, see poolFor); no schema keeps the connection's configured
// default.
func (conn *Conn) ExecSql(ctx context.Context, statement, schema string, rowCap int) (domain.Result, error) {
	if rowCap <= 0 || rowCap > domain.MaxPageLimit {
		rowCap = domain.MaxPageLimit
	}
	pool, err := conn.poolFor(schema)
	if err != nil {
		return domain.Result{}, err
	}
	started := time.Now()
	var result domain.Result
	err = runWatched(ctx, pool, conn.dsn, func(leased *sql.Conn) error {
		rows, err := leased.QueryContext(ctx, statement)
		if err != nil {
			return err
		}
		defer rows.Close()
		collected, err := collectResult(rows, statement, rowCap, started)
		if err != nil {
			return err
		}
		result = collected
		return nil
	})
	if err != nil {
		return domain.Result{}, conn.classifyQueryError(err) // cancellation stays itself
	}
	return result, nil
}

func collectResult(rows *sql.Rows, statement string, rowCap int, started time.Time) (domain.Result, error) {
	result, err := collectRows(rows, int64(rowCap), time.Since(started).Milliseconds(), domain.Page{Limit: rowCap})
	if err != nil {
		return domain.Result{}, err
	}
	result.Sql = statement
	return result, nil
}

// encodeCell applies the wire cell-encoding rules by database type.
//
//nolint:cyclop // one encoding rule per type family
func encodeCell(raw sql.RawBytes, databaseType string) any {
	if raw == nil {
		return nil
	}
	// Binary payload preview: a length marker, never the
	// bytes — keeps "has data" visibly apart from NULL without moving
	// the payload across the wire. Export files write the shared length
	// placeholder instead (exportCell).
	if binaryKind(databaseType) {
		return map[string]any{"binary": len(raw)}
	}
	switch databaseType {
	// BIGINT may exceed JavaScript's safe integer range: keep as string.
	case "BIGINT", "UNSIGNED BIGINT":
		return string(raw)
	// DECIMAL keeps exact decimal representation as string.
	case "DECIMAL", "NUMERIC", "UNSIGNED DECIMAL":
		return string(raw)
	// Integer types fit the safe range: emit JSON numbers. The driver
	// reports unsigned kinds with the modifier FIRST ("UNSIGNED BIGINT").
	case "TINYINT", "SMALLINT", "MEDIUMINT", "INT",
		"UNSIGNED TINYINT", "UNSIGNED SMALLINT", "UNSIGNED MEDIUMINT", "UNSIGNED INT",
		"YEAR":
		if value, err := strconv.ParseInt(string(raw), 10, 64); err == nil {
			return value
		}
		return string(raw)
	case "FLOAT", "DOUBLE":
		if value, err := strconv.ParseFloat(string(raw), 64); err == nil {
			return value
		}
		return string(raw)
	// Date/time arrives in MySQL display format via RawBytes; pass through.
	case "DATE", "DATETIME", "TIMESTAMP", "TIME":
		return string(raw)
	default:
		return string(raw)
	}
}
