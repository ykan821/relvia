package domain

// CellChange carries one column's new value. Value is any JSON scalar
// or null; the driver binds it as a query parameter — SQL text is never
// assembled on the client.
type CellChange struct {
	Column string `json:"column"`
	Value  any    `json:"value"`
}

// RowUpdate locates one row by its key tuple and the cells to set.
type RowUpdate struct {
	KeyValues []any        `json:"key_values"`
	Sets      []CellChange `json:"sets"`
}

// RowDelete locates one row by its key tuple.
type RowDelete struct {
	KeyValues []any `json:"key_values"`
}

// RowInsert carries one new row's cells; inserts ignore the change
// set's key columns (auto-increment keys are assigned server-side).
type RowInsert struct {
	Values []CellChange `json:"values"`
}

// ChangeSet is the pending edit buffer's wire form: every located row
// keyed by the same columns (v1: the single-column primary key —
// composite-key tables are not editable yet).
type ChangeSet struct {
	Schema     string   `json:"schema"`
	Table      string   `json:"table"`
	KeyColumns []string `json:"key_columns"`
	// BatchID is the client-generated idempotency key: a committed
	// batch replays its stored result instead of executing again (the
	// commit-then-timeout window would otherwise double-apply INSERTs,
	// which carry no natural dedup key the way UPDATE/DELETE do).
	BatchID string      `json:"batch_id,omitempty"`
	Updates []RowUpdate `json:"updates,omitempty"`
	Deletes []RowDelete `json:"deletes,omitempty"`
	Inserts []RowInsert `json:"inserts,omitempty"`
}

// ApplyResult reports a committed change set.
type ApplyResult struct {
	UpdatedRows  int `json:"updated_rows"`
	DeletedRows  int `json:"deleted_rows"`
	InsertedRows int `json:"inserted_rows"`
	// InsertedKeys carries one entry per insert — the server-assigned
	// key where the driver can read it (MySQL auto-increment;
	// JSON-number typed). Zero means the driver could not read a key
	// (a natural-key insert); the client refreshes by query instead.
	InsertedKeys []any `json:"inserted_keys,omitempty"`
	// UpdatedData carries the post-write encoded row per update, aligned
	// with ChangeSet.Updates; nil marks a row that vanished concurrently.
	UpdatedData [][]any `json:"updated_data,omitempty"`
	// InsertedData carries the post-write encoded row per insert, aligned
	// with ChangeSet.Inserts; nil marks an insert whose key could not be
	// resolved for read-back (caller falls back to a page refresh).
	InsertedData [][]any `json:"inserted_data,omitempty"`
}
