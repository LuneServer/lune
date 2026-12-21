package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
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
//   - Active series (one hero backdrop per series: the attached locked series_overrides
//     backdrop when present, otherwise the first episode's backdrop matching SeriesDetail order)
//
// Individual non-hero episode stills and detached/orphaned series_overrides are excluded.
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
			SELECT o.backdrop_path
			FROM series_overrides o
			WHERE o.series_title IS NOT NULL
			  AND o.series_title != ''
			  AND instr(COALESCE(o.locked_fields, ''), '"backdrop"') > 0
			  AND o.backdrop_path != ''
			  AND EXISTS (
			      SELECT 1 FROM media_items m
			      WHERE m.library_id = o.library_id
			        AND m.kind = 'episode'
			        AND m.series_title = o.series_title COLLATE NOCASE
			  )
			UNION
			SELECT s.backdrop_path
			FROM series_first_ep s
			LEFT JOIN series_overrides o
			  ON o.library_id = s.library_id
			 AND o.series_title IS NOT NULL
			 AND o.series_title != ''
			 AND o.series_title = s.series_title COLLATE NOCASE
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

// GetSeriesHeroBackdropPath returns the single hero backdrop path for one active series
// in libraryID: its locked attached series_overrides backdrop if set, else its first
// episode's backdrop matching SeriesDetail order. Returns "" when the series has no
// active episodes or no backdrop.
func (s *Store) GetSeriesHeroBackdropPath(ctx context.Context, libraryID, seriesTitle string) (string, error) {
	if s == nil || libraryID == "" || strings.TrimSpace(seriesTitle) == "" {
		return "", nil
	}
	var lockedPath string
	err := s.reader.QueryRowContext(ctx, `
		SELECT o.backdrop_path
		FROM series_overrides o
		WHERE o.library_id = ?
		  AND o.series_title IS NOT NULL
		  AND o.series_title != ''
		  AND o.series_title = ? COLLATE NOCASE
		  AND instr(COALESCE(o.locked_fields, ''), '"backdrop"') > 0
		  AND o.backdrop_path != ''
		  AND EXISTS (
		      SELECT 1 FROM media_items m
		      WHERE m.library_id = o.library_id
		        AND m.kind = 'episode'
		        AND m.series_title = o.series_title COLLATE NOCASE
		  )
		LIMIT 1`, libraryID, seriesTitle).Scan(&lockedPath)
	if err == nil && strings.TrimSpace(lockedPath) != "" {
		return strings.TrimSpace(lockedPath), nil
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", fmt.Errorf("get series override backdrop: %w", err)
	}

	var epPath string
	err = s.reader.QueryRowContext(ctx, `
		SELECT backdrop_path
		FROM media_items
		WHERE library_id = ?
		  AND kind = 'episode'
		  AND series_title = ? COLLATE NOCASE
		  AND backdrop_path != ''
		ORDER BY COALESCE(season_number, 1) ASC,
		         COALESCE(episode_number, absolute_episode_number, 0) ASC,
		         sort_title COLLATE NOCASE ASC,
		         id ASC
		LIMIT 1`, libraryID, seriesTitle).Scan(&epPath)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return "", nil
		}
		return "", fmt.Errorf("get series hero episode backdrop: %w", err)
	}
	return strings.TrimSpace(epPath), nil
}

// ListSeriesHeroBackdropPathsForItems returns the deduplicated hero backdrop paths for
// ONLY the distinct series touched by itemIDs in libraryID. Used after a scan (post-
// CanonicalizeSeriesTitles) so newly scanned episodes never trigger hero downloads for
// untouched series in the same library.
func (s *Store) ListSeriesHeroBackdropPathsForItems(ctx context.Context, libraryID string, itemIDs []string) ([]string, error) {
	if s == nil || libraryID == "" || len(itemIDs) == 0 {
		return nil, nil
	}
	const chunkSize = 400
	seenTitles := make(map[string]struct{})
	var titles []string
	for start := 0; start < len(itemIDs); start += chunkSize {
		end := min(start+chunkSize, len(itemIDs))
		chunk := itemIDs[start:end]
		placeholders := make([]string, len(chunk))
		args := make([]any, 0, len(chunk)+1)
		args = append(args, libraryID)
		for i, id := range chunk {
			placeholders[i] = "?"
			args = append(args, id)
		}
		rows, err := s.reader.QueryContext(ctx, `
			SELECT DISTINCT series_title
			FROM media_items
			WHERE library_id = ?
			  AND kind = 'episode'
			  AND series_title != ''
			  AND id IN (`+strings.Join(placeholders, ",")+`)`, args...)
		if err != nil {
			return nil, fmt.Errorf("list touched series titles: %w", err)
		}
		for rows.Next() {
			var title string
			if err := rows.Scan(&title); err != nil {
				_ = rows.Close()
				return nil, fmt.Errorf("scan touched series title: %w", err)
			}
			key := strings.ToLower(strings.TrimSpace(title))
			if key == "" {
				continue
			}
			if _, ok := seenTitles[key]; !ok {
				seenTitles[key] = struct{}{}
				titles = append(titles, title)
			}
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return nil, err
		}
		_ = rows.Close()
	}

	seenPaths := make(map[string]struct{}, len(titles))
	var out []string
	for _, title := range titles {
		p, err := s.GetSeriesHeroBackdropPath(ctx, libraryID, title)
		if err != nil {
			return nil, err
		}
		if p == "" {
			continue
		}
		if _, dup := seenPaths[p]; !dup {
			seenPaths[p] = struct{}{}
			out = append(out, p)
		}
	}
	slices.Sort(out)
	return out, nil
}
