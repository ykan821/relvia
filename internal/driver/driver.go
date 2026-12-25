// Package driver defines the database driver abstraction: dialects are
// isolated behind these interfaces and registered by name.
package driver

import (
	"context"
	"sync"

	"github.com/ykan821/relvia/internal/domain"
)

// Driver connects to a database described by a ConnConfig.
type Driver interface {
	Name() string
	Connect(ctx context.Context, config domain.ConnConfig) (Conn, error)
}

// Conn is an open connection to a database: liveness, metadata, and
// bounded row queries. Implementations are safe for concurrent use
// (the MySQL one wraps a database/sql pool). Cancellation contract: a
// cancelled context must stop the running statement server-side, not
// only on the client; each driver terminates it by its own mechanism
// (the MySQL one: a kill watchdog), and reads that outlive their
// client belong to the query service's lease reaper.
type Conn interface {
	Schemas(ctx context.Context) ([]domain.Schema, error)
	Tables(ctx context.Context, schema string) ([]domain.TableMeta, error)
	Columns(ctx context.Context, schema, table string) ([]domain.ColumnMeta, error)
	TableInfo(ctx context.Context, schema, table string) (domain.TableInfo, error)
	ForeignKeys(ctx context.Context, schema, table string) ([]domain.FK, error)
	// AllForeignKeys lists the foreign keys of the whole instance (every
	// user schema, one round trip) — the unified edge source.
	AllForeignKeys(ctx context.Context) ([]domain.FK, error)
	// TableNames lists every schema's tables and views in one round
	// trip: name and kind only, no statistics (see domain.TableName).
	TableNames(ctx context.Context) ([]domain.TableName, error)
	Query(ctx context.Context, spec domain.QuerySpec) (domain.Result, error)
	// ExecSql runs one free-form read-only statement; schema, when
	// non-empty, is the statement's current database. Results stop at
	// the row cap with Truncated set.
	ExecSql(ctx context.Context, statement, schema string, rowCap int) (domain.Result, error)
	// ApplyChanges commits a change set as one transaction: updates,
	// deletes, and inserts run as parameterized statements in one batch;
	// any statement error rolls the whole set back. Writes are
	// last-write-wins (a zero-match update or delete commits as a no-op).
	ApplyChanges(ctx context.Context, changes domain.ChangeSet) (domain.ApplyResult, error)
	// Export streams every row matching the spec into a local file as
	// csv, json, xlsx or sql under the given encoding options; a
	// failed run removes the partial file. Progress, when non-nil,
	// gains one call per written row (the query service adapts its
	// export-progress registry to it).
	Export(ctx context.Context, spec domain.QuerySpec, format, path string, options domain.ExportOptions, progress func(int64)) (domain.ExportResult, error)
	// ReadStructureSnapshot reads the table's whole current state as the
	// snapshot the client holds — the diff base of every later plan.
	ReadStructureSnapshot(ctx context.Context, schema, table string) (domain.StructureSnapshot, error)
	// PlanStructureChange diffs a structure draft against the snapshot
	// the client loaded and renders the ALTER statements it would run,
	// each with its consequence tier.
	PlanStructureChange(ctx context.Context, snapshot domain.StructureSnapshot, draft domain.StructureDraft) (domain.StructurePlan, error)
	// ApplyStructureChange replans the draft against the same snapshot
	// the reviewed plan came from, verifies the caller's confirmation
	// hash, then executes the statements in order, stopping at the
	// first failure and reporting every statement's outcome (DDL
	// commits implicitly; there is no rollback to offer).
	ApplyStructureChange(ctx context.Context, snapshot domain.StructureSnapshot, draft domain.StructureDraft, confirmHash string) (domain.StructureApplyResult, error)
	Ping(ctx context.Context) error
	Close() error
}

var (
	registryMutex sync.RWMutex
	registry      = map[string]Driver{}
)

// Register makes a driver available under its name. Intended for package
// init functions.
func Register(d Driver) {
	registryMutex.Lock()
	defer registryMutex.Unlock()
	registry[d.Name()] = d
}

// Lookup returns the driver registered under name.
func Lookup(name string) (Driver, error) {
	registryMutex.RLock()
	defer registryMutex.RUnlock()
	d, ok := registry[name]
	if !ok {
		return nil, domain.NewError(domain.ErrCodeDriverUnknown,
			map[string]any{"driver": name}, "")
	}
	return d, nil
}
