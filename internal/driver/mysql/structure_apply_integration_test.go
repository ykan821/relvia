package mysql

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	_ "github.com/go-sql-driver/mysql"

	"github.com/ykan821/relvia/internal/domain"
)

// TestStructureIndexApplyIntegration verifies the index grid
// against a real MySQL 8.x server: the untouched echo of every index
// family (FULLTEXT/SPATIAL/HASH/prefix/expression/invisible/commented)
// plans zero statements, and explicit edits survive apply with their
// definitions whole. Judgment pinned to MySQL 8.x: functional key
// parts need 8.0.13+; the 5.7/MariaDB false negatives fall under the
// ROADMAP's registered acceptance debt.
func TestStructureIndexApplyIntegration(t *testing.T) {
	dsn := os.Getenv("RV_TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("RV_TEST_MYSQL_DSN not set; skipping real-MySQL integration")
	}
	t.Parallel()
	ctx := context.Background()

	control, err := sql.Open("mysql", dsn)
	if err != nil {
		t.Fatalf("open control: %v", err)
	}
	t.Cleanup(func() { _ = control.Close() })

	schema := fmt.Sprintf("relvia_it_%s_%d", strings.ToLower(strings.TrimPrefix(t.Name(), "TestStructure")), time.Now().UnixNano())
	exec := func(query string) {
		t.Helper()
		if _, err := control.ExecContext(ctx, query); err != nil {
			t.Fatalf("exec %q: %v", query, err)
		}
	}
	exec("CREATE DATABASE `" + schema + "`")
	t.Cleanup(func() { exec("DROP DATABASE `" + schema + "`") })
	exec("CREATE TABLE `" + schema + "`.sink (" +
		"id INT PRIMARY KEY, " +
		"doc TEXT NOT NULL, " +
		"loc POINT NOT NULL SRID 0, " +
		"mem INT NOT NULL, " +
		"label VARCHAR(50) NOT NULL, " +
		"num INT NOT NULL, " +
		"FULLTEXT KEY ft_doc (doc), " +
		"SPATIAL KEY sp_loc (loc), " +
		"KEY k_mem (mem) USING HASH, " +
		"KEY k_label (label(10)) COMMENT 'first wording' INVISIBLE, " +
		"KEY k_expr ((num * 2))) ENGINE=InnoDB")
	exec("INSERT INTO `" + schema + "`.sink (id, doc, loc, mem, label, num) VALUES " +
		"(1, 'the word', ST_GeomFromText('POINT(1 1)'), 7, 'row', 3)")

	conn, err := openPool(dsn)
	if err != nil {
		t.Fatalf("open pool: %v", err)
	}
	defer conn.Close()

	showCreate := func() string {
		t.Helper()
		var create string
		if err := control.QueryRowContext(ctx,
			"SHOW CREATE TABLE `"+schema+"`.`sink`").Scan(new(sql.NullString), &create); err != nil {
			t.Fatalf("show create: %v", err)
		}
		return create
	}
	currentIndexes := func() []domain.IndexMeta {
		t.Helper()
		info, err := conn.TableInfo(ctx, schema, "sink")
		if err != nil {
			t.Fatal(err)
		}
		return info.Indexes
	}
	// columnEcho stages every current column in the untouched wire form —
	// the real client's draftPayload always carries the full columns
	// array, and the empty alternative means whole-grid drops.
	columnEcho := func() []domain.StructureColumn {
		t.Helper()
		columns, err := conn.Columns(ctx, schema, "sink")
		if err != nil {
			t.Fatal(err)
		}
		rows := make([]domain.StructureColumn, 0, len(columns))
		for _, column := range columns {
			rows = append(rows, domain.StructureColumn{
				Origin: column.Name, Name: column.Name, Type: column.Type,
				Nullable: column.Nullable, Default: column.Default, Comment: column.Comment,
				Primary: column.IsPrimary,
				Charset: column.Charset, Collation: column.Collation,
			})
		}
		return rows
	}
	indexByName := func(metas []domain.IndexMeta, name string) (domain.IndexMeta, bool) {
		for _, meta := range metas {
			if meta.Name == name {
				return meta, true
			}
		}
		return domain.IndexMeta{}, false
	}
	// indexDraft stages every current index in the wire's untouched echo
	// form: origin + name, empty kind, nil unique, nil parts, empty
	// invisible, nil comment — each spells "carry the current value".
	indexEcho := func() []domain.StructureIndex {
		t.Helper()
		metas := currentIndexes()
		rows := make([]domain.StructureIndex, 0, len(metas))
		for _, meta := range metas {
			if meta.Name == "PRIMARY" {
				continue // PRIMARY is the columns grid's key marks
			}
			rows = append(rows, domain.StructureIndex{Origin: meta.Name, Name: meta.Name})
		}
		return rows
	}

	t.Run("echo_plans_zero_statements_across_index_families", func(t *testing.T) {
		metas := currentIndexes()
		for _, family := range []string{"ft_doc", "sp_loc", "k_mem", "k_label", "k_expr"} {
			meta, ok := indexByName(metas, family)
			if !ok {
				t.Fatalf("current read lost the %s index: %+v", family, metas)
			}
			_ = meta
		}
		plan, err := planFromCurrent(ctx, conn, schema, "sink",
			domain.StructureDraft{Columns: columnEcho(), Indexes: indexEcho()})
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.Statements) != 0 {
			for _, statement := range plan.Statements {
				t.Logf("phantom index statement: %s", statement.Sql)
			}
			t.Fatalf("an untouched echo over every index family must plan zero statements, got %d",
				len(plan.Statements))
		}
	})

	t.Run("edits_apply_with_definitions_whole", func(t *testing.T) {
		rows := indexEcho()
		for index := range rows {
			switch rows[index].Origin {
			case "ft_doc":
				rows[index].Comment = ptrString("search wording") // the pointer form stages a comment edit
			case "k_label":
				rows[index].Invisible = "off" // the wire's three-state off word stages the attribute away
			case "k_expr":
				rows[index].Name = "k_expr_v2" // a rename plans as RENAME INDEX
			}
		}
		plan, err := planFromCurrent(ctx, conn, schema, "sink",
			domain.StructureDraft{Columns: columnEcho(), Indexes: rows})
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.Statements) == 0 {
			t.Fatal("three edited indexes must plan statements")
		}
		sqlText := plan.Statements[0].Sql
		for _, want := range []string{
			"COMMENT 'search wording'", "k_expr_v2",
		} {
			if !strings.Contains(sqlText, want) {
				t.Fatalf("the merged ALTER must carry %q:\n%s", want, sqlText)
			}
		}

		result, err := applyFromCurrent(ctx, conn, schema, "sink",
			domain.StructureDraft{Columns: columnEcho(), Indexes: rows}, plan.ConfirmHash)
		if err != nil {
			t.Fatal(err)
		}
		if result.Applied != len(plan.Statements) {
			for _, status := range result.Statuses {
				if status.Error != nil {
					t.Logf("statement %d %s: %v", status.Index, status.Status, status.Error.Params["reason"])
				}
			}
			t.Fatalf("applied=%d of %d: %+v", result.Applied, len(plan.Statements), result.Statuses)
		}
		create := showCreate()
		for _, want := range []string{
			"COMMENT 'search wording'", "`k_expr_v2`",
		} {
			if !strings.Contains(create, want) {
				t.Fatalf("create table lost %q:\n%s", want, create)
			}
		}
		// INVISIBLE staged off: the attribute must be gone from the line.
		for _, line := range strings.Split(create, "\n") {
			if strings.Contains(line, "`k_label`") && strings.Contains(line, "INVISIBLE") {
				t.Fatalf("k_label must read visible after the staged none:\n%s", create)
			}
		}
	})
}

// TestStructureForeignKeyApplyIntegration verifies the FK grid's apply
// channel against a real server: a clean add-then-edit run, and the
// three refusal codes the unit fixtures cannot prove against a real
// catalog (reference_table_missing, reference_column_missing, and the
// schema-scoped constraint_name_exists).
func TestStructureForeignKeyApplyIntegration(t *testing.T) {
	dsn := os.Getenv("RV_TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("RV_TEST_MYSQL_DSN not set; skipping real-MySQL integration")
	}
	t.Parallel()
	ctx := context.Background()

	control, err := sql.Open("mysql", dsn)
	if err != nil {
		t.Fatalf("open control: %v", err)
	}
	t.Cleanup(func() { _ = control.Close() })

	schema := fmt.Sprintf("relvia_it_%s_%d", strings.ToLower(strings.TrimPrefix(t.Name(), "TestStructure")), time.Now().UnixNano())
	exec := func(query string) {
		t.Helper()
		if _, err := control.ExecContext(ctx, query); err != nil {
			t.Fatalf("exec %q: %v", query, err)
		}
	}
	exec("CREATE DATABASE `" + schema + "`")
	t.Cleanup(func() { exec("DROP DATABASE `" + schema + "`") })
	exec("CREATE TABLE `" + schema + "`.customers (" +
		"id INT PRIMARY KEY, name VARCHAR(50) NOT NULL)")
	exec("CREATE TABLE `" + schema + "`.orders (" +
		"id INT PRIMARY KEY, customer_id INT NULL, flag INT NOT NULL)")

	conn, err := openPool(dsn)
	if err != nil {
		t.Fatalf("open pool: %v", err)
	}
	defer conn.Close()

	// columnEcho stages orders' current columns in the untouched wire
	// form — the real client always carries the full columns array
	// (the empty alternative means whole-grid drops).
	columnEcho := func() []domain.StructureColumn {
		columns, err := conn.Columns(ctx, schema, "orders")
		if err != nil {
			t.Fatal(err)
		}
		rows := make([]domain.StructureColumn, 0, len(columns))
		for _, column := range columns {
			rows = append(rows, domain.StructureColumn{
				Origin: column.Name, Name: column.Name, Type: column.Type,
				Nullable: column.Nullable, Default: column.Default, Comment: column.Comment,
				Primary: column.IsPrimary,
				Charset: column.Charset, Collation: column.Collation,
			})
		}
		return rows
	}

	t.Run("add_then_edit_applies_clean", func(t *testing.T) {
		rows := []domain.StructureForeignKey{{
			Name: "fk_customer", Columns: []string{"customer_id"},
			RefTable: "customers", RefColumns: []string{"id"},
			OnUpdate: "cascade", OnDelete: "set null",
		}}
		plan, err := planFromCurrent(ctx, conn, schema, "orders",
			domain.StructureDraft{Columns: columnEcho(), ForeignKeys: rows})
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.Statements) != 1 || plan.Statements[0].Tier != domain.StructureTierRebuild {
			t.Fatalf("an fk add must plan one rebuild statement: %+v", plan.Statements)
		}
		result, err := applyFromCurrent(ctx, conn, schema, "orders",
			domain.StructureDraft{Columns: columnEcho(), ForeignKeys: rows}, plan.ConfirmHash)
		if err != nil || result.Applied != 1 {
			t.Fatalf("apply: %v %+v", err, result)
		}

		// The constraint's current read round-trips the server's own words.
		info, err := conn.TableInfo(ctx, schema, "orders")
		if err != nil {
			t.Fatal(err)
		}
		if len(info.ForeignKeys) != 1 {
			t.Fatalf("current fk read: %+v", info.ForeignKeys)
		}
		current := info.ForeignKeys[0]
		if current.Name != "fk_customer" || current.OnUpdate != "CASCADE" || current.OnDelete != "SET NULL" {
			t.Fatalf("the constraint landed wrong: %+v", current)
		}

		// The untouched echo of the applied constraint must plan zero.
		echo := domain.StructureForeignKey{
			Origin: current.Name, Name: current.Name,
			Columns: current.Columns, RefTable: current.RefTable, RefColumns: current.RefColumns,
			OnUpdate: wireActionWord(current.OnUpdate), OnDelete: wireActionWord(current.OnDelete),
		}
		echoPlan, err := planFromCurrent(ctx, conn, schema, "orders",
			domain.StructureDraft{Columns: columnEcho(), ForeignKeys: []domain.StructureForeignKey{echo}})
		if err != nil {
			t.Fatal(err)
		}
		if len(echoPlan.Statements) != 0 {
			t.Fatalf("an untouched fk echo must plan zero statements: %+v", echoPlan.Statements)
		}

		// A staged action edit with a rename applies too (DROP old ADD
		// new, one legal ALTER). A same-name action edit is a known
		// server refusal (1826 — one ALTER cannot DROP and re-ADD a
		// constraint of the same name); the registry carries the
		// finding, and the channel fix follows its own ruling.
		edited := echo
		edited.OnUpdate = "restrict"
		edited.Name = "fk_customer_v2"
		editedPlan, err := planFromCurrent(ctx, conn, schema, "orders",
			domain.StructureDraft{Columns: columnEcho(), ForeignKeys: []domain.StructureForeignKey{edited}})
		if err != nil {
			t.Fatal(err)
		}
		editedResult, err := applyFromCurrent(ctx, conn, schema, "orders",
			domain.StructureDraft{Columns: columnEcho(), ForeignKeys: []domain.StructureForeignKey{edited}}, editedPlan.ConfirmHash)
		if err != nil || editedResult.Applied != len(editedPlan.Statements) {
			for _, status := range editedResult.Statuses {
				if status.Error != nil {
					t.Logf("edited statement %d failed: %v", status.Index, status.Error.Params["reason"])
				}
			}
			t.Fatalf("edited apply: %v %+v", err, editedResult)
		}
	})

	t.Run("refuses_reference_table_missing", func(t *testing.T) {
		rows := []domain.StructureForeignKey{{
			Name: "fk_missing_table", Columns: []string{"customer_id"},
			RefTable: "no_such_table", RefColumns: []string{"id"},
		}}
		_, err := planFromCurrent(ctx, conn, schema, "orders",
			domain.StructureDraft{Columns: columnEcho(), ForeignKeys: rows})
		if !isReason(err, domain.ErrCodeStructurePlanConflict, domain.StructureReasonReferenceTableMissing) {
			t.Fatalf("want reference_table_missing, got %v", err)
		}
	})

	t.Run("refuses_reference_column_missing", func(t *testing.T) {
		rows := []domain.StructureForeignKey{{
			Name: "fk_missing_column", Columns: []string{"customer_id"},
			RefTable: "customers", RefColumns: []string{"no_such_column"},
		}}
		_, err := planFromCurrent(ctx, conn, schema, "orders",
			domain.StructureDraft{Columns: columnEcho(), ForeignKeys: rows})
		if !isReason(err, domain.ErrCodeStructurePlanConflict, domain.StructureReasonReferenceColumnMissing) {
			t.Fatalf("want reference_column_missing, got %v", err)
		}
	})

	t.Run("refuses_schema_scoped_name_exists", func(t *testing.T) {
		// A constraint name held by any table of the schema refuses a
		// second table's ADD of the same name (self-contained: the
		// collision target is created here, not inherited from the
		// earlier subtest's renames).
		exec("ALTER TABLE `" + schema + "`.orders ADD CONSTRAINT fk_collide " +
			"FOREIGN KEY (customer_id) REFERENCES customers (id)")
		exec("CREATE TABLE `" + schema + "`.notes (" +
			"id INT PRIMARY KEY, customer_id INT NULL)")
		notesEcho := func() []domain.StructureColumn {
			columns, err := conn.Columns(ctx, schema, "notes")
			if err != nil {
				t.Fatal(err)
			}
			echos := make([]domain.StructureColumn, 0, len(columns))
			for _, column := range columns {
				echos = append(echos, domain.StructureColumn{
					Origin: column.Name, Name: column.Name, Type: column.Type,
					Nullable: column.Nullable, Default: column.Default, Comment: column.Comment,
					Primary: column.IsPrimary,
					Charset: column.Charset, Collation: column.Collation,
				})
			}
			return echos
		}
		rows := []domain.StructureForeignKey{{
			Name: "fk_collide", Columns: []string{"customer_id"},
			RefTable: "customers", RefColumns: []string{"id"},
		}}
		_, err := planFromCurrent(ctx, conn, schema, "notes",
			domain.StructureDraft{Columns: notesEcho(), ForeignKeys: rows})
		if !isReason(err, domain.ErrCodeStructurePlanConflict, domain.StructureReasonConstraintNameExists) {
			t.Fatalf("want constraint_name_exists, got %v", err)
		}
	})
}

// TestStructureCheckApplyIntegration verifies the checks grid's apply
// channel against a real server: the add round-trip (with the
// untouched echo's byte-stability), the same-name condition pair
// (legal for checks, unlike foreign keys' 1826), the isolated
// ALTER CHECK flip, and the schema-scoped name refusal the unit
// fixtures cannot prove against a real catalog.
func TestStructureCheckApplyIntegration(t *testing.T) {
	dsn := os.Getenv("RV_TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("RV_TEST_MYSQL_DSN not set; skipping real-MySQL integration")
	}
	t.Parallel()
	ctx := context.Background()

	control, err := sql.Open("mysql", dsn)
	if err != nil {
		t.Fatalf("open control: %v", err)
	}
	t.Cleanup(func() { _ = control.Close() })

	schema := fmt.Sprintf("relvia_it_%s_%d", strings.ToLower(strings.TrimPrefix(t.Name(), "TestStructure")), time.Now().UnixNano())
	exec := func(query string) {
		t.Helper()
		if _, err := control.ExecContext(ctx, query); err != nil {
			t.Fatalf("exec %q: %v", query, err)
		}
	}
	exec("CREATE DATABASE `" + schema + "`")
	t.Cleanup(func() { exec("DROP DATABASE `" + schema + "`") })
	exec("CREATE TABLE `" + schema + "`.orders (" +
		"id INT PRIMARY KEY, total INT NULL)")

	conn, err := openPool(dsn)
	if err != nil {
		t.Fatalf("open pool: %v", err)
	}
	defer conn.Close()

	// columnEcho stages orders' current columns in the untouched wire
	// form — the real client always carries the full columns array
	// (the empty alternative means whole-grid drops).
	columnEcho := func() []domain.StructureColumn {
		columns, err := conn.Columns(ctx, schema, "orders")
		if err != nil {
			t.Fatal(err)
		}
		rows := make([]domain.StructureColumn, 0, len(columns))
		for _, column := range columns {
			rows = append(rows, domain.StructureColumn{
				Origin: column.Name, Name: column.Name, Type: column.Type,
				Nullable: column.Nullable, Default: column.Default, Comment: column.Comment,
				Primary: column.IsPrimary,
				Charset: column.Charset, Collation: column.Collation,
			})
		}
		return rows
	}
	currentChecks := func() []domain.CheckMeta {
		t.Helper()
		info, err := conn.TableInfo(ctx, schema, "orders")
		if err != nil {
			t.Fatal(err)
		}
		return info.Checks
	}

	t.Run("add_applies_and_echoes_zero", func(t *testing.T) {
		rows := []domain.StructureCheck{{Name: "orders_chk_1", Expression: "`total` >= 0"}}
		plan, err := planFromCurrent(ctx, conn, schema, "orders",
			domain.StructureDraft{Columns: columnEcho(), Checks: rows})
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.Statements) != 1 || plan.Statements[0].Tier != domain.StructureTierInstant {
			t.Fatalf("a check add must plan one instant statement: %+v", plan.Statements)
		}
		if !strings.Contains(plan.Statements[0].Sql, "ADD CONSTRAINT `orders_chk_1` CHECK (`total` >= 0)") {
			t.Fatalf("the add clause drifted:\n%s", plan.Statements[0].Sql)
		}
		result, err := applyFromCurrent(ctx, conn, schema, "orders",
			domain.StructureDraft{Columns: columnEcho(), Checks: rows}, plan.ConfirmHash)
		if err != nil || result.Applied != 1 {
			t.Fatalf("apply: %v %+v", err, result)
		}

		// The current read round-trips the bare condition and the default
		// enforced state.
		current := currentChecks()
		if len(current) != 1 || current[0].Name != "orders_chk_1" || current[0].Expression != "`total` >= 0" || !current[0].Enforced {
			t.Fatalf("the check landed wrong: %+v", current)
		}

		// The untouched echo of the applied constraint must plan zero —
		// the loaded spelling stages back byte-stable.
		echo := domain.StructureCheck{
			Origin: current[0].Name, Name: current[0].Name, Expression: current[0].Expression,
		}
		echoPlan, err := planFromCurrent(ctx, conn, schema, "orders",
			domain.StructureDraft{Columns: columnEcho(), Checks: []domain.StructureCheck{echo}})
		if err != nil {
			t.Fatal(err)
		}
		if len(echoPlan.Statements) != 0 {
			t.Fatalf("an untouched check echo must plan zero statements: %+v", echoPlan.Statements)
		}
	})

	t.Run("condition_edit_applies_as_a_same_name_pair", func(t *testing.T) {
		rows := []domain.StructureCheck{{
			Origin: "orders_chk_1", Name: "orders_chk_1", Expression: "`total` > 0",
		}}
		plan, err := planFromCurrent(ctx, conn, schema, "orders",
			domain.StructureDraft{Columns: columnEcho(), Checks: rows})
		if err != nil {
			t.Fatal(err)
		}
		sqlText := plan.Statements[0].Sql
		if !strings.Contains(sqlText, "DROP CHECK `orders_chk_1`") ||
			!strings.Contains(sqlText, "ADD CONSTRAINT `orders_chk_1` CHECK (`total` > 0)") {
			t.Fatalf("the pair drifted:\n%s", sqlText)
		}
		result, err := applyFromCurrent(ctx, conn, schema, "orders",
			domain.StructureDraft{Columns: columnEcho(), Checks: rows}, plan.ConfirmHash)
		if err != nil || result.Applied != 1 {
			t.Fatalf("apply: %v %+v", err, result)
		}
		if current := currentChecks(); len(current) != 1 || current[0].Expression != "`total` > 0" {
			t.Fatalf("the condition did not land: %+v", current)
		}
	})

	t.Run("the_isolated_flip_applies_as_alter_check", func(t *testing.T) {
		flipped := false
		rows := []domain.StructureCheck{{
			Origin: "orders_chk_1", Name: "orders_chk_1", Expression: "`total` > 0", Enforced: &flipped,
		}}
		plan, err := planFromCurrent(ctx, conn, schema, "orders",
			domain.StructureDraft{Columns: columnEcho(), Checks: rows})
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.Statements) != 1 ||
			!strings.Contains(plan.Statements[0].Sql, "ALTER CHECK `orders_chk_1` NOT ENFORCED") {
			t.Fatalf("the flip must render the narrow alter:\n%+v", plan.Statements)
		}
		result, err := applyFromCurrent(ctx, conn, schema, "orders",
			domain.StructureDraft{Columns: columnEcho(), Checks: rows}, plan.ConfirmHash)
		if err != nil || result.Applied != 1 {
			t.Fatalf("apply: %v %+v", err, result)
		}
		// The flag reads back through the version conditional comment
		// the create statement wraps it in.
		if current := currentChecks(); len(current) != 1 || current[0].Enforced {
			t.Fatalf("the flip did not land: %+v", current)
		}

		restored := true
		rows[0].Enforced = &restored
		plan, err = planFromCurrent(ctx, conn, schema, "orders",
			domain.StructureDraft{Columns: columnEcho(), Checks: rows})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := applyFromCurrent(ctx, conn, schema, "orders",
			domain.StructureDraft{Columns: columnEcho(), Checks: rows}, plan.ConfirmHash); err != nil {
			t.Fatalf("the flip back: %v", err)
		}
		if current := currentChecks(); len(current) != 1 || !current[0].Enforced {
			t.Fatalf("the restore did not land: %+v", current)
		}
	})

	t.Run("refuses_schema_scoped_name_exists", func(t *testing.T) {
		exec("CREATE TABLE `" + schema + "`.notes (" +
			"id INT PRIMARY KEY, total INT NULL)")
		rows := []domain.StructureCheck{{Name: "orders_chk_1", Expression: "`total` >= 0"}}
		_, err := planFromCurrent(ctx, conn, schema, "notes",
			domain.StructureDraft{Columns: func() []domain.StructureColumn {
				columns, err := conn.Columns(ctx, schema, "notes")
				if err != nil {
					t.Fatal(err)
				}
				echos := make([]domain.StructureColumn, 0, len(columns))
				for _, column := range columns {
					echos = append(echos, domain.StructureColumn{
						Origin: column.Name, Name: column.Name, Type: column.Type,
						Nullable: column.Nullable, Default: column.Default, Comment: column.Comment,
						Primary: column.IsPrimary,
						Charset: column.Charset, Collation: column.Collation,
					})
				}
				return echos
			}(), Checks: rows})
		if !isReason(err, domain.ErrCodeStructurePlanConflict, domain.StructureReasonCheckNameExists) {
			t.Fatalf("want check_name_exists, got %v", err)
		}
	})
}

// TestStructureTriggerApplyIntegration verifies the triggers grid's
// apply channel against a real server: the standalone statement pair
// (trigger DDL never rides the ALTER), the untouched echo's
// byte-stability, the slot restore that pins a recreated trigger back
// before its surviving successor, the dropped-successor skip, the
// group mover's unpinned append, and the schema-scoped name refusal
// the unit fixtures cannot prove against a real catalog.
func TestStructureTriggerApplyIntegration(t *testing.T) {
	dsn := os.Getenv("RV_TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("RV_TEST_MYSQL_DSN not set; skipping real-MySQL integration")
	}
	t.Parallel()
	ctx := context.Background()

	control, err := sql.Open("mysql", dsn)
	if err != nil {
		t.Fatalf("open control: %v", err)
	}
	t.Cleanup(func() { _ = control.Close() })

	schema := fmt.Sprintf("relvia_it_%s_%d", strings.ToLower(strings.TrimPrefix(t.Name(), "TestStructure")), time.Now().UnixNano())
	exec := func(query string) {
		t.Helper()
		if _, err := control.ExecContext(ctx, query); err != nil {
			t.Fatalf("exec %q: %v", query, err)
		}
	}
	exec("CREATE DATABASE `" + schema + "`")
	t.Cleanup(func() { exec("DROP DATABASE `" + schema + "`") })
	exec("CREATE TABLE `" + schema + "`.orders (" +
		"id INT PRIMARY KEY, total INT NULL)")

	conn, err := openPool(dsn)
	if err != nil {
		t.Fatalf("open pool: %v", err)
	}
	defer conn.Close()

	columnEcho := func(table string) []domain.StructureColumn {
		columns, err := conn.Columns(ctx, schema, table)
		if err != nil {
			t.Fatal(err)
		}
		rows := make([]domain.StructureColumn, 0, len(columns))
		for _, column := range columns {
			rows = append(rows, domain.StructureColumn{
				Origin: column.Name, Name: column.Name, Type: column.Type,
				Nullable: column.Nullable, Default: column.Default, Comment: column.Comment,
				Primary: column.IsPrimary,
				Charset: column.Charset, Collation: column.Collation,
			})
		}
		return rows
	}
	currentTriggers := func() []domain.TriggerMeta {
		t.Helper()
		info, err := conn.TableInfo(ctx, schema, "orders")
		if err != nil {
			t.Fatal(err)
		}
		return info.Triggers
	}
	// triggerEcho carries every current trigger in the untouched wire
	// form — the real client always carries the full triggers array
	// (a missing row would be a whole-grid drop).
	triggerEcho := func() []domain.StructureTrigger {
		rows := make([]domain.StructureTrigger, 0, 2)
		for _, trigger := range currentTriggers() {
			rows = append(rows, domain.StructureTrigger{
				Origin: trigger.Name, Name: trigger.Name, Timing: trigger.Timing,
				Event: trigger.Event, Body: trigger.Body,
			})
		}
		return rows
	}
	// currentGroupOrder reads one group's execution order straight off
	// the catalog's ACTION_ORDER.
	currentGroupOrder := func(timing, event string) []string {
		t.Helper()
		rows, err := control.QueryContext(ctx, `
			SELECT trigger_name FROM information_schema.triggers
			WHERE trigger_schema = ? AND event_object_table = 'orders'
			  AND action_timing = ? AND event_manipulation = ?
			ORDER BY action_order`, schema, timing, event)
		if err != nil {
			t.Fatalf("query trigger order: %v", err)
		}
		defer rows.Close()
		var names []string
		for rows.Next() {
			var name string
			if err := rows.Scan(&name); err != nil {
				t.Fatal(err)
			}
			names = append(names, name)
		}
		if err := rows.Err(); err != nil {
			t.Fatal(err)
		}
		return names
	}

	t.Run("add_applies_as_one_standalone_statement", func(t *testing.T) {
		rows := []domain.StructureTrigger{{
			Name: "orders_trg_a", Timing: "BEFORE", Event: "INSERT",
			Body: "SET NEW.total = COALESCE(NEW.total, 0)",
		}}
		plan, err := planFromCurrent(ctx, conn, schema, "orders",
			domain.StructureDraft{Columns: columnEcho("orders"), Triggers: rows})
		if err != nil {
			t.Fatal(err)
		}
		// The columns echo clean, so the plan holds the trigger
		// statement alone — no ALTER.
		if len(plan.Statements) != 1 || plan.Statements[0].Tier != domain.StructureTierInstant {
			t.Fatalf("a trigger add must plan one instant statement: %+v", plan.Statements)
		}
		if !strings.Contains(plan.Statements[0].Sql,
			"CREATE TRIGGER `"+schema+"`.`orders_trg_a` BEFORE INSERT ON `"+schema+"`.`orders` FOR EACH ROW") {
			t.Fatalf("the create drifted:\n%s", plan.Statements[0].Sql)
		}
		result, err := applyFromCurrent(ctx, conn, schema, "orders",
			domain.StructureDraft{Columns: columnEcho("orders"), Triggers: rows}, plan.ConfirmHash)
		if err != nil || result.Applied != 1 {
			t.Fatalf("apply: %v %+v", err, result)
		}

		current := currentTriggers()
		if len(current) != 1 || current[0].Name != "orders_trg_a" || current[0].Timing != "BEFORE" ||
			current[0].Event != "INSERT" || current[0].Body != "SET NEW.total = COALESCE(NEW.total, 0)" {
			t.Fatalf("the trigger landed wrong: %+v", current)
		}

		// The untouched echo of the applied trigger must plan zero —
		// the loaded spelling stages back byte-stable.
		echoPlan, err := planFromCurrent(ctx, conn, schema, "orders",
			domain.StructureDraft{Columns: columnEcho("orders"), Triggers: triggerEcho()})
		if err != nil {
			t.Fatal(err)
		}
		if len(echoPlan.Statements) != 0 {
			t.Fatalf("an untouched trigger echo must plan zero statements: %+v", echoPlan.Statements)
		}
	})

	t.Run("body_edit_applies_as_drop_create_pair", func(t *testing.T) {
		rows := triggerEcho()
		rows[0].Body = "SET NEW.total = IFNULL(NEW.total, 0)"
		plan, err := planFromCurrent(ctx, conn, schema, "orders",
			domain.StructureDraft{Columns: columnEcho("orders"), Triggers: rows})
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.Statements) != 2 ||
			plan.Statements[0].Sql != "DROP TRIGGER `"+schema+"`.`orders_trg_a`;" ||
			!strings.Contains(plan.Statements[1].Sql, "FOR EACH ROW SET NEW.total = IFNULL(NEW.total, 0)") {
			t.Fatalf("the pair drifted:\n%+v", plan.Statements)
		}
		result, err := applyFromCurrent(ctx, conn, schema, "orders",
			domain.StructureDraft{Columns: columnEcho("orders"), Triggers: rows}, plan.ConfirmHash)
		// The first multi-statement plan: both statements report.
		if err != nil || result.Applied != 2 || len(result.Statuses) != 2 {
			t.Fatalf("apply: %v %+v", err, result)
		}
		if current := currentTriggers(); len(current) != 1 || current[0].Body != "SET NEW.total = IFNULL(NEW.total, 0)" {
			t.Fatalf("the body did not land: %+v", current)
		}
	})

	t.Run("slot_restore_pins_the_recreated_trigger_before_its_surviving_successor", func(t *testing.T) {
		exec("CREATE TRIGGER `" + schema + "`.orders_trg_b BEFORE INSERT ON `" + schema + "`.orders " +
			"FOR EACH ROW SET NEW.total = NEW.total")
		rows := triggerEcho() // orders_trg_a, orders_trg_b
		rows[0].Body = "SET NEW.total = COALESCE(NEW.total, 0)"
		plan, err := planFromCurrent(ctx, conn, schema, "orders",
			domain.StructureDraft{Columns: columnEcho("orders"), Triggers: rows})
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.Statements) != 2 ||
			!strings.Contains(plan.Statements[1].Sql, "PRECEDES `orders_trg_b`") {
			t.Fatalf("the recreated trigger must pin before its successor:\n%+v", plan.Statements)
		}
		if _, err := applyFromCurrent(ctx, conn, schema, "orders",
			domain.StructureDraft{Columns: columnEcho("orders"), Triggers: rows}, plan.ConfirmHash); err != nil {
			t.Fatalf("apply: %v", err)
		}
		// The slot survives the drop+create: a stays ahead of b instead
		// of silently falling to the group's tail.
		if order := currentGroupOrder("BEFORE", "INSERT"); len(order) != 2 ||
			order[0] != "orders_trg_a" || order[1] != "orders_trg_b" {
			t.Fatalf("the execution order drifted: %v", order)
		}
	})

	t.Run("the_dropped_successor_is_skipped", func(t *testing.T) {
		exec("CREATE TRIGGER `" + schema + "`.orders_trg_c BEFORE INSERT ON `" + schema + "`.orders " +
			"FOR EACH ROW SET @marked = NEW.id")
		rows := triggerEcho()                                 // orders_trg_a, orders_trg_b, orders_trg_c
		rows[0].Body = "SET NEW.total = IFNULL(NEW.total, 0)" // edit a
		rows = append(rows[:1], rows[2])                      // drop b: vanish from the draft
		plan, err := planFromCurrent(ctx, conn, schema, "orders",
			domain.StructureDraft{Columns: columnEcho("orders"), Triggers: rows})
		if err != nil {
			t.Fatal(err)
		}
		// Editing a's body is itself a drop+create pair, so the plan
		// carries both drops (name-sorted) before the one create.
		if len(plan.Statements) != 3 ||
			!strings.Contains(plan.Statements[0].Sql, "DROP TRIGGER `"+schema+"`.`orders_trg_a`") ||
			!strings.Contains(plan.Statements[1].Sql, "DROP TRIGGER `"+schema+"`.`orders_trg_b`") ||
			!strings.Contains(plan.Statements[2].Sql, "PRECEDES `orders_trg_c`") {
			t.Fatalf("the pin must skip the dropped successor:\n%+v", plan.Statements)
		}
		if _, err := applyFromCurrent(ctx, conn, schema, "orders",
			domain.StructureDraft{Columns: columnEcho("orders"), Triggers: rows}, plan.ConfirmHash); err != nil {
			t.Fatalf("apply: %v", err)
		}
		if order := currentGroupOrder("BEFORE", "INSERT"); len(order) != 2 ||
			order[0] != "orders_trg_a" || order[1] != "orders_trg_c" {
			t.Fatalf("the execution order drifted: %v", order)
		}
	})

	t.Run("a_timing_edit_appends_without_clause", func(t *testing.T) {
		rows := triggerEcho() // orders_trg_a, orders_trg_c, both BEFORE INSERT
		rows[1].Timing = "AFTER"
		rows[1].Event = "UPDATE"
		plan, err := planFromCurrent(ctx, conn, schema, "orders",
			domain.StructureDraft{Columns: columnEcho("orders"), Triggers: rows})
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.Statements) != 2 ||
			!strings.Contains(plan.Statements[1].Sql, "AFTER UPDATE ON") ||
			strings.Contains(plan.Statements[1].Sql, "PRECEDES") {
			t.Fatalf("the mover must append unpinned:\n%+v", plan.Statements)
		}
		// The status check matters here: a create that MySQL refuses (a
		// body illegal in the target timing, say) reports as failed
		// data, not as an error.
		result, err := applyFromCurrent(ctx, conn, schema, "orders",
			domain.StructureDraft{Columns: columnEcho("orders"), Triggers: rows}, plan.ConfirmHash)
		if err != nil || result.Applied != 2 {
			t.Fatalf("apply: %v %+v", err, result)
		}
		if order := currentGroupOrder("AFTER", "UPDATE"); len(order) != 1 || order[0] != "orders_trg_c" {
			t.Fatalf("the mover did not land in its new group: %v", order)
		}
	})

	t.Run("refuses_schema_scoped_name_exists", func(t *testing.T) {
		exec("CREATE TABLE `" + schema + "`.notes (id INT PRIMARY KEY)")
		rows := []domain.StructureTrigger{{
			Name: "orders_trg_a", Timing: "BEFORE", Event: "INSERT", Body: "SET NEW.id = NEW.id",
		}}
		_, err := planFromCurrent(ctx, conn, schema, "notes",
			domain.StructureDraft{Columns: columnEcho("notes"), Triggers: rows})
		if !isReason(err, domain.ErrCodeStructurePlanConflict, domain.StructureReasonTriggerNameExists) {
			t.Fatalf("want trigger_name_exists, got %v", err)
		}
	})
}

// The table-options apply path over a real server: an echo of the current
// options plans nothing, each option renders its clause (merged into
// one ALTER with the fixed internal order), the tier grades engine and
// row format as rebuilds, and the three refusal codes fire before any
// statement runs.
func TestStructureTableOptionsApplyIntegration(t *testing.T) {
	dsn := os.Getenv("RV_TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("RV_TEST_MYSQL_DSN not set; skipping real-MySQL integration")
	}
	t.Parallel()
	ctx := context.Background()

	control, err := sql.Open("mysql", dsn)
	if err != nil {
		t.Fatalf("open control: %v", err)
	}
	t.Cleanup(func() { _ = control.Close() })

	schema := fmt.Sprintf("relvia_it_%s_%d", strings.ToLower(strings.TrimPrefix(t.Name(), "TestStructure")), time.Now().UnixNano())
	exec := func(query string) {
		t.Helper()
		if _, err := control.ExecContext(ctx, query); err != nil {
			t.Fatalf("exec %q: %v", query, err)
		}
	}
	exec("CREATE DATABASE `" + schema + "`")
	t.Cleanup(func() { exec("DROP DATABASE `" + schema + "`") })
	exec("CREATE TABLE `" + schema + "`.opts (" +
		"id INT PRIMARY KEY AUTO_INCREMENT, " +
		"label VARCHAR(50) NULL) " +
		"ENGINE=InnoDB ROW_FORMAT=COMPACT COMMENT='seed'")
	exec("INSERT INTO `" + schema + "`.opts (id, label) VALUES (1, 'a'), (2, 'b')")

	conn, err := openPool(dsn)
	if err != nil {
		t.Fatalf("open pool: %v", err)
	}
	defer conn.Close()

	columnEcho := func() []domain.StructureColumn {
		columns, err := conn.Columns(ctx, schema, "opts")
		if err != nil {
			t.Fatal(err)
		}
		rows := make([]domain.StructureColumn, 0, len(columns))
		for _, column := range columns {
			rows = append(rows, domain.StructureColumn{
				Origin: column.Name, Name: column.Name, Type: column.Type,
				Nullable: column.Nullable, Default: column.Default, Comment: column.Comment,
				Primary: column.IsPrimary,
				Charset: column.Charset, Collation: column.Collation,
			})
		}
		return rows
	}
	showCreate := func() string {
		t.Helper()
		var create string
		if err := control.QueryRowContext(ctx,
			"SHOW CREATE TABLE `"+schema+"`.`opts`").Scan(new(sql.NullString), &create); err != nil {
			t.Fatalf("show create: %v", err)
		}
		return create
	}
	// The current charset and collation read the same way: a server whose
	// utf8mb4 default collation differs from the 8.0 one still echoes
	// clean.
	currentCharsetAndCollation := func() (string, string) {
		t.Helper()
		var charset, collation sql.NullString
		if err := control.QueryRowContext(ctx, `
			SELECT c.character_set_name, t.table_collation
			FROM information_schema.tables t
			LEFT JOIN information_schema.collations c ON c.collation_name = t.table_collation
			WHERE t.table_schema = ? AND t.table_name = 'opts'`, schema).
			Scan(&charset, &collation); err != nil {
			t.Fatalf("query charset: %v", err)
		}
		return charset.String, collation.String
	}

	t.Run("echo_with_current_words_plans_nothing", func(t *testing.T) {
		currentCharset, currentCollation := currentCharsetAndCollation()
		draft := domain.StructureDraft{
			Columns:      columnEcho(),
			Engine:       ptrString("innodb"),       // the catalog's CamelCase, case-insensitive
			Charset:      ptrString(currentCharset), // derived from the collation
			Collation:    ptrString(currentCollation),
			RowFormat:    ptrString("compact"), // same, and uppercased only when it renders
			TableComment: ptrString("seed"),
		}
		plan, err := planFromCurrent(ctx, conn, schema, "opts", draft)
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.Statements) != 0 {
			t.Fatalf("a current echo must plan nothing, got %+v", plan.Statements)
		}
	})

	t.Run("row_format_and_comment_share_one_alter", func(t *testing.T) {
		draft := domain.StructureDraft{
			Columns:      columnEcho(),
			RowFormat:    ptrString("DYNAMIC"),
			TableComment: ptrString("reworded"),
		}
		plan, err := planFromCurrent(ctx, conn, schema, "opts", draft)
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.Statements) != 1 || plan.Statements[0].Tier != domain.StructureTierRebuild {
			t.Fatalf("a row-format change must plan one rebuild statement: %+v", plan.Statements)
		}
		sqlText := plan.Statements[0].Sql
		if !strings.Contains(sqlText, "ROW_FORMAT=DYNAMIC") || !strings.Contains(sqlText, "COMMENT='reworded'") {
			t.Fatalf("the alter drifted:\n%s", sqlText)
		}
		if strings.Index(sqlText, "ROW_FORMAT=DYNAMIC") > strings.Index(sqlText, "COMMENT='reworded'") {
			t.Fatalf("row format must precede comment in the options order:\n%s", sqlText)
		}
		result, err := applyFromCurrent(ctx, conn, schema, "opts", draft, plan.ConfirmHash)
		if err != nil || result.Applied != 1 {
			t.Fatalf("apply: %v %+v", err, result)
		}
		if create := showCreate(); !strings.Contains(create, "ROW_FORMAT=DYNAMIC") ||
			!strings.Contains(create, "COMMENT='reworded'") {
			t.Fatalf("the applied table drifted:\n%s", create)
		}
	})

	t.Run("auto_increment_sets_and_reads_back", func(t *testing.T) {
		draft := domain.StructureDraft{
			Columns:       columnEcho(),
			AutoIncrement: ptrString("5000"),
		}
		plan, err := planFromCurrent(ctx, conn, schema, "opts", draft)
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.Statements) != 1 || plan.Statements[0].Tier != domain.StructureTierInstant {
			t.Fatalf("a counter change must plan one instant statement: %+v", plan.Statements)
		}
		if !strings.Contains(plan.Statements[0].Sql, "AUTO_INCREMENT=5000") {
			t.Fatalf("the alter drifted:\n%s", plan.Statements[0].Sql)
		}
		result, err := applyFromCurrent(ctx, conn, schema, "opts", draft, plan.ConfirmHash)
		if err != nil || result.Applied != 1 {
			t.Fatalf("apply: %v %+v", err, result)
		}
		if create := showCreate(); !strings.Contains(create, "AUTO_INCREMENT=5000") {
			t.Fatalf("the counter did not persist:\n%s", create)
		}
		// The catalog serves its cached counter (information_schema
		// stats expiry), so a value past int64 cannot be driven through
		// it here; the CAST read is the guard, not a testable path.
	})

	t.Run("charset_alone_adopts_the_default_collation", func(t *testing.T) {
		// A charset without its collation is legal: the server fills
		// the new charset's default collation, so no pair is judged.
		draft := domain.StructureDraft{Columns: columnEcho(), Charset: ptrString("latin1")}
		plan, err := planFromCurrent(ctx, conn, schema, "opts", draft)
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.Statements) != 1 || plan.Statements[0].Tier != domain.StructureTierInstant {
			t.Fatalf("a lone charset change must plan one instant statement: %+v", plan.Statements)
		}
		if !strings.Contains(plan.Statements[0].Sql, "DEFAULT CHARSET=latin1") ||
			strings.Contains(plan.Statements[0].Sql, "COLLATE") {
			t.Fatalf("the alter drifted:\n%s", plan.Statements[0].Sql)
		}
		if _, err := applyFromCurrent(ctx, conn, schema, "opts", draft, plan.ConfirmHash); err != nil {
			t.Fatal(err)
		}
		if create := showCreate(); !strings.Contains(create, "DEFAULT CHARSET=latin1") {
			t.Fatalf("the table default did not change:\n%s", create)
		}
		revert := domain.StructureDraft{
			Columns:   columnEcho(),
			Charset:   ptrString("utf8mb4"),
			Collation: ptrString("utf8mb4_0900_ai_ci"),
		}
		plan, err = planFromCurrent(ctx, conn, schema, "opts", revert)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := applyFromCurrent(ctx, conn, schema, "opts", revert, plan.ConfirmHash); err != nil {
			t.Fatal(err)
		}
		if create := showCreate(); !strings.Contains(create, "DEFAULT CHARSET=utf8mb4") {
			t.Fatalf("the revert did not land:\n%s", create)
		}
	})

	t.Run("charset_pair_changes_then_reverts", func(t *testing.T) {
		draft := domain.StructureDraft{
			Columns:   columnEcho(),
			Charset:   ptrString("latin1"),
			Collation: ptrString("latin1_swedish_ci"),
		}
		plan, err := planFromCurrent(ctx, conn, schema, "opts", draft)
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.Statements) != 1 || plan.Statements[0].Tier != domain.StructureTierInstant {
			t.Fatalf("a default-charset change must plan one instant statement: %+v", plan.Statements)
		}
		sqlText := plan.Statements[0].Sql
		if !strings.Contains(sqlText, "DEFAULT CHARSET=latin1") || !strings.Contains(sqlText, "COLLATE=latin1_swedish_ci") {
			t.Fatalf("the alter drifted:\n%s", sqlText)
		}
		if _, err := applyFromCurrent(ctx, conn, schema, "opts", draft, plan.ConfirmHash); err != nil {
			t.Fatal(err)
		}
		if create := showCreate(); !strings.Contains(create, "DEFAULT CHARSET=latin1") {
			t.Fatalf("the table default did not change:\n%s", create)
		}

		revert := domain.StructureDraft{
			Columns:   columnEcho(),
			Charset:   ptrString("utf8mb4"),
			Collation: ptrString("utf8mb4_0900_ai_ci"),
		}
		plan, err = planFromCurrent(ctx, conn, schema, "opts", revert)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := applyFromCurrent(ctx, conn, schema, "opts", revert, plan.ConfirmHash); err != nil {
			t.Fatal(err)
		}
		if create := showCreate(); !strings.Contains(create, "DEFAULT CHARSET=utf8mb4") {
			t.Fatalf("the revert did not land:\n%s", create)
		}
	})

	t.Run("engine_changes_rebuild_both_ways", func(t *testing.T) {
		for _, engine := range []string{"MyISAM", "InnoDB"} {
			draft := domain.StructureDraft{Columns: columnEcho(), Engine: ptrString(engine)}
			plan, err := planFromCurrent(ctx, conn, schema, "opts", draft)
			if err != nil {
				t.Fatal(err)
			}
			if len(plan.Statements) != 1 || plan.Statements[0].Tier != domain.StructureTierRebuild {
				t.Fatalf("an engine change must plan one rebuild statement: %+v", plan.Statements)
			}
			if !strings.Contains(plan.Statements[0].Sql, "ENGINE="+engine) {
				t.Fatalf("the alter drifted:\n%s", plan.Statements[0].Sql)
			}
			result, err := applyFromCurrent(ctx, conn, schema, "opts", draft, plan.ConfirmHash)
			if err != nil || result.Applied != 1 {
				t.Fatalf("apply %s: %v %+v", engine, err, result)
			}
			if create := showCreate(); !strings.Contains(create, "ENGINE="+engine) {
				t.Fatalf("engine %s did not land:\n%s", engine, create)
			}
		}
	})

	t.Run("refusals", func(t *testing.T) {
		_, err := planFromCurrent(ctx, conn, schema, "opts", domain.StructureDraft{
			Columns:       columnEcho(),
			AutoIncrement: ptrString("0"),
		})
		if !isReason(err, domain.ErrCodeStructurePlanConflict, domain.StructureReasonTableAutoIncrementInvalid) {
			t.Fatalf("want table_auto_increment_invalid, got %v", err)
		}
		_, err = planFromCurrent(ctx, conn, schema, "opts", domain.StructureDraft{
			Columns:   columnEcho(),
			Charset:   ptrString("latin1"),
			Collation: ptrString("utf8mb4_bin"),
		})
		if !isReason(err, domain.ErrCodeStructurePlanConflict, domain.StructureReasonTableCollationMismatch) {
			t.Fatalf("want table_collation_mismatch, got %v", err)
		}
		_, err = planFromCurrent(ctx, conn, schema, "opts", domain.StructureDraft{
			Columns: columnEcho(),
			Charset: ptrString("latin1, DROP COLUMN label"),
		})
		if !isReason(err, domain.ErrCodeStructurePlanConflict, domain.StructureReasonTableOptionWordInvalid) {
			t.Fatalf("want table_option_word_invalid, got %v", err)
		}
	})
}

// isReason reports whether the coded error carries the plan code and
// the reason_code param the registry names.
func isReason(err error, code, reason string) bool {
	wireErr, ok := err.(*domain.Error)
	if !ok || wireErr.Code != code {
		return false
	}
	value, _ := wireErr.Params["reason_code"].(string)
	return value == reason
}

func ptrString(value string) *string { return &value }

// wireActionWord maps the server's action word to the wire's
// lowercase spelling (CASCADE → cascade); NO ACTION and RESTRICT are
// the same behavior, and the wire's no-action word carries either.
func wireActionWord(serverWord string) string {
	switch serverWord {
	case "CASCADE":
		return "cascade"
	case "SET NULL":
		return "set null"
	case "RESTRICT", "NO ACTION":
		return "no action"
	}
	return ""
}
