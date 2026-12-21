package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

// ArtworkConfigSettingKey is the server_settings key storing ArtworkConfig JSON.
const ArtworkConfigSettingKey = "artwork_config"

// ArtworkConfig holds server-wide artwork download preferences.
// FullResBackdrops is OFF by default: scans record 1280px TMDB backdrop paths and
// high-DPI views lazily upgrade individual backdrops in the background. When enabled,
// scans and refreshes download original-resolution TMDB backdrops up front.
type ArtworkConfig struct {
	FullResBackdrops bool `json:"full_res_backdrops"`
}

// DefaultArtworkConfig returns the default artwork configuration (full-res downloads off).
func DefaultArtworkConfig() ArtworkConfig {
	return ArtworkConfig{
		FullResBackdrops: false,
	}
}

// GetArtworkConfig loads the persisted ArtworkConfig from server_settings,
// falling back to DefaultArtworkConfig if unset or malformed.
func (s *Store) GetArtworkConfig(ctx context.Context) (ArtworkConfig, error) {
	cfg := DefaultArtworkConfig()
	if s == nil {
		return cfg, nil
	}
	raw, err := s.GetSetting(ctx, ArtworkConfigSettingKey)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			return cfg, nil
		}
		return cfg, err
	}
	if strings.TrimSpace(raw) == "" {
		return cfg, nil
	}
	if err := json.Unmarshal([]byte(raw), &cfg); err != nil {
		return DefaultArtworkConfig(), nil
	}
	return cfg, nil
}

// SaveArtworkConfig persists ArtworkConfig into server_settings.
func (s *Store) SaveArtworkConfig(ctx context.Context, cfg ArtworkConfig) error {
	if s == nil {
		return nil
	}
	b, err := json.Marshal(cfg)
	if err != nil {
		return fmt.Errorf("marshal artwork config: %w", err)
	}
	return s.SetSetting(ctx, ArtworkConfigSettingKey, string(b))
}

// ListTitleBackdropPaths returns the deduplicated set of backdrop file paths across
// library titles that display full-bleed backdrops:
//   - Movies (and any other non-episode media items)
//   - Collections
//   - Series (one hero backdrop per series: the locked series_overrides backdrop when
//     present, otherwise the first episode's backdrop matching SeriesDetail order)
//
// Individual non-hero episode stills are intentionally excluded.
func (s *Store) ListTitleBackdropPaths(ctx context.Context) ([]string, error) {
	if s == nil {
		return nil, nil
	}
	rows, err := s.reader.QueryContext(ctx, `
		WITH series_first_ep AS (
			SELECT library_id, series_title, backdrop_path,
			       ROW_NUMBER() OVER (
			           PARTITION BY library_id, lower(series_title)
			           ORDER BY COALESCE(season_number, 1) ASC,
			                    COALESCE(episode_number, absolute_episode_number, 0) ASC,
			                    sort_title COLLATE NOCASE ASC,
			                    id ASC
			       ) AS rn
			FROM media_items
			WHERE kind = 'episode' AND backdrop_path != ''
		)
		SELECT DISTINCT backdrop_path FROM (
			SELECT backdrop_path
			FROM media_items
			WHERE kind != 'episode' AND backdrop_path != ''
			UNION
			SELECT backdrop_path
			FROM collections
			WHERE backdrop_path != ''
			UNION
			SELECT backdrop_path
			FROM series_overrides
			WHERE instr(COALESCE(locked_fields, ''), '"backdrop"') > 0 AND backdrop_path != ''
			UNION
			SELECT s.backdrop_path
			FROM series_first_ep s
			LEFT JOIN series_overrides o
			  ON o.library_id = s.library_id AND o.series_title = s.series_title COLLATE NOCASE
			WHERE s.rn = 1
			  AND NOT (o.id IS NOT NULL AND instr(COALESCE(o.locked_fields, ''), '"backdrop"') > 0 AND o.backdrop_path != '')
		)
		ORDER BY backdrop_path ASC`)
	if err != nil {
		return nil, fmt.Errorf("list title backdrop paths: %w", err)
	}
	defer rows.Close()

	var paths []string
	for rows.Next() {
		var p string
		if err := rows.Scan(&p); err != nil {
			return nil, fmt.Errorf("scan title backdrop path: %w", err)
		}
		if trimmed := strings.TrimSpace(p); trimmed != "" {
			paths = append(paths, trimmed)
		}
	}
	return paths, rows.Err()
}

// ListLibrarySeriesBackdropPaths returns the deduplicated hero backdrop paths for all
// TV/anime series in a single library (locked series_overrides backdrop if set, else
// each series' first episode backdrop).
func (s *Store) ListLibrarySeriesBackdropPaths(ctx context.Context, libraryID string) ([]string, error) {
	if s == nil || libraryID == "" {
		return nil, nil
	}
	rows, err := s.reader.QueryContext(ctx, `
		WITH series_first_ep AS (
			SELECT library_id, series_title, backdrop_path,
			       ROW_NUMBER() OVER (
			           PARTITION BY library_id, lower(series_title)
			           ORDER BY COALESCE(season_number, 1) ASC,
			                    COALESCE(episode_number, absolute_episode_number, 0) ASC,
			                    sort_title COLLATE NOCASE ASC,
			                    id ASC
			       ) AS rn
			FROM media_items
			WHERE library_id = ? AND kind = 'episode' AND backdrop_path != ''
		)
		SELECT DISTINCT backdrop_path FROM (
			SELECT backdrop_path
			FROM series_overrides
			WHERE library_id = ? AND instr(COALESCE(locked_fields, ''), '"backdrop"') > 0 AND backdrop_path != ''
			UNION
			SELECT s.backdrop_path
			FROM series_first_ep s
			LEFT JOIN series_overrides o
			  ON o.library_id = s.library_id AND o.series_title = s.series_title COLLATE NOCASE
			WHERE s.rn = 1
			  AND NOT (o.id IS NOT NULL AND instr(COALESCE(o.locked_fields, ''), '"backdrop"') > 0 AND o.backdrop_path != '')
		)
		ORDER BY backdrop_path ASC`, libraryID, libraryID)
	if err != nil {
		return nil, fmt.Errorf("list library series backdrop paths: %w", err)
	}
	defer rows.Close()

	var paths []string
	for rows.Next() {
		var p string
		if err := rows.Scan(&p); err != nil {
			return nil, fmt.Errorf("scan library series backdrop path: %w", err)
		}
		if trimmed := strings.TrimSpace(p); trimmed != "" {
			paths = append(paths, trimmed)
		}
	}
	return paths, rows.Err()
}
