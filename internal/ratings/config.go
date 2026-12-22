package ratings

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

const (
	ratingsConfigKey      = "ratings_config"
	ratingsLastSyncKey    = "ratings_last_sync"
	ratingsLastSuccessKey = "ratings_last_success_at"
	imdbETagKey           = "imdb_ratings_etag"
	imdbLastModKey        = "imdb_ratings_last_modified"
	maskedAPIKeyValue     = "••••••••"
)

// RatingsConfig controls external ratings providers configured by the server administrator.
type RatingsConfig struct {
	IMDbEnabled      bool   `json:"imdb_enabled"`
	MDBListAPIKey    string `json:"mdblist_api_key,omitempty"`
	HasMDBListAPIKey bool   `json:"has_mdblist_api_key"`
	MDBListFromEnv   bool   `json:"mdblist_from_env,omitempty"`
}

// UpdateRatingsConfig carries admin updates to the server ratings configuration.
type UpdateRatingsConfig struct {
	IMDbEnabled        bool   `json:"imdb_enabled"`
	MDBListAPIKey      string `json:"mdblist_api_key,omitempty"`
	ClearMDBListAPIKey bool   `json:"clear_mdblist_api_key,omitempty"`
}

// DefaultConfig enables the zero-config IMDb non-commercial dataset by default.
func DefaultConfig() RatingsConfig {
	return RatingsConfig{
		IMDbEnabled: true,
	}
}

// Masked returns a copy of RatingsConfig with the raw MDBList API key removed and HasMDBListAPIKey populated.
func (c RatingsConfig) Masked() RatingsConfig {
	out := c
	out.HasMDBListAPIKey = strings.TrimSpace(out.MDBListAPIKey) != ""
	out.MDBListAPIKey = ""
	return out
}

// AvailableSources returns the rating source keys available to users on this server,
// in canonical display order. Extra MDBList sources (Rotten Tomatoes, Metacritic) are
// only included when an MDBList API key is configured.
func (c RatingsConfig) AvailableSources() []string {
	out := make([]string, 0, 5)
	if c.IMDbEnabled {
		out = append(out, "imdb")
	}
	if strings.TrimSpace(c.MDBListAPIKey) != "" || c.HasMDBListAPIKey {
		out = append(out, "rt_critic", "rt_audience", "metacritic")
	}
	out = append(out, "tmdb")
	return out
}

func (s *Service) loadConfig(ctx context.Context) RatingsConfig {
	cfg := DefaultConfig()
	if s.store != nil {
		if raw, err := s.store.GetSetting(ctx, ratingsConfigKey); err == nil && strings.TrimSpace(raw) != "" {
			_ = json.Unmarshal([]byte(raw), &cfg)
		}
	}
	if s.envMDBListKey != "" {
		cfg.MDBListAPIKey = s.envMDBListKey
		cfg.MDBListFromEnv = true
	}
	cfg.HasMDBListAPIKey = strings.TrimSpace(cfg.MDBListAPIKey) != ""
	return cfg
}

func (s *Service) saveConfig(ctx context.Context, cfg RatingsConfig) error {
	if s.store == nil {
		return errors.New("store unavailable")
	}
	toPersist := RatingsConfig{
		IMDbEnabled:   cfg.IMDbEnabled,
		MDBListAPIKey: strings.TrimSpace(cfg.MDBListAPIKey),
	}
	// Do not persist the env-provided key into SQLite if it came purely from env.
	if cfg.MDBListFromEnv && toPersist.MDBListAPIKey == s.envMDBListKey {
		if raw, err := s.store.GetSetting(ctx, ratingsConfigKey); err == nil && strings.TrimSpace(raw) != "" {
			var prev RatingsConfig
			if json.Unmarshal([]byte(raw), &prev) == nil {
				toPersist.MDBListAPIKey = prev.MDBListAPIKey
			}
		} else {
			toPersist.MDBListAPIKey = ""
		}
	}
	raw, err := json.Marshal(toPersist)
	if err != nil {
		return err
	}
	return s.store.SetSetting(ctx, ratingsConfigKey, string(raw))
}

func (s *Service) loadLastSync(ctx context.Context) *RatingsSyncReport {
	if s.store == nil {
		return nil
	}
	raw, err := s.store.GetSetting(ctx, ratingsLastSyncKey)
	if err != nil || strings.TrimSpace(raw) == "" {
		return nil
	}
	var rep RatingsSyncReport
	if json.Unmarshal([]byte(raw), &rep) != nil {
		return nil
	}
	hideSavedSecrets(&rep)
	return &rep
}

func (s *Service) saveLastSync(ctx context.Context, rep RatingsSyncReport) {
	if s.store == nil {
		return
	}
	if raw, err := json.Marshal(rep); err == nil {
		_ = s.store.SetSetting(ctx, ratingsLastSyncKey, string(raw))
	}
}

func (s *Service) loadLastSuccessAt(ctx context.Context) *time.Time {
	if s.store == nil {
		return nil
	}
	raw, err := s.store.GetSetting(ctx, ratingsLastSuccessKey)
	if err != nil || strings.TrimSpace(raw) == "" {
		return nil
	}
	ts, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(raw))
	if err != nil || ts.IsZero() {
		return nil
	}
	t := ts.UTC()
	return &t
}

func (s *Service) saveLastSuccessAt(ctx context.Context, ts time.Time) {
	if s.store == nil || ts.IsZero() {
		return
	}
	_ = s.store.SetSetting(ctx, ratingsLastSuccessKey, ts.UTC().Format(time.RFC3339Nano))
}
