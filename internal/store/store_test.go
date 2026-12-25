package store

import (
	"context"
	"errors"
	"path/filepath"
	"testing"

	"github.com/ykan821/relvia/internal/domain"
)

func openTestStore(t *testing.T) *Store {
	t.Helper()
	path := filepath.Join(t.TempDir(), "relvia.db")
	store, err := Open(context.Background(), path)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { store.Close() })
	return store
}

func TestConnectionCRUD(t *testing.T) {
	ctx := context.Background()
	store := openTestStore(t)

	config := domain.ConnConfig{
		ID:       "conn-1",
		Name:     "Local MySQL",
		Driver:   "mysql",
		Host:     "127.0.0.1",
		Port:     3306,
		User:     "root",
		Database: "shop",
		Params:   map[string]string{"charset": "utf8mb4"},
	}
	if err := store.SaveConnection(ctx, config); err != nil {
		t.Fatalf("save: %v", err)
	}

	loaded, err := store.GetConnection(ctx, config.ID)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if loaded.Name != config.Name || loaded.Port != config.Port || loaded.Params["charset"] != "utf8mb4" {
		t.Fatalf("roundtrip mismatch: %+v", loaded)
	}

	list, err := store.ListConnections(ctx)
	if err != nil || len(list) != 1 {
		t.Fatalf("list: %v, len=%d", err, len(list))
	}

	// Upsert: same ID updates instead of duplicating.
	config.Name = "Local MySQL 8"
	if err := store.SaveConnection(ctx, config); err != nil {
		t.Fatalf("update: %v", err)
	}
	if list, _ := store.ListConnections(ctx); len(list) != 1 {
		t.Fatalf("upsert duplicated rows: %d", len(list))
	}

	if err := store.DeleteConnectionCascade(ctx, config.ID); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if _, err := store.GetConnection(ctx, config.ID); !isNotFound(t, err) {
		t.Fatalf("expected conn.not_found, got %v", err)
	}
	if err := store.DeleteConnectionCascade(ctx, config.ID); !isNotFound(t, err) {
		t.Fatalf("delete missing should report conn.not_found, got %v", err)
	}

	// An empty result must be an empty slice, not nil: nil marshals to
	// JSON null and breaks array contracts client-side.
	if empty, err := store.ListConnections(ctx); err != nil || empty == nil {
		t.Fatalf("empty list must be non-nil slice: %v, %v", empty, err)
	}
}

// The read-only pin must survive save and load, and a follow-up save
// must be able to clear it — the form round-trips the whole config.
func TestConnectionReadOnlyRoundtrip(t *testing.T) {
	ctx := context.Background()
	store := openTestStore(t)
	config := domain.ConnConfig{
		ID: "conn-ro", Name: "pinned", Driver: "mysql",
		Host: "127.0.0.1", Port: 3306, User: "root", Database: "shop",
		ReadOnly: true,
	}
	if err := store.SaveConnection(ctx, config); err != nil {
		t.Fatalf("save: %v", err)
	}
	loaded, err := store.GetConnection(ctx, config.ID)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if !loaded.ReadOnly {
		t.Fatal("read-only pin lost on load")
	}

	// Stored as the integer the migration declares.
	var raw int
	if err := store.db.QueryRowContext(ctx,
		`SELECT readonly FROM connections WHERE id = ?`, config.ID).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	if raw != 1 {
		t.Fatalf("readonly stored as %d, want 1", raw)
	}

	config.ReadOnly = false
	if err := store.SaveConnection(ctx, config); err != nil {
		t.Fatalf("update: %v", err)
	}
	if reloaded, _ := store.GetConnection(ctx, config.ID); reloaded.ReadOnly {
		t.Fatal("upsert did not clear the read-only pin")
	}
}

func TestConnectionNilParamsAndTimestamps(t *testing.T) {
	ctx := context.Background()
	store := openTestStore(t)
	config := domain.ConnConfig{
		ID: "conn-ts", Name: "first", Driver: "mysql",
		Host: "127.0.0.1", Port: 3306, User: "root", Database: "shop",
		// Params deliberately nil.
	}
	if err := store.SaveConnection(ctx, config); err != nil {
		t.Fatalf("save: %v", err)
	}

	// Nil params must persist as {} (not the string "null").
	var stored string
	if err := store.db.QueryRowContext(ctx,
		`SELECT params FROM connections WHERE id = ?`, config.ID).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if stored != "{}" {
		t.Fatalf("params stored as %q, want {}", stored)
	}

	var createdAt string
	if err := store.db.QueryRowContext(ctx,
		`SELECT created_at FROM connections WHERE id = ?`, config.ID).Scan(&createdAt); err != nil {
		t.Fatal(err)
	}

	// Upsert keeps created_at and refreshes updated_at.
	config.Name = "second"
	if err := store.SaveConnection(ctx, config); err != nil {
		t.Fatalf("update: %v", err)
	}
	var createdAtAgain, updatedAt string
	if err := store.db.QueryRowContext(ctx,
		`SELECT created_at, updated_at FROM connections WHERE id = ?`, config.ID).
		Scan(&createdAtAgain, &updatedAt); err != nil {
		t.Fatal(err)
	}
	if createdAtAgain != createdAt {
		t.Fatalf("upsert changed created_at: %q -> %q", createdAt, createdAtAgain)
	}
	if updatedAt < createdAt {
		t.Fatalf("updated_at %q older than created_at %q", updatedAt, createdAt)
	}
}

func TestMigrationsIdempotent(t *testing.T) {
	path := filepath.Join(t.TempDir(), "relvia.db")
	ctx := context.Background()

	first, err := Open(ctx, path)
	if err != nil {
		t.Fatalf("first open: %v", err)
	}
	first.Close()

	second, err := Open(ctx, path)
	if err != nil {
		t.Fatalf("second open: %v", err)
	}
	defer second.Close()

	var version int
	if err := second.db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
		t.Fatalf("read version: %v", err)
	}
	if version != len(migrations) {
		t.Fatalf("schema version = %d, want %d", version, len(migrations))
	}
}

func TestUserSettingsPersistenceAndCorruptRecovery(t *testing.T) {
	ctx := context.Background()
	store := openTestStore(t)

	initial, err := store.GetSettings(ctx)
	if err != nil {
		t.Fatalf("initial get: %v", err)
	}
	if initial.Exists {
		t.Fatal("fresh store must report Exists=false")
	}

	custom := domain.DefaultAppSettings()
	custom.Locale = "zh"
	custom.Theme = "dark"
	custom.GridLine = 0
	custom.HeaderTypes = false
	batch := 250
	custom.ExportOptions = &domain.ExportOptionsSettings{
		Format:    "sql",
		BatchRows: &batch,
		DDL:       true,
	}

	saved, err := store.SaveSettings(ctx, custom)
	if err != nil {
		t.Fatalf("save settings: %v", err)
	}
	loaded, err := store.GetSettings(ctx)
	if err != nil {
		t.Fatalf("get settings: %v", err)
	}
	if !loaded.Exists {
		t.Fatal("saved settings must report Exists=true")
	}
	if loaded.Settings.Locale != "zh" || loaded.Settings.Theme != "dark" ||
		loaded.Settings.GridLine != 0 || loaded.Settings.HeaderTypes ||
		loaded.Settings.ExportOptions == nil || *loaded.Settings.ExportOptions.BatchRows != 250 {
		t.Fatalf("roundtrip mismatch: got %+v, saved %+v", loaded.Settings, saved)
	}

	// Upsert keeps a single row for ownerLocal.
	custom.Theme = "light"
	if _, err := store.SaveSettings(ctx, custom); err != nil {
		t.Fatalf("update settings: %v", err)
	}
	var count int
	if err := store.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM user_settings`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("upsert duplicated user_settings rows: %d", count)
	}

	// A corrupted payload in SQLite must degrade to defaults instead of
	// failing startup reads.
	if _, err := store.db.ExecContext(ctx, `UPDATE user_settings SET payload = '{broken' WHERE owner = ?`, ownerLocal); err != nil {
		t.Fatal(err)
	}
	recovered, err := store.GetSettings(ctx)
	if err != nil {
		t.Fatalf("corrupt payload must not fail GetSettings: %v", err)
	}
	if recovered.Exists || recovered.Settings.Theme != "system" || recovered.Settings.PageSize != domain.MaxPageLimit {
		t.Fatalf("corrupt payload recovery mismatch: %+v", recovered)
	}
}

func isNotFound(t *testing.T, err error) bool {
	t.Helper()
	var coded *domain.Error
	return errors.As(err, &coded) && coded.Code == domain.ErrCodeConnNotFound
}
