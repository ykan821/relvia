// Package store persists local data in a single SQLite file (pure-Go
// driver, no CGO). Schema changes go through sequential migrations.
package store

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"

	_ "modernc.org/sqlite"
)

// Store owns the SQLite handle; all local data access goes through it.
type Store struct {
	db *sql.DB
}

// Open opens (creating if needed) and migrates the database at path.
func Open(ctx context.Context, path string) (*Store, error) {
	// A missing parent directory would surface as a bare open error.
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, fmt.Errorf("store: create data directory: %w", err)
	}
	// Pragmas travel in the DSN so every pooled connection gets them;
	// executing PRAGMA statements would only affect one connection, and
	// busy_timeout / foreign_keys are per-connection settings.
	dsn := "file:" + filepath.ToSlash(path) +
		"?_pragma=busy_timeout(5000)" +
		"&_pragma=foreign_keys(1)" +
		"&_pragma=journal_mode(WAL)"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("store: open: %w", err)
	}
	if err := migrate(ctx, db); err != nil {
		_ = db.Close() // cleanup path: the migrate error is what matters
		return nil, err
	}
	return &Store{db: db}, nil
}

// Close releases the database handle.
func (s *Store) Close() error { return s.db.Close() }

// migrations are applied in order; PRAGMA user_version tracks progress.
// Append-only: a step that shipped must never be edited.
var migrations = []string{
	// 1: connections. The password is deliberately absent — it lives in
	// the secret store keyed by connection ID. "owner" reserves the
	// multi-user evolution (constant 'local' for now).
	`CREATE TABLE connections (
		id         TEXT PRIMARY KEY,
		owner      TEXT NOT NULL DEFAULT 'local',
		name       TEXT NOT NULL,
		driver     TEXT NOT NULL,
		host       TEXT NOT NULL,
		port       INTEGER NOT NULL,
		user       TEXT NOT NULL,
		database   TEXT NOT NULL,
		params     TEXT NOT NULL DEFAULT '{}',
		created_at TEXT NOT NULL,
		updated_at TEXT NOT NULL
	)`,
	// 2: manual relations (column-level edges within one schema).
	// v1 constraint: from_schema = to_schema (enforced at the service layer).
	// The coordinate system uses structural identifiers only — physical
	// addresses never appear here (D15).
	`CREATE TABLE relations (
		id            TEXT PRIMARY KEY,
		owner         TEXT NOT NULL DEFAULT 'local',
		connection_id TEXT NOT NULL,
		from_schema   TEXT NOT NULL,
		from_table    TEXT NOT NULL,
		from_column   TEXT NOT NULL,
		to_schema     TEXT NOT NULL,
		to_table      TEXT NOT NULL,
		to_column     TEXT NOT NULL,
		type          TEXT NOT NULL DEFAULT '1:N',
		name          TEXT NOT NULL DEFAULT '',
		note          TEXT NOT NULL DEFAULT '',
		created_at    TEXT NOT NULL,
		updated_at    TEXT NOT NULL
	)`,
	// 3: ER canvas layout per connection+schema (card positions JSON).
	`CREATE TABLE relation_layouts (
		connection_id TEXT NOT NULL,
		schema        TEXT NOT NULL,
		positions     TEXT NOT NULL DEFAULT '{}',
		PRIMARY KEY (connection_id, schema)
	)`,
	// 4: relations carry a connection and a cardinality per endpoint —
	// cross-schema/cross-instance edges, undirected semantics (from/to
	// is storage order; the cards carry the cardinality). Existing rows
	// keep their connection on both sides; the cards are backfilled from
	// the old type convention (from = many side in "1:N").
	`ALTER TABLE relations RENAME COLUMN connection_id TO from_connection_id`,
	`ALTER TABLE relations ADD COLUMN to_connection_id TEXT NOT NULL DEFAULT ''`,
	`UPDATE relations SET to_connection_id = from_connection_id`,
	`ALTER TABLE relations ADD COLUMN from_card TEXT NOT NULL DEFAULT '1'`,
	`ALTER TABLE relations ADD COLUMN to_card TEXT NOT NULL DEFAULT '1'`,
	`UPDATE relations SET from_card = 'N' WHERE type IN ('1:N', 'N:N')`,
	`UPDATE relations SET to_card = 'N' WHERE type = 'N:N'`,
	// 5: connections carry an explicit read-only pin (the user's choice
	// at save time; existing rows stay read-write).
	`ALTER TABLE connections ADD COLUMN readonly INTEGER NOT NULL DEFAULT 0`,
	// 6: per-owner portable user preferences stored as a versioned JSON
	// payload. "owner" reserves multi-user isolation without modelling
	// users yet (constant 'local' for now).
	`CREATE TABLE user_settings (
		owner      TEXT PRIMARY KEY,
		payload    TEXT NOT NULL DEFAULT '{}',
		updated_at TEXT NOT NULL
	)`,
}

func migrate(ctx context.Context, db *sql.DB) error {
	var version int
	if err := db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
		return fmt.Errorf("store: read schema version: %w", err)
	}
	for step := version; step < len(migrations); step++ {
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			return fmt.Errorf("store: begin migration: %w", err)
		}
		if _, err := tx.ExecContext(ctx, migrations[step]); err != nil {
			tx.Rollback()
			return fmt.Errorf("store: migration %d: %w", step+1, err)
		}
		if _, err := tx.ExecContext(ctx, fmt.Sprintf("PRAGMA user_version=%d", step+1)); err != nil {
			tx.Rollback()
			return fmt.Errorf("store: set schema version: %w", err)
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("store: commit migration: %w", err)
		}
	}
	return nil
}
