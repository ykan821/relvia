package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/ykan821/relvia/internal/domain"
)

// GetSettings loads the portable preferences for ownerLocal. When no readable
// row exists, Exists is false and Settings carries DefaultAppSettings.
func (s *Store) GetSettings(ctx context.Context) (domain.AppSettingsResult, error) {
	var payload string
	err := s.db.QueryRowContext(ctx,
		`SELECT payload FROM user_settings WHERE owner = ?`, ownerLocal).Scan(&payload)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.AppSettingsResult{
			Exists:   false,
			Settings: domain.DefaultAppSettings(),
		}, nil
	}
	if err != nil {
		return domain.AppSettingsResult{}, fmt.Errorf("store: get settings: %w", err)
	}
	return domain.DecodeAppSettings([]byte(payload)), nil
}

// SaveSettings normalizes and upserts the portable preferences for ownerLocal,
// returning the canonical value written to disk.
func (s *Store) SaveSettings(ctx context.Context, settings domain.AppSettings) (domain.AppSettings, error) {
	normalized := domain.NormalizeAppSettings(settings)
	payload, err := json.Marshal(normalized)
	if err != nil {
		return domain.AppSettings{}, fmt.Errorf("store: marshal settings: %w", err)
	}
	now := time.Now().UTC().Format(time.RFC3339)

	_, err = s.db.ExecContext(ctx, `
		INSERT INTO user_settings (owner, payload, updated_at)
		VALUES (?, ?, ?)
		ON CONFLICT(owner) DO UPDATE SET
			payload = excluded.payload,
			updated_at = excluded.updated_at`,
		ownerLocal, string(payload), now)
	if err != nil {
		return domain.AppSettings{}, fmt.Errorf("store: save settings: %w", err)
	}
	return normalized, nil
}
