package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strings"
)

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
