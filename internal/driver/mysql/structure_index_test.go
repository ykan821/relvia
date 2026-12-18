package mysql

import (
	"database/sql"
	"strings"
	"testing"

	"github.com/ykan821/relvia/internal/domain"
)

func boolPointer(value bool) *bool { return &value }

func TestIndexChangesRefusesExplicitlyClearedParts(t *testing.T) {
	current := []indexDefinition{currentIndex("k_a", "BTREE", colPart("a"))}
	currentColumns := []columnDefinition{{Name: "a"}}
	// Present-but-empty parts: an explicit clear, refused.
	draft := []domain.StructureIndex{
		{Origin: "k_a", Name: "k_a", Parts: []domain.StructureIndexPart{}},
	}
	_, err := indexChanges(current, draft, "", currentColumns, nil, false)
	if err == nil || !strings.Contains(err.Error(), "at least one key part") {
		t.Fatalf("cleared parts must refuse, got %v", err)
	}
	// Absent parts carry the current list — the echo stays clause-free.
	draft = []domain.StructureIndex{{Origin: "k_a", Name: "k_a"}}
	plan, err := indexChanges(current, draft, "", currentColumns, nil, false)
	if err != nil || !plan.empty() {
		t.Fatalf("absent parts must carry current, got plan %v err %v", plan, err)
	}
}

// A functional part renders in its own paren pair: the same shape gate
// the check conditions run — an early close splices clauses, the
// comment markers eat the pair's close.
func TestIndexChangesGatesFunctionalParts(t *testing.T) {
	currentColumns := []columnDefinition{{Name: "a"}, {Name: "b"}}
	newIndex := func(expression string) domain.StructureIndex {
		return domain.StructureIndex{Name: "k_x", Parts: []domain.StructureIndexPart{{Expression: expression}}}
	}
	for _, expression := range []string{
		"a > 0) , DROP COLUMN `b`",
		"length(a) -- tail",
		"length(a) /* c */",
	} {
		_, err := indexChanges(nil, []domain.StructureIndex{newIndex(expression)}, "", currentColumns, nil, true)
		if err == nil || reasonCodeOf(t, err) != domain.StructureReasonValueInvalid {
			t.Fatalf("expression %q must refuse with value_invalid, got %v", expression, err)
		}
	}
	// A literal-hosted paren is not an early close.
	plan, err := indexChanges(nil, []domain.StructureIndex{newIndex("char(a, ')')")}, "", currentColumns, nil, true)
	if err != nil {
		t.Fatalf("the paren inside the literal must pass: %v", err)
	}
	if len(plan.add) != 1 || !strings.Contains(plan.add[0], "(char(a, ')'))") {
		t.Fatalf("the add renders the expression in its own parens, got %v", plan.add)
	}
}

// The gate rides the render path: a staged echo of a server-stored
// expression renders nothing and stays ungated — a server text the
// strict rule would refuse (the -- in `a--b` is legal subtraction)
// must not block an unrelated edit's no-op save.
func TestIndexChangesEchoSkipsTheExpressionGate(t *testing.T) {
	current := []indexDefinition{currentIndex("k_x", "BTREE", indexPart{Expression: "a--b"})}
	currentColumns := []columnDefinition{{Name: "a"}, {Name: "b"}}
	draft := []domain.StructureIndex{draftIndex("k_x", "k_x",
		domain.StructureIndexPart{Expression: "a--b"})}
	plan, err := indexChanges(current, draft, "", currentColumns, nil, true)
	if err != nil || !plan.empty() {
		t.Fatalf("the unchanged echo renders no clauses and no gate, got plan %v err %v", plan, err)
	}
}

func TestIndexDefinitionOrderOf(t *testing.T) {
	create := `CREATE TABLE ` + "`t`" + ` (
` + "`" + `id` + "`" + ` int NOT NULL AUTO_INCREMENT,
` + "`" + `label` + "`" + ` varchar(50) DEFAULT NULL,
` + "`" + `grp` + "`" + ` int DEFAULT NULL,
PRIMARY KEY (` + "`" + `id` + "`" + `),
UNIQUE KEY ` + "`" + `k_uniq` + "`" + ` (` + "`" + `label` + "`" + `),
KEY ` + "`" + `k_label` + "`" + ` (` + "`" + `label` + "`" + `),
CONSTRAINT ` + "`" + `fk_t` + "`" + ` FOREIGN KEY (` + "`" + `grp` + "`" + `) REFERENCES ` + "`" + `g` + "`" + ` (` + "`" + `id` + "`" + `)
) ENGINE=InnoDB`
	order := indexDefinitionOrderOf(create)
	want := []string{"PRIMARY", "k_uniq", "k_label", "fk_t"}
	if len(order) != len(want) {
		t.Fatalf("order holds %d names, want %d: %v", len(order), len(want), order)
	}
	for index, name := range want {
		if order[name] != index {
			t.Errorf("%s ranks %d, want %d", name, order[name], index)
		}
	}
}

func TestModernStatisticsBanner(t *testing.T) {
	cases := []struct {
		banner string
		modern bool
	}{
		{"8.0.36", true},
		{"8.4.2", true},
		{"9.1.0-innovation", true},
		{"5.7.44-log", false},
		{"5.5.62", false},
		{"10.11.8-MariaDB", false},
		{"10.6.18-MariaDB-log", false},
		{"5.7.25-TiDB-v8.1.0", false},
		{"", false},
	}
	for _, c := range cases {
		if got := modernStatisticsBanner(c.banner); got != c.modern {
			t.Errorf("modernStatisticsBanner(%q) = %v, want %v", c.banner, got, c.modern)
		}
	}
}

func currentIndex(name, kind string, parts ...indexPart) indexDefinition {
	return indexDefinition{Name: name, Kind: kind, Parts: parts}
}

func colPart(column string) indexPart {
	return indexPart{Column: column}
}

func draftIndex(origin, name string, parts ...domain.StructureIndexPart) domain.StructureIndex {
	return domain.StructureIndex{Origin: origin, Name: name, Parts: parts}
}

func wirePart(column string) domain.StructureIndexPart {
	return domain.StructureIndexPart{Column: column}
}

func TestIndexKindWord(t *testing.T) {
	cases := map[string]string{
		"RTREE":    "SPATIAL",
		"BTREE":    "BTREE",
		"HASH":     "HASH",
		"FULLTEXT": "FULLTEXT",
	}
	for raw, want := range cases {
		if got := indexKindWord(raw); got != want {
			t.Errorf("indexKindWord(%q) = %q, want %q", raw, got, want)
		}
	}
}

func TestIndexChangesClassification(t *testing.T) {
	currentColumns := []columnDefinition{
		currentColumn("id", "int"),
		currentColumn("a", "int"),
		currentColumn("b", "varchar(50)"),
		currentColumn("c", "int"),
	}
	current := []indexDefinition{
		currentIndex("k_a", "BTREE", colPart("a")),
		currentIndex("k_b", "BTREE", colPart("b"), colPart("c")),
		currentIndex("k_u", "BTREE", colPart("b")),
	}
	current[2].Unique = true
	current[2].Comment = "lookup"
	steps := []structureStep{}
	// The untouched companions every case claims so the plan isolates
	// the row under test (whole-grid semantics drops the unclaimed).
	companions := []domain.StructureIndex{
		draftIndex("k_a", "k_a", wirePart("a")),
		draftIndex("k_b", "k_b", wirePart("b"), wirePart("c")),
		draftIndex("k_u", "k_u", wirePart("b")),
	}
	without := func(name string) []domain.StructureIndex {
		rows := make([]domain.StructureIndex, 0, len(companions))
		for _, row := range companions {
			if row.Origin != name {
				rows = append(rows, row)
			}
		}
		return rows
	}

	cases := []struct {
		name    string
		draft   []domain.StructureIndex
		want    []string // expected clauses, emission order
		errCode string
	}{
		{
			name:  "untouched set plans no clauses",
			draft: companions,
			want:  nil,
		},
		{
			name: "unclaimed current index drops (whole-grid semantics)",
			draft: []domain.StructureIndex{
				draftIndex("k_a", "k_a", wirePart("a")),
			},
			want: []string{"DROP INDEX `k_b`", "DROP INDEX `k_u`"},
		},
		{
			name: "rename-only renders RENAME INDEX",
			draft: append(without("k_a"),
				draftIndex("k_a", "k_renamed", wirePart("a"))),
			want: []string{"RENAME INDEX `k_a` TO `k_renamed`"},
		},
		{
			name: "unique flip is a DROP+ADD redefine",
			draft: append(without("k_u"),
				domain.StructureIndex{
					Origin: "k_u", Name: "k_u",
					Unique: boolPointer(false),
					Parts:  []domain.StructureIndexPart{wirePart("b")},
				}),
			want: []string{"DROP INDEX `k_u`", "ADD INDEX `k_u` (`b`) COMMENT 'lookup'"},
		},
		{
			name: "a definition edit on a current unique index carries UNIQUE and the current comment",
			draft: append(without("k_u"),
				domain.StructureIndex{
					Origin: "k_u", Name: "k_u",
					Parts: []domain.StructureIndexPart{wirePart("b"), wirePart("c")},
				}),
			want: []string{
				"DROP INDEX `k_u`",
				"ADD UNIQUE INDEX `k_u` (`b`, `c`) COMMENT 'lookup'",
			},
		},
		{
			name: "staging parts with a prefix/desc spells them in the ADD",
			draft: append(without("k_b"),
				draftIndex("k_b", "k_b",
					wirePart("b"), domain.StructureIndexPart{Column: "c", Prefix: 10, Desc: true})),
			want: []string{
				"DROP INDEX `k_b`",
				"ADD INDEX `k_b` (`b`, `c`(10) DESC)",
			},
		},
		{
			name: "a new index renders ADD with staged parts",
			draft: append(companions,
				draftIndex("", "k_new", wirePart("a"), domain.StructureIndexPart{Column: "c", Prefix: 10, Desc: true})),
			want: []string{"ADD INDEX `k_new` (`a`, `c`(10) DESC)"},
		},
		{
			name: "an explicit part naming a missing column refuses",
			draft: append(without("k_a"),
				draftIndex("k_a", "k_a", wirePart("ghost"))),
			errCode: "index_column_missing",
		},
		{
			name: "PRIMARY as origin refuses",
			draft: []domain.StructureIndex{
				draftIndex("PRIMARY", "PRIMARY", wirePart("id")),
			},
			errCode: "index_primary_reserved",
		},
		{
			name:    "empty name refuses",
			draft:   []domain.StructureIndex{draftIndex("", "  ")},
			errCode: "index_name_empty",
		},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			plan, err := indexChanges(current, testCase.draft, "InnoDB", currentColumns, steps, true)
			if testCase.errCode != "" {
				if testCase.want != nil {
					t.Skipf("table misuse: want with errCode")
				}
				if err == nil {
					t.Fatalf("indexChanges() = %+v, want conflict %s", plan, testCase.errCode)
				}
				if got := conflictReasonCode(err); got != testCase.errCode {
					t.Fatalf("conflict code = %q, want %q (err %v)", got, testCase.errCode, err)
				}
				return
			}
			if err != nil {
				t.Fatalf("indexChanges() error: %v", err)
			}
			got := plan.clauses()
			if len(got) != len(testCase.want) {
				t.Fatalf("clauses = %v, want %v", got, testCase.want)
			}
			for index := range got {
				if got[index] != testCase.want[index] {
					t.Errorf("clause[%d] = %q, want %q", index, got[index], testCase.want[index])
				}
			}
		})
	}
}

func conflictReasonCode(err error) string {
	domainErr, ok := err.(*domain.Error)
	if !ok {
		return ""
	}
	code, _ := domainErr.Params["reason_code"].(string)
	return code
}

func TestIndexChangesColumnInteraction(t *testing.T) {
	currentColumns := []columnDefinition{
		currentColumn("id", "int"),
		currentColumn("a", "int"),
		currentColumn("b", "varchar(50)"),
	}
	current := []indexDefinition{
		currentIndex("k_a", "BTREE", colPart("a")),
		currentIndex("k_ab", "BTREE", colPart("a"), colPart("b")),
	}

	t.Run("a renamed column passes through an untouched index", func(t *testing.T) {
		steps := []structureStep{{kind: domain.StructureKindRename, column: "a",
			draft: domain.StructureColumn{Origin: "a", Name: "a2"}}}
		plan, err := indexChanges(current, []domain.StructureIndex{
			draftIndex("k_a", "k_a", wirePart("a")),
			draftIndex("k_ab", "k_ab", wirePart("a"), wirePart("b")),
		}, "InnoDB", currentColumns, steps, true)
		if err != nil {
			t.Fatalf("indexChanges() error: %v", err)
		}
		if got := plan.clauses(); len(got) != 0 {
			t.Fatalf("clauses = %v, want none — MySQL rewrites the key parts itself", got)
		}
	})

	t.Run("a dropped column shrinks an untouched index silently", func(t *testing.T) {
		steps := []structureStep{{kind: domain.StructureKindDrop, column: "b"}}
		plan, err := indexChanges(current, []domain.StructureIndex{
			draftIndex("k_a", "k_a", wirePart("a")),
			draftIndex("k_ab", "k_ab", wirePart("a"), wirePart("b")),
		}, "InnoDB", currentColumns, steps, true)
		if err != nil {
			t.Fatalf("indexChanges() error: %v", err)
		}
		// MySQL rewrites the key parts itself on DROP COLUMN: the
		// staged list shrinks to the projected current shape, so the plan
		// carries no clause (a phantom-diff guard for the auto work).
		if got := plan.clauses(); len(got) != 0 {
			t.Fatalf("clauses = %v, want none — the server shrinks the index itself", got)
		}
	})

	t.Run("a fully dropped index degrades to a spelled DROP", func(t *testing.T) {
		steps := []structureStep{
			{kind: domain.StructureKindDrop, column: "a"},
			{kind: domain.StructureKindDrop, column: "b"},
		}
		plan, err := indexChanges(current, []domain.StructureIndex{
			draftIndex("k_a", "k_a", wirePart("a")),
			draftIndex("k_ab", "k_ab", wirePart("a"), wirePart("b")),
		}, "InnoDB", currentColumns, steps, true)
		if err != nil {
			t.Fatalf("indexChanges() error: %v", err)
		}
		// Both indexes lose every part; the server's implicit index
		// drop is spelled in the plan instead of staying invisible.
		got := plan.clauses()
		if len(got) != 2 || got[0] != "DROP INDEX `k_a`" || got[1] != "DROP INDEX `k_ab`" {
			t.Fatalf("clauses = %v", got)
		}
	})
}

func TestRenderAddIndexClause(t *testing.T) {
	cases := []struct {
		name  string
		row   domain.StructureIndex
		kind  string
		parts []indexPart
		want  string
	}{
		{
			name:  "plain btree",
			row:   draftIndex("", "k1", wirePart("a")),
			kind:  "BTREE",
			parts: []indexPart{colPart("a")},
			want:  "ADD INDEX `k1` (`a`)",
		},
		{
			name:  "unique",
			row:   domain.StructureIndex{Origin: "", Name: "k2", Unique: boolPointer(true)},
			kind:  "BTREE",
			parts: []indexPart{colPart("a")},
			want:  "ADD UNIQUE INDEX `k2` (`a`)",
		},
		{
			name:  "hash kind spells USING HASH",
			row:   draftIndex("", "k3", wirePart("a")),
			kind:  "HASH",
			parts: []indexPart{colPart("a")},
			want:  "ADD INDEX `k3` (`a`) USING HASH",
		},
		{
			name: "functional part with desc",
			row:  draftIndex("", "k4"),
			kind: "BTREE",
			parts: []indexPart{
				{Expression: "`a` + 1", Desc: true},
			},
			want: "ADD INDEX `k4` ((`a` + 1) DESC)",
		},
		{
			name: "comment and invisible in the SHOW CREATE order",
			row: domain.StructureIndex{
				Origin: "", Name: "k5",
				Comment:   textPointer("lookup"),
				Invisible: "on",
			},
			kind:  "BTREE",
			parts: []indexPart{colPart("a")},
			want:  "ADD INDEX `k5` (`a`) COMMENT 'lookup' INVISIBLE",
		},
		{
			name: "a quote-and-backslash comment escapes per dialect",
			row: domain.StructureIndex{
				Origin: "", Name: "k6",
				Comment: textPointer(`it's "win\path"`),
			},
			kind:  "BTREE",
			parts: []indexPart{colPart("a")},
			want:  `ADD INDEX ` + "`k6`" + ` (` + "`a`" + `) COMMENT 'it''s "win\\path"'`,
		},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			got := renderAddIndexClause(testCase.row, testCase.row.Name, testCase.kind,
				effectiveUnique(testCase.row.Unique, false), nil, testCase.parts, true)
			if got != testCase.want {
				t.Errorf("renderAddIndexClause() =\n  %q\nwant\n  %q", got, testCase.want)
			}
		})
	}
}

func TestSimulateIndexNameEvolution(t *testing.T) {
	current := []indexDefinition{
		currentIndex("k_a", "BTREE", colPart("a")),
		currentIndex("k_b", "BTREE", colPart("b")),
	}

	t.Run("rename onto a living other index refuses", func(t *testing.T) {
		err := simulateIndexNameEvolution(current, []domain.StructureIndex{
			draftIndex("k_a", "k_b", wirePart("a")),
			draftIndex("k_b", "k_b", wirePart("b")),
		})
		if conflictReasonCode(err) != "index_rename_collision" {
			t.Fatalf("err = %v, want index_rename_collision", err)
		}
	})

	t.Run("add onto a living name refuses", func(t *testing.T) {
		err := simulateIndexNameEvolution(current, []domain.StructureIndex{
			draftIndex("k_b", "k_b", wirePart("b")),
			draftIndex("", "k_b", wirePart("a")),
		})
		if conflictReasonCode(err) != "index_name_exists" {
			t.Fatalf("err = %v, want index_name_exists", err)
		}
	})

	// A name the run frees is available again: the whole-grid drop
	// precedes the take in the clause order, and a same-name DROP+ADD
	// is legal for indexes.
	t.Run("add onto a name the whole-grid drop frees passes", func(t *testing.T) {
		err := simulateIndexNameEvolution(current, []domain.StructureIndex{
			draftIndex("k_b", "k_b", wirePart("b")),
			draftIndex("", "k_a", wirePart("a")),
		})
		if err != nil {
			t.Fatalf("err = %v", err)
		}
	})

	t.Run("rename onto a name the whole-grid drop frees passes", func(t *testing.T) {
		err := simulateIndexNameEvolution(current, []domain.StructureIndex{
			draftIndex("k_a", "k_b", wirePart("a")),
		})
		if err != nil {
			t.Fatalf("err = %v", err)
		}
	})

	t.Run("rename onto a name the same draft frees passes", func(t *testing.T) {
		// k_b is being renamed away in the same draft, so k_a may take
		// its name.
		err := simulateIndexNameEvolution(current, []domain.StructureIndex{
			draftIndex("k_a", "k_b", wirePart("a")),
			draftIndex("k_b", "k_c", wirePart("b")),
		})
		if err != nil {
			t.Fatalf("err = %v", err)
		}
	})

	t.Run("untouched draft passes", func(t *testing.T) {
		err := simulateIndexNameEvolution(current, []domain.StructureIndex{
			draftIndex("k_a", "k_a", wirePart("a")),
			draftIndex("k_b", "k_b", wirePart("b")),
		})
		if err != nil {
			t.Fatalf("err = %v", err)
		}
	})
}

func TestAutoIncrementKeyCheck(t *testing.T) {
	currentColumns := []columnDefinition{
		{Name: "id", Type: "int", Extra: "auto_increment"},
		currentColumn("a", "int"),
		currentColumn("b", "int"),
	}
	currentIndexes := []indexDefinition{
		currentIndex("k_a", "BTREE", colPart("a")),
	}

	t.Run("no key anywhere refuses", func(t *testing.T) {
		err := autoIncrementKeyCheck(currentColumns,
			pkPlan{drop: true, members: []string{"a"}},
			currentIndexes,
			[]domain.StructureIndex{draftIndex("k_a", "k_a", wirePart("a"))},
			nil)
		if conflictReasonCode(err) != "pk_auto_increment" {
			t.Fatalf("err = %v, want pk_auto_increment", err)
		}
	})

	t.Run("a secondary key covers it", func(t *testing.T) {
		// k_a staged with the auto_increment column as a part.
		err := autoIncrementKeyCheck(currentColumns,
			pkPlan{drop: true, members: []string{"a"}},
			currentIndexes,
			[]domain.StructureIndex{draftIndex("k_a", "k_a", wirePart("id"))},
			nil)
		if err != nil {
			t.Fatalf("err = %v", err)
		}
	})

	t.Run("staying in the PK passes", func(t *testing.T) {
		err := autoIncrementKeyCheck(currentColumns,
			pkPlan{members: []string{"id"}},
			currentIndexes,
			[]domain.StructureIndex{draftIndex("k_a", "k_a", wirePart("a"))},
			nil)
		if err != nil {
			t.Fatalf("err = %v", err)
		}
	})

	t.Run("an unchanged key still members its members (the nil-draft echo)", func(t *testing.T) {
		// The regression: a key the draft leaves alone plans no key
		// clauses, and its members must still count — the standard
		// auto_increment primary-key table plans clean.
		err := autoIncrementKeyCheck(currentColumns,
			pkPlan{members: []string{"id"}},
			currentIndexes,
			nil, // no index edits
			nil)
		if err != nil {
			t.Fatalf("err = %v", err)
		}
	})
}

func TestPrefixLengthFolds(t *testing.T) {
	if got := prefixLength(sql.NullInt64{}); got != nil {
		t.Errorf("prefixLength(NULL) = %v, want nil", *got)
	}
	if got := prefixLength(sql.NullInt64{Int64: 0, Valid: true}); got != nil {
		t.Errorf("prefixLength(0) = %v, want nil", *got)
	}
	if got := prefixLength(sql.NullInt64{Int64: 10, Valid: true}); got == nil || *got != 10 {
		t.Errorf("prefixLength(10) = %v, want 10", got)
	}
}
