package mysql

import (
	"context"
	"database/sql"
	"strconv"
	"strings"

	"github.com/ykan821/relvia/internal/domain"
)

// tableOptionsDefinition is the table's option state the diff renders
// against — the snapshot's options. The charset has no column of its
// own: it derives from the collation through the collations catalog.
// No auto-increment counter: it moves with every insert, so the
// snapshot omits it (domain.StructureSnapshot).
type tableOptionsDefinition struct {
	engine    string
	charset   string
	collation string
	rowFormat string
	comment   string
}

// optionPair is the effective charset/collation a rendered clause set
// must validate against (staged, else live). The zero value means no
// charset or collation clause rendered — the live pair stands and is
// valid by construction.
type optionPair struct {
	charset   string
	collation string
}

// tableOptionClauses renders the staged table options as ALTER
// clauses: a nil pointer stages nothing, a staged value equal to the
// base's stages nothing, and the rest render in a fixed order —
// engine, counter, charset, collation, row format, comment — so one
// draft against one table state always renders the same statement.
// An engine or row-format change rebuilds the table; the counter, the
// charset and collation defaults, and the comment are metadata edits.
// The four word options must each be a bare word: the clause list is
// comma-separated, so anything else could smuggle a second clause in
// (the column type's own gate, for the same reason).
//
//nolint:cyclop,funlen // one block per table option
func tableOptionClauses(
	current tableOptionsDefinition,
	draft domain.StructureDraft,
	backslashEscapes bool,
) ([]string, string, optionPair, error) {
	staged := func(value *string) string {
		if value == nil {
			return ""
		}
		return strings.TrimSpace(*value)
	}

	var clauses []string
	tier := domain.StructureTierInstant

	engine := staged(draft.Engine)
	if engine != "" && !strings.EqualFold(engine, current.engine) {
		if !bareOptionWord(engine) {
			return nil, "", optionPair{}, planConflict(domain.StructureReasonTableOptionWordInvalid,
				"the engine is not a bare word: "+engine,
				map[string]any{"field": "engine", "value": engine})
		}
		clauses = append(clauses, "ENGINE="+engine)
		tier = domain.StructureTierRebuild
	}
	if counter := staged(draft.AutoIncrement); counter != "" {
		next, err := strconv.ParseUint(counter, 10, 64)
		if err != nil || next == 0 {
			return nil, "", optionPair{}, planConflict(domain.StructureReasonTableAutoIncrementInvalid,
				"the auto-increment counter is not a positive integer: "+counter,
				map[string]any{"value": counter})
		}
		// No base carries the counter (it moves with every insert), so a
		// staged value always renders: the server sets the counter to
		// exactly what the review showed, clamping to the highest
		// inserted id when rows outrank it.
		clauses = append(clauses, "AUTO_INCREMENT="+strconv.FormatUint(next, 10))
	}
	charsetClause := ""
	charset := staged(draft.Charset)
	if charset != "" && !strings.EqualFold(charset, current.charset) {
		if !bareOptionWord(charset) {
			return nil, "", optionPair{}, planConflict(domain.StructureReasonTableOptionWordInvalid,
				"the charset is not a bare word: "+charset,
				map[string]any{"field": "charset", "value": charset})
		}
		charsetClause = "DEFAULT CHARSET=" + charset
		clauses = append(clauses, charsetClause)
	}
	collationClause := ""
	collation := staged(draft.Collation)
	if collation != "" && !strings.EqualFold(collation, current.collation) {
		if !bareOptionWord(collation) {
			return nil, "", optionPair{}, planConflict(domain.StructureReasonTableOptionWordInvalid,
				"the collation is not a bare word: "+collation,
				map[string]any{"field": "collation", "value": collation})
		}
		collationClause = "COLLATE=" + collation
		clauses = append(clauses, collationClause)
	}
	rowFormat := strings.ToUpper(staged(draft.RowFormat))
	if rowFormat != "" && !strings.EqualFold(rowFormat, current.rowFormat) {
		if !bareOptionWord(rowFormat) {
			return nil, "", optionPair{}, planConflict(domain.StructureReasonTableOptionWordInvalid,
				"the row format is not a bare word: "+rowFormat,
				map[string]any{"field": "row_format", "value": rowFormat})
		}
		clauses = append(clauses, "ROW_FORMAT="+rowFormat)
		tier = domain.StructureTierRebuild
	}
	if draft.TableComment != nil && *draft.TableComment != current.comment {
		clauses = append(clauses, "COMMENT="+quoteString(*draft.TableComment, backslashEscapes))
	}

	// The pair is only judgeable when both clauses render: MySQL
	// fills a lone DEFAULT CHARSET with the charset's own default
	// collation and implies the charset from a lone COLLATE, so
	// either clause alone cannot mismatch. Both explicit and
	// cross-matched is error 1253 — the plan refuses it first with
	// its own words.
	pair := optionPair{}
	if charsetClause != "" && collationClause != "" {
		pair.charset, pair.collation = charset, collation
	}
	return clauses, tier, pair, nil
}

// bareOptionWord gates the word-valued options: letters, digits, and
// underscores only — a comma or a quote in the value would splice a
// second clause into the ALTER (the client never sends SQL, so the
// plan never renders one).
func bareOptionWord(word string) bool {
	for _, symbol := range word {
		if symbol == '_' || symbol >= '0' && symbol <= '9' || symbol >= 'A' && symbol <= 'Z' ||
			symbol >= 'a' && symbol <= 'z' {
			continue
		}
		return false
	}
	return word != ""
}

// tableOptionChanges runs the option classifier and validates the
// rendered pair against the catalog: MySQL would refuse a collation
// that does not belong to the charset at execution; the plan refuses
// it first with its own words. A failed read fails the plan as-is —
// no probing is the standing behavior.
func (conn *Conn) tableOptionChanges(
	ctx context.Context,
	pooled *sql.Conn,
	current tableOptionsDefinition,
	draft domain.StructureDraft,
	backslashEscapes bool,
) ([]string, string, error) {
	clauses, tier, pair, err := tableOptionClauses(current, draft, backslashEscapes)
	if err != nil {
		return nil, "", err
	}
	if pair.charset == "" || pair.collation == "" {
		return clauses, tier, nil
	}
	belongs, err := conn.collationBelongsToCharset(ctx, pooled, pair.collation, pair.charset)
	if err != nil {
		return nil, "", err
	}
	if !belongs {
		return nil, "", planConflict(domain.StructureReasonTableCollationMismatch,
			"the collation does not belong to the charset: "+pair.collation+" / "+pair.charset,
			map[string]any{"collation": pair.collation, "charset": pair.charset})
	}
	return clauses, tier, nil
}

// collationBelongsToCharset reads the catalog's collation-to-charset
// mapping: the pair a plan renders must be one the server accepts.
func (conn *Conn) collationBelongsToCharset(ctx context.Context, pooled *sql.Conn, collation, charset string) (bool, error) {
	var count int
	err := pooled.QueryRowContext(ctx, `
		SELECT COUNT(*)
		FROM information_schema.collations
		WHERE collation_name = ? AND character_set_name = ?`, collation, charset).
		Scan(&count)
	if err != nil {
		return false, conn.wrapQueryError(err)
	}
	return count > 0, nil
}
