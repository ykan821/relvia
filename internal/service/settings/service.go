// Package settings exposes RPC operations for reading and persisting
// portable user preferences.
package settings

import (
	"context"

	"github.com/ykan821/relvia/internal/domain"
	"github.com/ykan821/relvia/internal/store"
)

// Service reads and saves user preferences in the backing store.
type Service struct {
	store *store.Store
}

// New constructs the settings service.
func New(store *store.Store) *Service {
	return &Service{store: store}
}

// Get returns the current owner's stored preferences, or defaults with
// Exists=false when none have been saved yet.
func (service *Service) Get(ctx context.Context) (domain.AppSettingsResult, error) {
	return service.store.GetSettings(ctx)
}

// Save normalizes and persists the given preferences, returning the
// canonical stored value. Missing wire params skip JSON unmarshaling and
// arrive with Version=0; rejecting them prevents zero-value clobbering.
func (service *Service) Save(ctx context.Context, input domain.AppSettings) (domain.AppSettings, error) {
	if input.Version == 0 {
		return domain.AppSettings{}, domain.NewError(domain.ErrCodeRpcBadParams,
			map[string]any{"reason": "settings payload is required"}, "")
	}
	return service.store.SaveSettings(ctx, input)
}
