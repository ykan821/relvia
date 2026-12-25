// Package app is the composition root: it constructs the dependency graph,
// owns the service registry, and manages the application lifecycle.
package app

import (
	"context"
	"fmt"
	"os"
	"path/filepath"

	_ "github.com/ykan821/relvia/internal/driver/mysql" // register the mysql driver

	relviadriver "github.com/ykan821/relvia/internal/driver"
	"github.com/ykan821/relvia/internal/exportdownloads"
	"github.com/ykan821/relvia/internal/secret"
	"github.com/ykan821/relvia/internal/service/cancel"
	"github.com/ykan821/relvia/internal/service/connection"
	"github.com/ykan821/relvia/internal/service/connector"
	"github.com/ykan821/relvia/internal/service/metadata"
	"github.com/ykan821/relvia/internal/service/query"
	"github.com/ykan821/relvia/internal/service/relation"
	"github.com/ykan821/relvia/internal/service/settings"
	"github.com/ykan821/relvia/internal/service/structure"
	"github.com/ykan821/relvia/internal/service/system"
	"github.com/ykan821/relvia/internal/store"
)

// App holds every constructed service for registration by transports.
type App struct {
	System     *system.Service
	Connection *connection.Service
	Metadata   *metadata.Service
	Query      *query.Service
	Relation   *relation.Service
	Settings   *settings.Service
	Structure  *structure.Service

	store   *store.Store
	manager *relviadriver.Manager
}

// New assembles the application. dataDir holds the SQLite database and,
// in the server form, the encrypted secrets file.
func New(dataDir string) (*App, error) {
	storeInstance, err := store.Open(context.Background(), filepath.Join(dataDir, "relvia.db"))
	if err != nil {
		return nil, fmt.Errorf("app: open store: %w", err)
	}
	secrets, err := openSecrets(dataDir)
	if err != nil {
		_ = storeInstance.Close() // cleanup path: the open error is what matters
		return nil, err
	}
	manager := relviadriver.NewManager(trackedConnectionIDs(storeInstance))
	resolver := connector.New(manager, storeInstance, secrets)
	cancels := cancel.New()
	// The temp export dir may hold leftovers from a crashed or
	// restarted predecessor — a fresh process owns none of them.
	exportdownloads.SweepAll()
	return &App{
		System:     system.New(),
		Connection: connection.New(storeInstance, secrets, manager),
		Metadata:   metadata.New(resolver),
		Query:      query.New(resolver, cancels),
		Relation:   relation.New(storeInstance, resolver),
		Settings:   settings.New(storeInstance),
		Structure:  structure.New(resolver, cancels),
		store:      storeInstance,
		manager:    manager,
	}, nil
}

// Close releases resources; callers must log the returned error (WAL flush).
func (application *App) Close() error {
	application.manager.Close()
	return application.store.Close()
}

// DefaultDataDir returns the default data directory: the user config
// directory when the platform provides one, ./data otherwise.
func DefaultDataDir() string {
	if dir, err := os.UserConfigDir(); err == nil {
		return filepath.Join(dir, "relvia")
	}
	return "data"
}

// trackedConnectionIDs adapts the store to the pool's orphan sweep:
// pooled connections whose config row is gone are closed on the next
// reaper tick.
func trackedConnectionIDs(storeInstance *store.Store) relviadriver.Tracker {
	return func(ctx context.Context) (map[string]struct{}, error) {
		configs, err := storeInstance.ListConnections(ctx)
		if err != nil {
			return nil, err
		}
		tracked := make(map[string]struct{}, len(configs))
		for _, config := range configs {
			tracked[config.ID] = struct{}{}
		}
		return tracked, nil
	}
}

// openSecrets picks the credential backend: a master-passphrase file when
// RV_PASSPHRASE is set (server form), the OS keyring otherwise (desktop).
func openSecrets(dataDir string) (secret.Store, error) {
	passphrase := os.Getenv("RV_PASSPHRASE")
	if passphrase == "" {
		return secret.NewKeyringStore("relvia"), nil
	}
	secrets, err := secret.OpenMasterPassword(filepath.Join(dataDir, "secrets.bin"), passphrase)
	if err != nil {
		return nil, fmt.Errorf("app: open secrets: %w", err)
	}
	return secrets, nil
}
