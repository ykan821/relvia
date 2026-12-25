package domain

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
)

// Statement kinds of a structure plan (the display wording).
const (
	StructureKindAdd    = "add"
	StructureKindDrop   = "drop"
	StructureKindModify = "modify"
	StructureKindRename = "rename"
)

// Consequence tiers of one planned statement: metadata-only work,
// a table rebuild, or a change that can lose data.
const (
	StructureTierInstant  = "instant"
	StructureTierRebuild  = "rebuild"
	StructureTierDataLoss = "data_loss"
)

// StructureColumn is one column of a structure draft: the six edited
// attributes plus Origin, the current column name this row edits (""
// means a new column; a rename is Name differing from a non-empty
// Origin).
type StructureColumn struct {
	Origin string `json:"origin"`
	Name   string `json:"name"`
	Type   string `json:"type"`
	// Nullable on the wire means the draft's raw flag; a primary-key
	// member renders NOT NULL regardless (the server's own rule).
	Nullable bool `json:"nullable"`
	// Default follows the wire's three-state convention: nil = no
	// clause, "NULL" = DEFAULT NULL (identical to nil on a nullable
	// column — older servers report the explicit spelling), "" =
	// DEFAULT ''.
	Default *string `json:"default,omitempty"`
	Comment string  `json:"comment"`
	// Primary marks the row as a member of the draft's primary key:
	// the key's member order follows the draft's PrimaryColumns,
	// falling back to the marked rows' draft order. Current key membership
	// resolves through the claiming rows (a rename carries the key
	// with the column); equal keys plan no key clauses.
	Primary bool `json:"primary,omitempty"`
	// AutoIncrement stages the AUTO_INCREMENT attribute in the wire's
	// three-state form: "" = untouched (carry the current attribute),
	// "on" = stage it on, "off" = stage it off. Only the integer
	// families accept it, and the column must belong to a key while it
	// carries the attribute (the 1075 refusal).
	AutoIncrement string `json:"auto_increment,omitempty"`
	// OnUpdate stages the ON UPDATE clause in the wire's three-state
	// form: "" = untouched (carry the current clause), "none" = stage it
	// off (the clause drops), anything else = the expression verbatim
	// ("CURRENT_TIMESTAMP" is the spelled case; a precision variant
	// carries its own parentheses). The timestamp/datetime families
	// only — the server refuses the rest.
	OnUpdate string `json:"on_update,omitempty"`
	// Charset/Collation stage the column's character set: both empty =
	// untouched (carry the current pair, or none on a non-character
	// type). A charset without its collation stages the charset alone
	// (the server picks its default collation); a collation always
	// goes with its charset.
	Charset   string `json:"charset,omitempty"`
	Collation string `json:"collation,omitempty"`
	// Invisible stages the INVISIBLE attribute in the same three-state
	// form as auto_increment.
	Invisible string `json:"invisible,omitempty"`
}

// StructureIndexPart is one key part of a draft index: either a
// column reference (Column non-empty, optional prefix length and
// direction) or a functional expression (Expression verbatim, the
// server's own spelling).
type StructureIndexPart struct {
	Column string `json:"column,omitempty"`
	// Prefix is the key-part length: 0 = the whole column.
	Prefix     int    `json:"prefix,omitempty"`
	Desc       bool   `json:"desc,omitempty"`
	Expression string `json:"expression,omitempty"`
}

// StructureIndex is one row of the draft's index grid, secondary
// indexes only: PRIMARY is the columns grid's key marks, never a row
// here. Origin is the current index name this row edits ("" means a new
// index; a rename is Name differing from a non-empty Origin).
type StructureIndex struct {
	Origin string `json:"origin"`
	Name   string `json:"name"`
	// Kind stages the index type in the wire's three-state form:
	// "" = untouched (carry the current kind), "btree"/"hash"/"fulltext"/
	// "spatial" = staged.
	Kind string `json:"kind,omitempty"`
	// Unique is a pointer because both values are real edits: nil =
	// untouched (carry the current flag), true/false staged. A flipped
	// unique is a definition change.
	Unique *bool `json:"unique,omitempty"`
	// Parts stages the key list: absent (nil) = untouched (carry the
	// current parts); present (empty included) = the staged target set —
	// empty is refused (an index needs at least one key part).
	Parts []StructureIndexPart `json:"parts"`
	// Invisible stages the INVISIBLE attribute in the same three-state
	// form as the column's.
	Invisible string `json:"invisible,omitempty"`
	// Comment stages the index comment: nil = untouched, non-nil = the
	// staged value ("" clears it — the pointer form, the column
	// Default's shape).
	Comment *string `json:"comment,omitempty"`
}

// StructureForeignKey is one row of the draft's foreign keys section:
// the constraint-level aggregate (columns + reference + actions).
// Origin is the current constraint name this row edits ("" means a new
// constraint; a rename is Name differing from a non-empty Origin).
type StructureForeignKey struct {
	Origin string `json:"origin"`
	Name   string `json:"name"`
	// Columns is the referencing column list in key order.
	Columns []string `json:"columns"`
	// RefTable names the referenced table in the same schema; a
	// cross-schema reference is refused at plan time.
	RefTable   string   `json:"ref_table"`
	RefColumns []string `json:"ref_columns"`
	// OnUpdate/OnDelete stage the referential actions in the three-state
	// form: "" = untouched (carry the current value), else one of restrict /
	// cascade / set null / no action.
	OnUpdate string `json:"on_update,omitempty"`
	OnDelete string `json:"on_delete,omitempty"`
}

// StructureCheck is one row of the draft's checks section: the bare
// condition plus the enforced flag. Origin is the current constraint
// name this row edits ("" means a new check; a rename is Name
// differing from a non-empty Origin — MySQL has no rename, so the
// server renders a drop and a re-add).
type StructureCheck struct {
	Origin string `json:"origin"`
	Name   string `json:"name"`
	// Expression is the bare condition verbatim; the rendered clause
	// wraps it in parentheses.
	Expression string `json:"expression"`
	// Enforced is a pointer because both values are real edits: nil =
	// untouched (carry the current flag), true/false staged. A flipped
	// enforced is a definition change (the StructureIndex.Unique
	// shape).
	Enforced *bool `json:"enforced,omitempty"`
}

// StructureTrigger is one row of the draft's triggers section. Origin
// is the current trigger name this row edits ("" means a new trigger; a
// rename is Name differing from a non-empty Origin — MySQL has no
// rename or in-place rewrite, so the server renders a drop and a
// re-create). Timing is BEFORE/AFTER, Event is INSERT/UPDATE/DELETE,
// and Body is the trigger body verbatim.
type StructureTrigger struct {
	Origin string `json:"origin"`
	Name   string `json:"name"`
	Timing string `json:"timing"`
	Event  string `json:"event"`
	// Body is opaque text: the rendered CREATE carries it verbatim and
	// no column gate looks inside it.
	Body string `json:"body"`
}

// StructureDraft carries a whole-table draft against one current table:
// the column rows, the index rows, plus the table-level options when
// the draft edits them (nil = untouched). The client never sends SQL;
// the server re-reads the current table and renders the statements
// itself.
type StructureDraft struct {
	TableComment *string `json:"table_comment,omitempty"`
	// Engine, Charset, Collation, RowFormat, and AutoIncrement stage the
	// table-level options in the same three-state shape: nil = untouched,
	// a non-nil pointer = the staged value (an empty string stages
	// nothing — unlike the comment, an option has no empty state to
	// clear to). AutoIncrement rides a string because the counter is a
	// BIGINT UNSIGNED, past JSON number precision.
	Engine        *string           `json:"engine,omitempty"`
	Charset       *string           `json:"charset,omitempty"`
	Collation     *string           `json:"collation,omitempty"`
	RowFormat     *string           `json:"row_format,omitempty"`
	AutoIncrement *string           `json:"auto_increment,omitempty"`
	Columns       []StructureColumn `json:"columns"`
	// PrimaryColumns is the intended primary key's member order (final
	// names). The server renders the key in this order when it carries
	// every primary-marked column; a missing, stale, or partial list
	// falls back to the marked rows' draft order.
	PrimaryColumns []string `json:"primary_columns,omitempty"`
	// Indexes is additive. Absent (nil) = no index edits; a non-nil
	// slice is the target set — a current index it never claims is
	// dropped (whole-grid semantics, guarded by the plan review).
	Indexes []StructureIndex `json:"indexes"`
	// ForeignKeys is additive in the same shape: absent (nil) = no
	// foreign key edits; a non-nil slice is the target set — a current
	// constraint it never claims is dropped.
	ForeignKeys []StructureForeignKey `json:"foreign_keys,omitempty"`
	// Checks is additive in the same shape: absent (nil) = no check
	// edits; a non-nil slice is the target set — a current constraint it
	// never claims is dropped.
	Checks []StructureCheck `json:"checks,omitempty"`
	// Triggers is additive in the same shape: absent (nil) = no trigger
	// edits; a non-nil slice is the target set — a current trigger it
	// never claims is dropped. Trigger edits render standalone DROP /
	// CREATE statements after the ALTER, not ALTER clauses.
	Triggers []StructureTrigger `json:"triggers,omitempty"`
}

// StructureStatement is one ALTER of a plan: the rendered SQL, its
// statement kind, the column it edits (display name), and its tier.
type StructureStatement struct {
	Kind   string `json:"kind"`
	Column string `json:"column"`
	Sql    string `json:"sql"`
	Tier   string `json:"tier"`
}

// StructurePlan is the review surface of one draft: every statement in
// execution order, the worst tier among them, and the confirmation
// hash apply must echo back.
type StructurePlan struct {
	Statements  []StructureStatement `json:"statements"`
	WorstTier   string               `json:"worst_tier"`
	ConfirmHash string               `json:"confirm_hash"`
}

// ConfirmHash derives a plan's confirmation token: one SHA-256 over
// the statements' SQL in execution order, length-prefixed so embedded
// newlines or special characters cannot collide across statement
// boundaries. Apply replans and compares — a current table that changed
// underneath the review yields a different hash and the apply refuses.
func ConfirmHash(statements []string) string {
	hasher := sha256.New()
	var lengthBuf [8]byte
	binary.BigEndian.PutUint64(lengthBuf[:], uint64(len(statements)))
	hasher.Write(lengthBuf[:])
	for _, statement := range statements {
		binary.BigEndian.PutUint64(lengthBuf[:], uint64(len(statement)))
		hasher.Write(lengthBuf[:])
		hasher.Write([]byte(statement))
	}
	return hex.EncodeToString(hasher.Sum(nil))
}

// Statement outcomes of a structure apply.
const (
	StructureStatusApplied = "applied"
	StructureStatusFailed  = "failed"
	StructureStatusSkipped = "skipped"
)

// StructureStatementStatus reports one statement's outcome; a failed
// statement carries the coded error shape the edit channel uses.
type StructureStatementStatus struct {
	Index  int    `json:"index"`
	Status string `json:"status"`
	Error  *Error `json:"error,omitempty"`
}

// StructureApplyResult reports a run that stopped on purpose (failure
// or clean end): every statement's status, applied count first. DDL
// commits implicitly — applied statements stay applied regardless of
// what later statements did; transport-level failures (cancellation
// among them) surface as errors instead, with the current table as the
// only record of how far the run reached.
type StructureApplyResult struct {
	Statuses []StructureStatementStatus `json:"statuses"`
	Applied  int                        `json:"applied"`
}
