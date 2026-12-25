package mysql

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"testing"
	"time"

	_ "github.com/go-sql-driver/mysql"

	"github.com/ykan821/relvia/internal/domain"
)

// TestQueryIntegration verifies structured queries and the spec-api cell
// encoding rules against a real MySQL. Set RV_TEST_MYSQL_DSN to run.
func TestQueryIntegration(t *testing.T) {
	dsn := os.Getenv("RV_TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("RV_TEST_MYSQL_DSN not set; skipping real-MySQL integration")
	}
	ctx := context.Background()

	control, err := sql.Open("mysql", dsn)
	if err != nil {
		t.Fatalf("open control: %v", err)
	}
	t.Cleanup(func() { _ = control.Close() })
	if err := control.PingContext(ctx); err != nil {
		t.Fatalf("ping: %v", err)
	}

	schema := fmt.Sprintf("relvia_qit_%d", time.Now().UnixNano())
	exec := func(query string) {
		t.Helper()
		if _, err := control.ExecContext(ctx, query); err != nil {
			t.Fatalf("exec %q: %v", query, err)
		}
	}
	exec("CREATE DATABASE `" + schema + "`")
	t.Cleanup(func() { exec("DROP DATABASE `" + schema + "`") })
	exec("CREATE TABLE `" + schema + "`.t (" +
		"id BIGINT PRIMARY KEY, qty INT, amount DECIMAL(10,2), ratio DOUBLE," +
		"name VARCHAR(50), created_at DATETIME, note VARCHAR(50) NULL)")
	exec(fmt.Sprintf("INSERT INTO `%s`.t VALUES "+
		"(9223372036854775807, 5, 19.99, 0.5, 'alpha', '2026-09-28 10:00:00', NULL),"+
		"(2, 3, 0.10, 1.25, 'beta', '2026-09-27 09:30:00', 'x'),"+
		"(3, 7, 42.00, 2.5, 'gamma', '2026-09-26 08:00:00', 'y')", schema))

	conn, err := openPool(dsn)
	if err != nil {
		t.Fatalf("open pool: %v", err)
	}
	defer conn.Close()

	spec := domain.QuerySpec{
		Schema: schema,
		Table:  "t",
		Filter: &domain.Logical{Op: domain.OpOr, Parts: []domain.FilterNode{
			&domain.Compare{Column: "name", Op: domain.OpLike, Value: "a%"},
			&domain.Compare{Column: "qty", Op: domain.OpGt, Value: 6},
		}},
		Order:        []domain.OrderTerm{{Column: "id", Dir: domain.SortDesc}},
		Page:         domain.Page{Limit: 10},
		IncludeTotal: true,
	}
	result, err := conn.Query(ctx, spec)
	if err != nil {
		t.Fatalf("query: %v", err)
	}

	// alpha (like) + gamma (qty>6), newest-first by id desc: 9223372036854775807 then 3.
	if len(result.Rows) != 2 {
		t.Fatalf("want 2 rows, got %d", len(result.Rows))
	}
	if result.Total == nil || *result.Total != 2 {
		t.Fatalf("total: %+v", result.Total)
	}

	first := result.Rows[0]
	typeByName := map[string]int{}
	for index, column := range result.Columns {
		typeByName[column.Name] = index
	}

	// Cell encoding rules.
	if cell := first[typeByName["id"]]; cell != "9223372036854775807" {
		t.Fatalf("bigint must be string, got %T %v", cell, cell)
	}
	if cell := first[typeByName["amount"]]; cell != "19.99" {
		t.Fatalf("decimal must be string, got %T %v", cell, cell)
	}
	if cell := first[typeByName["qty"]]; cell != int64(5) {
		t.Fatalf("int must be number, got %T %v", cell, cell)
	}
	if cell := first[typeByName["ratio"]]; cell != 0.5 {
		t.Fatalf("double must be number, got %T %v", cell, cell)
	}
	if cell := first[typeByName["created_at"]]; cell != "2026-09-28 10:00:00" {
		t.Fatalf("datetime format, got %T %v", cell, cell)
	}
	if cell := first[typeByName["note"]]; cell != nil {
		t.Fatalf("null must be nil, got %T %v", cell, cell)
	}

	// Page limit clamp: a wild request is bounded to MaxPageLimit.
	bounded, err := conn.Query(ctx, domain.QuerySpec{Schema: schema, Table: "t", Page: domain.Page{Limit: 5000}})
	if err != nil {
		t.Fatal(err)
	}
	if bounded.Page.Limit != domain.MaxPageLimit {
		t.Fatalf("limit not clamped: %d", bounded.Page.Limit)
	}

	// Pagination window.
	page2, err := conn.Query(ctx, domain.QuerySpec{
		Schema: schema, Table: "t", Order: []domain.OrderTerm{{Column: "id", Dir: domain.SortAsc}},
		Page: domain.Page{Limit: 2, Offset: 2},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(page2.Rows) != 1 || page2.Rows[0][0] != "9223372036854775807" {
		t.Fatalf("offset page wrong: %+v", page2.Rows)
	}

	// Keyset continuation: the cursor holds the last key of the first
	// page (id asc, limit 2 → rows 2 and 3; BIGINT travels as string)
	// and must fetch exactly what the matching offset window returned.
	keysetPage, err := conn.Query(ctx, domain.QuerySpec{
		Schema: schema, Table: "t", Order: []domain.OrderTerm{{Column: "id", Dir: domain.SortAsc}},
		Cursor: &domain.Cursor{Columns: []string{"id"}, Values: []any{"3"}},
		Page:   domain.Page{Limit: 2},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(keysetPage.Rows) != 1 || keysetPage.Rows[0][0] != "9223372036854775807" {
		t.Fatalf("keyset page wrong: %+v", keysetPage.Rows)
	}
}

// TestReadOnlyIntegration pins the connection-level invariant: the DSN
// marks every pooled session transaction-read-only, so the server
// itself rejects writes — SELECTs succeed, DML fails.
func TestReadOnlyIntegration(t *testing.T) {
	dsn := os.Getenv("RV_TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("RV_TEST_MYSQL_DSN not set; skipping real-MySQL integration")
	}
	ctx := context.Background()
	control, err := sql.Open("mysql", dsn)
	if err != nil {
		t.Fatalf("open control: %v", err)
	}
	t.Cleanup(func() { _ = control.Close() })
	schema := fmt.Sprintf("relvia_ro_%d", time.Now().UnixNano())
	if _, err := control.ExecContext(ctx, "CREATE DATABASE `"+schema+"`"); err != nil {
		t.Fatalf("create schema: %v", err)
	}
	t.Cleanup(func() { _, _ = control.ExecContext(ctx, "DROP DATABASE `"+schema+"`") })
	if _, err := control.ExecContext(ctx, "CREATE TABLE `"+schema+"`.t (id INT PRIMARY KEY)"); err != nil {
		t.Fatalf("create table: %v", err)
	}

	conn, err := openPool(dsn + "?transaction_read_only=1")
	if err != nil {
		t.Fatalf("open pool: %v", err)
	}
	defer conn.Close()

	if _, err := conn.Query(ctx, domain.QuerySpec{
		Schema: schema, Table: "t", Page: domain.Page{Limit: 10},
	}); err != nil {
		t.Fatalf("read on a read-only session must work: %v", err)
	}
	if _, err := conn.db.ExecContext(ctx, "UPDATE `"+schema+"`.t SET id = 1"); err == nil {
		t.Fatal("write on a read-only session must fail at the server")
	}
}

// TestExecSqlSchemaSessionIntegration pins the session isolation of the
// SQL editor channel: a schema-scoped statement must not leave its
// default database on a pooled connection a later no-schema statement
// could borrow — unqualified names would resolve against the previous
// schema.
func TestExecSqlSchemaSessionIntegration(t *testing.T) {
	dsn := os.Getenv("RV_TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("RV_TEST_MYSQL_DSN not set; skipping real-MySQL integration")
	}
	ctx := context.Background()

	control, err := sql.Open("mysql", dsn)
	if err != nil {
		t.Fatalf("open control: %v", err)
	}
	t.Cleanup(func() { _ = control.Close() })
	schema := fmt.Sprintf("relvia_ses_%d", time.Now().UnixNano())
	if _, err := control.ExecContext(ctx, "CREATE DATABASE `"+schema+"`"); err != nil {
		t.Fatalf("create schema: %v", err)
	}
	t.Cleanup(func() { _, _ = control.ExecContext(ctx, "DROP DATABASE `"+schema+"`") })
	if _, err := control.ExecContext(ctx, "CREATE TABLE `"+schema+"`.t (id INT PRIMARY KEY)"); err != nil {
		t.Fatalf("create table: %v", err)
	}
	if _, err := control.ExecContext(ctx, "INSERT INTO `"+schema+"`.t VALUES (1)"); err != nil {
		t.Fatalf("seed table: %v", err)
	}

	conn, err := openPool(dsn)
	if err != nil {
		t.Fatalf("open pool: %v", err)
	}
	defer conn.Close()

	if _, err := conn.ExecSql(ctx, "SELECT COUNT(*) FROM t", schema, 0); err != nil {
		t.Fatalf("schema-scoped exec: %v", err)
	}
	if _, err := conn.ExecSql(ctx, "SELECT COUNT(*) FROM `"+schema+"`.t", "", 0); err != nil {
		t.Fatalf("qualified no-schema exec: %v", err)
	}
	if _, err := conn.ExecSql(ctx, "SELECT COUNT(*) FROM t", "", 0); err == nil {
		t.Fatal("a no-schema statement must not resolve tables from a previous schema-scoped run")
	}
}

func TestQueryHasMoreAndApplyReadBackIntegration(t *testing.T) {
	dsn := os.Getenv("RV_TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("RV_TEST_MYSQL_DSN not set; skipping real-MySQL integration")
	}
	ctx := context.Background()

	control, err := sql.Open("mysql", dsn)
	if err != nil {
		t.Fatalf("open control: %v", err)
	}
	t.Cleanup(func() { _ = control.Close() })
	schema := fmt.Sprintf("relvia_rb_%d", time.Now().UnixNano())
	if _, err := control.ExecContext(ctx, "CREATE DATABASE `"+schema+"`"); err != nil {
		t.Fatalf("create schema: %v", err)
	}
	t.Cleanup(func() { _, _ = control.ExecContext(ctx, "DROP DATABASE `"+schema+"`") })
	if _, err := control.ExecContext(ctx,
		"CREATE TABLE `"+schema+"`.items (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(32) NOT NULL DEFAULT 'def')",
	); err != nil {
		t.Fatalf("create table: %v", err)
	}
	if _, err := control.ExecContext(ctx, "INSERT INTO `"+schema+"`.items (name) VALUES ('a'), ('b')"); err != nil {
		t.Fatalf("seed rows: %v", err)
	}

	conn, err := openPool(dsn)
	if err != nil {
		t.Fatalf("open pool: %v", err)
	}
	defer conn.Close()

	// Exact-multiple page (2 rows with limit 2): HasMore must be false.
	exact, err := conn.Query(ctx, domain.QuerySpec{
		Schema: schema, Table: "items",
		Order: []domain.OrderTerm{{Column: "id", Dir: "asc"}},
		Page:  domain.Page{Limit: 2},
	})
	if err != nil {
		t.Fatalf("query exact page: %v", err)
	}
	if exact.HasMore == nil || *exact.HasMore {
		t.Fatalf("exact-multiple page must report HasMore=false, got %v", exact.HasMore)
	}

	// Free-SQL must leave HasMore nil even when Truncated is true.
	free, err := conn.ExecSql(ctx, "SELECT * FROM `"+schema+"`.items", "", 1)
	if err != nil {
		t.Fatalf("free sql: %v", err)
	}
	if !free.Truncated || free.HasMore != nil {
		t.Fatalf("free sql must set Truncated=true and HasMore=nil, got truncated=%v hasMore=%v", free.Truncated, free.HasMore)
	}

	// ApplyChanges: update row 1, update non-existent row 999 (concurrently deleted), insert row with default name.
	applied, err := conn.ApplyChanges(ctx, domain.ChangeSet{
		Schema:     schema,
		Table:      "items",
		KeyColumns: []string{"id"},
		Updates: []domain.RowUpdate{
			{KeyValues: []any{1}, Sets: []domain.CellChange{{Column: "name", Value: "a1"}}},
			{KeyValues: []any{999}, Sets: []domain.CellChange{{Column: "name", Value: "ghost"}}},
		},
		Inserts: []domain.RowInsert{
			{Values: nil},
		},
	})
	if err != nil {
		t.Fatalf("apply changes: %v", err)
	}
	if len(applied.UpdatedData) != 2 || applied.UpdatedData[0] == nil || applied.UpdatedData[0][1] != "a1" || applied.UpdatedData[1] != nil {
		t.Fatalf("unexpected UpdatedData: %#v", applied.UpdatedData)
	}
	if len(applied.InsertedData) != 1 || applied.InsertedData[0] == nil || applied.InsertedData[0][1] != "def" {
		t.Fatalf("unexpected InsertedData: %#v", applied.InsertedData)
	}

	// Now 3 rows exist with limit 2: HasMore must be true.
	more, err := conn.Query(ctx, domain.QuerySpec{
		Schema: schema, Table: "items",
		Order: []domain.OrderTerm{{Column: "id", Dir: "asc"}},
		Page:  domain.Page{Limit: 2},
	})
	if err != nil {
		t.Fatalf("query with more: %v", err)
	}
	if more.HasMore == nil || !*more.HasMore {
		t.Fatalf("page with trailing row must report HasMore=true, got %v", more.HasMore)
	}
}
