package mysql

import (
	"bufio"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"github.com/go-sql-driver/mysql"
	"golang.org/x/text/encoding/simplifiedchinese"

	"github.com/ykan821/relvia/internal/domain"
)

// exportPageLimit is the fetch batch of the export loop: rows stream to
// the file page by page, so memory use stays at one page regardless of
// the matching set size.
const exportPageLimit = 1000

// exportMaxBatchRows caps the sql writer's rows-per-statement option:
// a giant statement is a single transaction on import and slow to
// replay — the cap keeps each statement a bounded unit.
const exportMaxBatchRows = 1000

// exportRules are the resolved encoding choices of one export run.
type exportRules struct {
	delimiter    string
	nullLiteral  string
	formulaGuard bool
	bom          bool
	header       bool
	// encoding is the CSV file's character set (utf-8 or gbk); a GBK
	// file forces bom off — the BOM is a UTF-8 marker.
	encoding string
	// indent switches json from NDJSON (one complete record per line)
	// to the indented record array; escapeNonAscii rewrites json text
	// to all-ASCII.
	indent         bool
	escapeNonAscii bool
	cellType       string
	// sql options: the INSERT verb (insert / insert_ignore /
	// replace), the rows per INSERT statement, and whether the file
	// opens with the table's CREATE statement.
	insertVerb string
	batchRows  int
	ddl        bool
}

// resolveExportRules layers the request options over the quick-path
// defaults and rejects values outside the contract. The
// format gates its own options: cell_type is an xlsx option, the
// other formats ignore it.
//
//nolint:cyclop,funlen // one contract block per export option
func resolveExportRules(format string, options domain.ExportOptions) (exportRules, error) {
	rules := exportRules{delimiter: ",", nullLiteral: `\N`, formulaGuard: true, bom: true, header: true, encoding: "utf-8", cellType: "numeric"}
	if options.Delimiter != "" {
		switch options.Delimiter {
		case ",", ";", "\t":
			rules.delimiter = options.Delimiter
		default:
			return rules, domain.NewError(domain.ErrCodeRpcBadParams,
				map[string]any{"reason": "delimiter must be one of , ; or tab"}, "")
		}
	}
	if options.NullLiteral != "" {
		switch options.NullLiteral {
		case `\N`, "NULL":
			rules.nullLiteral = options.NullLiteral
		case "EMPTY":
			rules.nullLiteral = ""
		default:
			return rules, domain.NewError(domain.ErrCodeRpcBadParams,
				map[string]any{"reason": "null_literal must be one of \\N, NULL, EMPTY"}, "")
		}
	}
	if options.FormulaGuard != nil {
		rules.formulaGuard = *options.FormulaGuard
	}
	if options.Bom != nil {
		rules.bom = *options.Bom
	}
	if options.Header != nil {
		rules.header = *options.Header
	}
	if format == "csv" {
		switch options.Encoding {
		case "", "utf-8":
			rules.encoding = "utf-8"
		case "gbk":
			rules.encoding = "gbk"
			rules.bom = false // the BOM is a UTF-8 marker
		default:
			return rules, domain.NewError(domain.ErrCodeRpcBadParams,
				map[string]any{"reason": "encoding must be utf-8 or gbk"}, "")
		}
	}
	if format == "json" {
		rules.escapeNonAscii = options.EscapeNonAscii
	}
	if format == "xlsx" {
		switch options.CellType {
		case "", "numeric":
			rules.cellType = "numeric"
		case "text":
			rules.cellType = options.CellType
		default:
			return rules, domain.NewError(domain.ErrCodeRpcBadParams,
				map[string]any{"reason": "cell_type must be numeric or text"}, "")
		}
	}
	if format == "sql" {
		switch options.InsertVerb {
		case "", "insert":
			rules.insertVerb = "insert"
		case "insert_ignore", "replace":
			rules.insertVerb = options.InsertVerb
		default:
			return rules, domain.NewError(domain.ErrCodeRpcBadParams,
				map[string]any{"reason": "insert_verb must be insert, insert_ignore or replace"}, "")
		}
		switch {
		case options.BatchRows == 0:
			rules.batchRows = sqlBatchRowsDefault
		case options.BatchRows >= 1 && options.BatchRows <= exportMaxBatchRows:
			rules.batchRows = options.BatchRows
		default:
			return rules, domain.NewError(domain.ErrCodeRpcBadParams,
				map[string]any{"reason": fmt.Sprintf("batch_rows must be 1..%d", exportMaxBatchRows)}, "")
		}
		rules.ddl = options.Ddl
	}
	rules.indent = options.Indent
	return rules, nil
}

// exportCollisionLimit caps the numbered fallback when every suffixed
// name is taken too — a loud failure beats an unbounded search.
const exportCollisionLimit = 100

// createExportFile opens the target for writing without ever
// overwriting: a taken name gets a sequence suffix (base-1.ext, …).
// O_EXCL also keeps two exports racing the same second from clobbering
// each other's file.
func createExportFile(path string) (*os.File, string, error) {
	for attempt := 0; ; attempt++ {
		target := path
		if attempt > 0 {
			if attempt > exportCollisionLimit {
				return nil, "", domain.NewError(domain.ErrCodeDriverQuery,
					nil, "every numbered name is taken: "+path)
			}
			ext := filepath.Ext(path)
			target = fmt.Sprintf("%s-%d%s", strings.TrimSuffix(path, ext), attempt, ext)
		}
		file, err := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
		if err == nil {
			return file, target, nil
		}
		if !errors.Is(err, fs.ErrExist) {
			return nil, "", domain.NewError(domain.ErrCodeDriverQuery, nil, err.Error())
		}
	}
}

// Export streams every row matching the spec into path as csv, json
// or xlsx. The paging path follows the order columns:
// an order with its primary-key tiebreaker (NOT NULL, unique tuple)
// keysets 1000-row pages; orders where keyset paging is unavailable —
// no order, no primary key, or a nullable order column — run one
// statement and stream it, one snapshot so concurrent writes cannot
// duplicate or skip rows. Any failure removes the partial file. The
// encoding rules are the export contract shared with the frontend
// encoders.
//
//nolint:cyclop,funlen // linear pipeline: guards, rules, sink, dispatch
func (conn *Conn) Export(ctx context.Context, spec domain.QuerySpec, format, path string, options domain.ExportOptions, progress func(int64)) (domain.ExportResult, error) {
	if format != "csv" && format != "json" && format != "xlsx" && format != "sql" {
		return domain.ExportResult{}, domain.NewError(domain.ErrCodeRpcBadParams,
			map[string]any{"reason": "format must be csv, json, xlsx or sql"}, "")
	}
	if path == "" {
		return domain.ExportResult{}, domain.NewError(domain.ErrCodeRpcBadParams,
			map[string]any{"reason": "path is required"}, "")
	}
	if spec.Schema == "" || spec.Table == "" {
		return domain.ExportResult{}, domain.NewError(domain.ErrCodeRpcBadParams,
			map[string]any{"reason": "schema and table are required"}, "")
	}
	// A request cursor names a grid page; the export always runs from
	// the top (carrying one would silently export a subset).
	spec.Cursor = nil
	rules, err := resolveExportRules(format, options)
	if err != nil {
		return domain.ExportResult{}, err
	}

	var where string
	var whereArgs []any
	if raw := strings.TrimSpace(spec.Where); raw != "" {
		where = raw
	} else {
		var err error
		where, whereArgs, err = renderFilter(spec.Filter)
		if err != nil {
			return domain.ExportResult{}, err
		}
	}

	var file *os.File
	var target string
	if options.Overwrite {
		// The caller already confirmed the replace (the save dialog);
		// writing in place is the user's explicit instruction.
		created, createErr := os.Create(path)
		if createErr != nil {
			return domain.ExportResult{}, domain.NewError(domain.ErrCodeDriverQuery,
				nil, createErr.Error())
		}
		file, target = created, path
	} else {
		file, target, err = createExportFile(path)
		if err != nil {
			return domain.ExportResult{}, err
		}
	}
	sink, sinkErr := newExportSink(format, file, rules, ctx, spec.Schema, spec.Table, conn)
	if sinkErr != nil {
		_ = file.Close()
		_ = os.Remove(target)
		return domain.ExportResult{}, sinkErr
	}
	written, exportErr := exportRows(ctx, conn.db, conn.dsn, spec, sink, progress, where, whereArgs)
	if exportErr == nil {
		exportErr = sink.finish()
	}
	sink.discard()
	if closeErr := file.Close(); exportErr == nil {
		exportErr = closeErr
	}
	if exportErr != nil {
		_ = os.Remove(target)
		return domain.ExportResult{}, exportErr
	}
	return domain.ExportResult{RowsWritten: written, Path: target}, nil
}

// exportSink is the per-format file writer behind the shared export
// loop: the loop pages the matching rows, the
// sink encodes the file body. begin receives the result shape before
// the first row; finish completes the body and flushes it to disk;
// discard releases pending resources on every settle — after finish
// or instead of it.
type exportSink interface {
	begin(columns, columnTypes []string) error
	row(rawValues []sql.RawBytes) error
	finish() error
	discard()
}

// newExportSink builds the format's writer over an opened file.
func newExportSink(format string, file *os.File, rules exportRules, ctx context.Context, schema, table string, export *Conn) (exportSink, error) {
	switch format {
	case "csv":
		return &csvSink{writer: bufio.NewWriterSize(file, 64*1024), rules: rules}, nil
	case "json":
		return &jsonSink{writer: bufio.NewWriterSize(file, 64*1024), rules: rules, firstRecord: true}, nil
	case "xlsx":
		return newXlsxSink(file, rules, table)
	case "sql":
		return newSqlSink(file, rules, schema, table, export.ddlSource(ctx, schema, table)), nil
	}
	return nil, domain.NewError(domain.ErrCodeRpcBadParams,
		map[string]any{"reason": "format must be csv, json, xlsx or sql"}, "")
}

// csvSink writes the RFC 4180 body: an optional BOM and header line,
// then one line per row with the shared quoting and formula-guard
// rules.
type csvSink struct {
	writer      *bufio.Writer
	rules       exportRules
	columns     []string
	columnTypes []string
}

func (sink *csvSink) begin(columns, columnTypes []string) error {
	sink.columns, sink.columnTypes = columns, columnTypes
	if sink.rules.bom {
		// The BOM makes Windows Excel decode UTF-8 directly.
		if err := sink.writeString("\ufeff"); err != nil {
			return err
		}
	}
	if sink.rules.header {
		return sink.writeLine(csvLineValues(columns, columnTypes, nil, sink.rules))
	}
	return nil
}

func (sink *csvSink) row(rawValues []sql.RawBytes) error {
	return sink.writeLine(csvLineValues(sink.columns, sink.columnTypes, rawValues, sink.rules))
}

// writeString sends one text unit to the buffer; a GBK target encodes
// it first, and text outside the charset fails the export — the
// encoder refuses unmappable runes, so no replacement byte can
// corrupt the file silently.
func (sink *csvSink) writeString(text string) error {
	if sink.rules.encoding == "gbk" {
		encoded, err := simplifiedchinese.GBK.NewEncoder().String(text)
		if err != nil {
			return domain.NewError(domain.ErrCodeDriverQuery,
				map[string]any{"reason": fmt.Sprintf("the text cannot be encoded as GBK: %v", err)}, "")
		}
		text = encoded
	}
	_, err := sink.writer.WriteString(text)
	return err
}

// writeLine renders one CSV line: the cells joined by the delimiter,
// CRLF-terminated (RFC 4180).
func (sink *csvSink) writeLine(cells []string) error {
	return sink.writeString(strings.Join(cells, sink.rules.delimiter) + "\r\n")
}

func (sink *csvSink) finish() error {
	return sink.writer.Flush()
}

func (sink *csvSink) discard() {}

// jsonSink writes the json body in one of two shapes: the compact
// default is NDJSON — one complete record per line, no wrapper, no
// separators — and the indented shape is the record array with the
// comma bookkeeping.
type jsonSink struct {
	writer      *bufio.Writer
	rules       exportRules
	columns     []string
	columnTypes []string
	firstRecord bool
}

func (sink *jsonSink) begin(columns, columnTypes []string) error {
	sink.columns, sink.columnTypes = columns, columnTypes
	if !sink.rules.indent {
		return nil // NDJSON: the records themselves are the lines
	}
	_, err := sink.writer.WriteString("[")
	return err
}

func (sink *jsonSink) row(rawValues []sql.RawBytes) error {
	record := jsonRecord(sink.columns, sink.columnTypes, rawValues, sink.rules)
	if !sink.rules.indent {
		// NDJSON: adjacent complete objects are the stream format; no
		// separator joins them.
		_, err := sink.writer.WriteString(record + "\n")
		return err
	}
	separator := ""
	if !sink.firstRecord {
		separator = ","
	}
	line := fmt.Sprintf("%s\n  %s", separator, record)
	if _, err := sink.writer.WriteString(line); err != nil {
		return err
	}
	sink.firstRecord = false
	return nil
}

func (sink *jsonSink) finish() error {
	if !sink.rules.indent {
		return sink.writer.Flush()
	}
	suffix := "]\n"
	if !sink.firstRecord {
		suffix = "\n]\n"
	}
	if _, err := sink.writer.WriteString(suffix); err != nil {
		return err
	}
	return sink.writer.Flush()
}

func (sink *jsonSink) discard() {}

// exportRows picks the paging path and hands the rows
// to the format sink.
func exportRows(ctx context.Context, db *sql.DB, cfg *mysql.Config, spec domain.QuerySpec, sink exportSink, progress func(int64), where string, whereArgs []any) (int64, error) {
	keyTerms, stream, err := resolveKeysetKey(ctx, db, spec)
	if err != nil {
		return 0, err
	}
	if stream {
		return exportStream(ctx, db, cfg, spec, sink, progress, where, whereArgs)
	}
	// The keyset path pages on the order and its primary-key
	// tiebreaker, so the file rows carry the same deterministic order.
	spec.Order = keyTerms
	return exportKeyset(ctx, db, cfg, spec, sink, progress, where, whereArgs)
}

// exportQueryError wraps one export read failure. A killed query maps
// to context.Canceled first (mapKilled); cancellation escapes as
// itself — the query service maps it to query.cancelled — and every
// other failure wraps as driver.query.
func exportQueryError(err error) error {
	err = mapKilled(err)
	if errors.Is(err, context.Canceled) {
		return err
	}
	return domain.NewError(domain.ErrCodeDriverQuery, nil, err.Error())
}

// resolveKeysetKey decides the paging path and resolves the keyset
// key: the order terms gain a primary-key tiebreaker in
// the first term's direction, making the cursor tuple unique —
// without it, tied key values straddling a page boundary would be
// skipped silently. The stream path runs when there is no order to
// key on, no primary key for the tiebreaker, or any key column is
// nullable.
//
//nolint:cyclop // read, tiebreaker resolution, nullability gate
func resolveKeysetKey(ctx context.Context, db *sql.DB, spec domain.QuerySpec) ([]domain.OrderTerm, bool, error) {
	if len(spec.Order) == 0 {
		return nil, true, nil
	}
	rows, err := db.QueryContext(ctx, `SELECT column_name, is_nullable, column_key
		FROM information_schema.columns
		WHERE table_schema = ? AND table_name = ?
		ORDER BY ordinal_position`, spec.Schema, spec.Table)
	if err != nil {
		return nil, false, exportQueryError(err)
	}
	defer rows.Close()
	type columnMeta struct{ nullable, key string }
	meta := map[string]columnMeta{}
	var primaryKey []string
	for rows.Next() {
		var name, nullable, columnKey string
		if err := rows.Scan(&name, &nullable, &columnKey); err != nil {
			return nil, false, domain.NewError(domain.ErrCodeDriverQuery, nil, err.Error())
		}
		meta[name] = columnMeta{nullable: nullable, key: columnKey}
		if columnKey == "PRI" {
			primaryKey = append(primaryKey, name)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, false, exportQueryError(err)
	}
	if len(primaryKey) == 0 {
		return nil, true, nil
	}

	key := append([]domain.OrderTerm{}, spec.Order...)
	names := orderColumnNames(spec.Order)
	direction := spec.Order[0].Dir
	for _, name := range primaryKey {
		if !slices.Contains(names, name) {
			key = append(key, domain.OrderTerm{Column: name, Dir: direction})
			names = append(names, name)
		}
	}
	for _, name := range names {
		column, known := meta[name]
		if !known || column.nullable == "YES" {
			return nil, true, nil
		}
	}
	return key, false, nil
}

// exportKeyset pages through the matching set with keyset cursors of
// exportPageLimit rows over the order and its tiebreaker. A cursor
// value that
// comes back NULL anyway is a broken contract and fails loudly — there
// is no offset fallback to quietly absorb it.
//
//nolint:cyclop,funlen // page loop with lease and cursor plumbing
func exportKeyset(ctx context.Context, db *sql.DB, cfg *mysql.Config, spec domain.QuerySpec, sink exportSink, progress func(int64), where string, whereArgs []any) (int64, error) {
	offset := 0
	written := int64(0)
	began := false
	var columns []string
	var keyIndexes []int
	var cursor *domain.Cursor

	// Each page runs on its own watched lease; the deferred close only
	// covers early returns — the steady path closes at the page end.
	var pageLease *watchedLease
	defer func() {
		if pageLease != nil {
			pageLease.close()
		}
	}()

	for {
		pageSpec := spec
		pageSpec.Cursor = cursor
		pageSpec.IncludeTotal = false
		pageSpec.Page = domain.Page{Offset: offset, Limit: exportPageLimit}
		query, args, err := buildSelect(pageSpec, where, whereArgs, exportPageLimit, offset)
		if err != nil {
			return 0, err
		}
		lease, err := leaseWatched(ctx, db, cfg)
		if err != nil {
			if errors.Is(err, context.Canceled) {
				return 0, err // see the query funnel: cancellation stays itself
			}
			return 0, domain.NewError(domain.ErrCodeDriverQuery,
				nil, err.Error())
		}
		pageLease = lease
		rows, err := lease.Conn().QueryContext(ctx, query, args...)
		if err != nil {
			return 0, exportQueryError(err)
		}

		if !began {
			names, types, err := resultShape(rows)
			if err != nil {
				rows.Close()
				return 0, err
			}
			if err := sink.begin(names, types); err != nil {
				rows.Close()
				return 0, err
			}
			keyIndexes = orderKeyIndexes(spec.Order, names)
			if keyIndexes == nil {
				rows.Close()
				return 0, domain.NewError(domain.ErrCodeDriverQuery,
					map[string]any{"reason": "order columns missing from the export result"}, "")
			}
			columns = names
			began = true
		}
		scanArgs, rawValues := rawScanArgs(columns)
		keysetOK := true
		var cursorValues []any
		count := 0
		for rows.Next() {
			if err := rows.Scan(scanArgs...); err != nil {
				rows.Close()
				return 0, fmt.Errorf("mysql: export scan row: %w", err)
			}
			if keysetOK {
				values, ok := keysetValues(keyIndexes, rawValues)
				if ok {
					cursorValues = values
				} else {
					keysetOK = false
				}
			}
			if err := sink.row(rawValues); err != nil {
				rows.Close()
				return 0, err
			}
			count++
			written++
			if progress != nil {
				progress(1)
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			err = mapKilled(err)
			if errors.Is(err, context.Canceled) {
				return 0, err // see the query funnel: cancellation stays itself
			}
			return 0, fmt.Errorf("mysql: export iterate rows: %w", err)
		}
		rows.Close()

		pageLease.close()
		pageLease = nil

		if count < exportPageLimit {
			break
		}
		if !keysetOK || cursorValues == nil {
			return 0, domain.NewError(domain.ErrCodeDriverQuery,
				map[string]any{"reason": "keyset paging is unavailable for the order columns"}, "")
		}
		cursor = &domain.Cursor{Columns: orderColumnNames(spec.Order), Values: cursorValues}
	}
	return written, nil
}

// exportStream writes the matching rows from one unbounded statement —
// a single snapshot, no paging. This is the path for orders where
// keyset paging is unavailable, and for no order at all.
//
//nolint:cyclop // read loop with lease plumbing
func exportStream(ctx context.Context, db *sql.DB, cfg *mysql.Config, spec domain.QuerySpec, sink exportSink, progress func(int64), where string, whereArgs []any) (int64, error) {
	query, args, err := buildSelect(spec, where, whereArgs, 0, 0)
	if err != nil {
		return 0, err
	}
	lease, err := leaseWatched(ctx, db, cfg)
	if err != nil {
		if errors.Is(err, context.Canceled) {
			return 0, err // see the query funnel: cancellation stays itself
		}
		return 0, domain.NewError(domain.ErrCodeDriverQuery,
			nil, err.Error())
	}
	defer lease.close()
	rows, err := lease.Conn().QueryContext(ctx, query, args...)
	if err != nil {
		return 0, exportQueryError(err)
	}
	defer rows.Close()

	names, types, err := resultShape(rows)
	if err != nil {
		return 0, err
	}
	if err := sink.begin(names, types); err != nil {
		return 0, err
	}
	scanArgs, rawValues := rawScanArgs(names)
	written := int64(0)
	for rows.Next() {
		if err := rows.Scan(scanArgs...); err != nil {
			return 0, fmt.Errorf("mysql: export scan row: %w", err)
		}
		if err := sink.row(rawValues); err != nil {
			return 0, err
		}
		written++
		if progress != nil {
			progress(1)
		}
	}
	if err := rows.Err(); err != nil {
		err = mapKilled(err)
		if errors.Is(err, context.Canceled) {
			return 0, err // see the query funnel: cancellation stays itself
		}
		return 0, fmt.Errorf("mysql: export iterate rows: %w", err)
	}
	return written, nil
}

// resultShape reads the column names and database type names of a
// result set.
func resultShape(rows *sql.Rows) ([]string, []string, error) {
	columnTypes, err := rows.ColumnTypes()
	if err != nil {
		return nil, nil, fmt.Errorf("mysql: column types: %w", err)
	}
	names, err := rows.Columns()
	if err != nil {
		return nil, nil, fmt.Errorf("mysql: column names: %w", err)
	}
	types := make([]string, len(columnTypes))
	for index, columnType := range columnTypes {
		types[index] = columnType.DatabaseTypeName()
	}
	return names, types, nil
}

// rawScanArgs prepares a RawBytes scan slice for the column count.
func rawScanArgs(columns []string) ([]any, []sql.RawBytes) {
	rawValues := make([]sql.RawBytes, len(columns))
	scanArgs := make([]any, len(columns))
	for index := range columns {
		scanArgs[index] = &rawValues[index]
	}
	return scanArgs, rawValues
}

// orderKeyIndexes maps each order term to its result column index; nil
// when an order column is absent from the result (keyset paging
// impossible).
func orderKeyIndexes(order []domain.OrderTerm, columns []string) []int {
	if len(order) == 0 {
		return nil
	}
	indexes := make([]int, len(order))
	for termIndex, term := range order {
		found := -1
		for columnIndex, name := range columns {
			if name == term.Column {
				found = columnIndex
				break
			}
		}
		if found == -1 {
			return nil
		}
		indexes[termIndex] = found
	}
	return indexes
}

func orderColumnNames(order []domain.OrderTerm) []string {
	names := make([]string, len(order))
	for index, term := range order {
		names[index] = term.Column
	}
	return names
}

// keysetValues copies a row's order-column cells as cursor values; ok
// is false when any of them is NULL (the row constructor comparison
// would silently drop rows).
func keysetValues(keyIndexes []int, rawValues []sql.RawBytes) ([]any, bool) {
	values := make([]any, len(keyIndexes))
	for index, keyIndex := range keyIndexes {
		if rawValues[keyIndex] == nil {
			return nil, false
		}
		values[index] = string(rawValues[keyIndex])
	}
	return values, true
}

// binaryKind reports the database types whose payload is binary, not
// text: the query wire carries a length marker for them,
// the export files a length placeholder — never the
// bytes themselves.
func binaryKind(databaseType string) bool {
	switch databaseType {
	case "BINARY", "VARBINARY", "BLOB", "TINYBLOB", "MEDIUMBLOB", "LONGBLOB", "BIT":
		return true
	}
	return false
}

// binaryPlaceholder renders the export file's binary cell (spec-api
// §8): the payload stays in the database and the cell reports its
// length.
func binaryPlaceholder(raw sql.RawBytes) string {
	return fmt.Sprintf("(binary %d B)", len(raw))
}

// csvLineValues renders one line's cells: NULL cells (rawValues nil
// entries) become the configured NULL literal, header cells (rawValues
// nil slice) pass through as text.
func csvLineValues(columns, columnTypes []string, rawValues []sql.RawBytes, rules exportRules) []string {
	cells := make([]string, len(columns))
	for index := range columns {
		if rawValues != nil {
			cells[index] = csvCell(rawValues[index], columnTypes[index], rules)
		} else {
			cells[index] = csvEscape(columns[index], rules)
		}
	}
	return cells
}

// csvCell applies the CSV cell rule to one database cell: SQL NULL is
// the configured NULL literal, binary columns the shared length
// placeholder — their bytes are not text and would
// corrupt the file — everything else the raw display text.
func csvCell(raw sql.RawBytes, databaseType string, rules exportRules) string {
	if raw == nil {
		return rules.nullLiteral
	}
	if binaryKind(databaseType) {
		return binaryPlaceholder(raw)
	}
	return csvEscape(string(raw), rules)
}

func csvEscape(text string, rules exportRules) string {
	if rules.formulaGuard && text != "" && strings.ContainsRune("=+-@", rune(text[0])) && !numericLiteral.MatchString(text) {
		text = "'" + text
	}
	return csvQuoted(text, rules)
}

// csvQuoted applies the shared quoting rule: text containing the
// delimiter, a quote, or a line break is quoted with doubled quotes
// (RFC 4180).
func csvQuoted(text string, rules exportRules) string {
	if strings.ContainsAny(text, rules.delimiter+"\"\r\n") {
		text = `"` + strings.ReplaceAll(text, `"`, `""`) + `"`
	}
	return text
}

// numericLiteral matches a signed number: a numeric literal can never
// open a formula, and the guard's quote would turn the cell into text.
// Shared with the frontend encoders — the export encoding contract.
var numericLiteral = regexp.MustCompile(`^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$`)

// exportCell applies the export file's cell rule: binary
// columns the shared length placeholder instead of the wire's preview
// marker, everything else the wire cell-encoding rules.
func exportCell(raw sql.RawBytes, databaseType string) any {
	if binaryKind(databaseType) {
		return binaryPlaceholder(raw)
	}
	return encodeCell(raw, databaseType)
}

// asciiEscape rewrites a marshalled JSON fragment to all-ASCII: every
// rune past ASCII becomes its \uXXXX escape, a surrogate pair past
// the BMP. The rewrite is flat because a fragment's only non-ASCII
// content is string text — the JSON structure itself is ASCII.
func asciiEscape(fragment string) string {
	if !strings.ContainsFunc(fragment, func(r rune) bool { return r > unicode.MaxASCII }) {
		return fragment
	}
	var builder strings.Builder
	builder.Grow(len(fragment))
	for _, r := range fragment {
		switch {
		case r <= unicode.MaxASCII:
			builder.WriteRune(r)
		case r <= 0xFFFF:
			fmt.Fprintf(&builder, `\u%04x`, r)
		default:
			r -= 0x10000
			fmt.Fprintf(&builder, `\u%04x\u%04x`, 0xD800+(r>>10), 0xDC00+(r&0x3FF))
		}
	}
	return builder.String()
}

// jsonRecord assembles one record with the column order preserved and
// values typed by the export cell rule; manual assembly
// because map marshalling sorts keys alphabetically. Compact records
// sit on one line; indented records spread one field per line.
func jsonRecord(columns, columnTypes []string, rawValues []sql.RawBytes, rules exportRules) string {
	var builder strings.Builder
	indent := rules.indent
	if indent {
		builder.WriteString("{\n")
	} else {
		builder.WriteByte('{')
	}
	for index, column := range columns {
		if index > 0 {
			if indent {
				builder.WriteString(",\n")
			} else {
				builder.WriteByte(',')
			}
		}
		name, _ := json.Marshal(column)
		if indent {
			builder.WriteString("    ")
		}
		builder.Write(name)
		if indent {
			builder.WriteString(": ")
		} else {
			builder.WriteByte(':')
		}
		value, _ := json.Marshal(exportCell(rawValues[index], columnTypes[index]))
		builder.Write(value)
	}
	if indent {
		builder.WriteString("\n  }")
	} else {
		builder.WriteByte('}')
	}
	record := builder.String()
	if rules.escapeNonAscii {
		return asciiEscape(record)
	}
	return record
}
