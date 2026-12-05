package store

import (
	"context"
	"database/sql"
	"strings"
	"time"
)

// UserItemMarks summarizes watchlist and favorite flags for a single media item.
type UserItemMarks struct {
	InWatchlist bool
	IsFavorite  bool
}

// ImportedItemUpdate describes a single matched item's watch-state write during import.
type ImportedItemUpdate struct {
	ItemID        string
	ApplyProgress bool
	PositionMS    int64
	DurationMS    int64
	Completed     bool
	PlayCount     int
	LastPlayedAt  time.Time
	AddFavorite   bool
	AddWatchlist  bool
}

// ListMediaItemsForImport returns all movie and episode items accessible to a user
// (enforcing library ACLs and optional content-rating cap) with the identity and
// duration columns needed for watch-state matching and export.
func (s *Store) ListMediaItemsForImport(ctx context.Context, allowedLibraryIDs []string, restrictLibraries bool, maxContentRating string) ([]MediaItem, error) {
	if restrictLibraries && len(allowedLibraryIDs) == 0 {
		return []MediaItem{}, nil
	}

	where := []string{"kind IN ('movie', 'episode')"}
	var args []any
	if restrictLibraries {
		placeholders := make([]string, len(allowedLibraryIDs))
		for i, id := range allowedLibraryIDs {
			placeholders[i] = "?"
			args = append(args, id)
		}
		where = append(where, "library_id IN ("+strings.Join(placeholders, ",")+")")
	}
	if maxContentRating != "" {
		if clause, rArgs := contentRatingSQLClause(effectiveContentRatingExpr("media_items"), maxContentRating); clause != "" {
			where = append(where, clause)
			args = append(args, rArgs...)
		}
	}

	rows, err := s.reader.QueryContext(ctx, `
		SELECT id, library_id, kind, title, year, series_title, season_number, episode_number,
		       tmdb_id, imdb_id, episode_tmdb_id, episode_imdb_id, duration_ms, content_rating
		FROM media_items
		WHERE `+strings.Join(where, " AND ")+`
		ORDER BY id ASC
	`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	items := make([]MediaItem, 0)
	for rows.Next() {
		var m MediaItem
		var year, season, episode sql.NullInt64
		if err := rows.Scan(
			&m.ID, &m.LibraryID, &m.Kind, &m.Title, &year,
			&m.SeriesTitle, &season, &episode,
			&m.TMDBID, &m.IMDBID, &m.EpisodeTMDBID, &m.EpisodeIMDBID,
			&m.DurationMS, &m.ContentRating,
		); err != nil {
			return nil, err
		}
		if year.Valid {
			v := int(year.Int64)
			m.Year = &v
		}
		if season.Valid {
			v := int(season.Int64)
			m.SeasonNumber = &v
		}
		if episode.Valid {
			v := int(episode.Int64)
			m.EpisodeNumber = &v
		}
		items = append(items, m)
	}
	return items, rows.Err()
}

// ListUserPlaybackProgress returns all playback_progress rows for userID keyed by item_id.
func (s *Store) ListUserPlaybackProgress(ctx context.Context, userID string) (map[string]PlaybackProgress, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT user_id, item_id, position_ms, duration_ms, completed, play_count, last_played_at
		FROM playback_progress
		WHERE user_id = ?
	`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make(map[string]PlaybackProgress)
	for rows.Next() {
		var p PlaybackProgress
		var completed int
		var lastStr string
		if err := rows.Scan(&p.UserID, &p.ItemID, &p.PositionMS, &p.DurationMS, &completed, &p.PlayCount, &lastStr); err != nil {
			return nil, err
		}
		p.Completed = completed != 0
		p.LastPlayedAt = parseTime(lastStr)
		out[p.ItemID] = p
	}
	return out, rows.Err()
}

// ListUserMarksByItem returns all watchlist and favorite marks for userID keyed by item_id.
func (s *Store) ListUserMarksByItem(ctx context.Context, userID string) (map[string]UserItemMarks, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT item_id, kind
		FROM user_media_marks
		WHERE user_id = ?
	`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make(map[string]UserItemMarks)
	for rows.Next() {
		var itemID, kind string
		if err := rows.Scan(&itemID, &kind); err != nil {
			return nil, err
		}
		marks := out[itemID]
		switch kind {
		case MarkKindWatchlist:
			marks.InWatchlist = true
		case MarkKindFavorite:
			marks.IsFavorite = true
		}
		out[itemID] = marks
	}
	return out, rows.Err()
}

// ApplyImportedWatchState writes a batch of imported progress and mark updates for userID
// inside a single transaction.
func (s *Store) ApplyImportedWatchState(ctx context.Context, userID string, updates []ImportedItemUpdate) error {
	if len(updates) == 0 {
		return nil
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	progressStmt, err := tx.PrepareContext(ctx, `
		INSERT INTO playback_progress (user_id, item_id, position_ms, duration_ms, completed, play_count, last_played_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(user_id, item_id) DO UPDATE SET
			position_ms    = excluded.position_ms,
			duration_ms    = CASE WHEN excluded.duration_ms > 0 THEN excluded.duration_ms ELSE playback_progress.duration_ms END,
			completed      = excluded.completed,
			play_count     = excluded.play_count,
			last_played_at = excluded.last_played_at
	`)
	if err != nil {
		return err
	}
	defer progressStmt.Close()

	markStmt, err := tx.PrepareContext(ctx, `
		INSERT OR IGNORE INTO user_media_marks (user_id, item_id, kind)
		VALUES (?, ?, ?)
	`)
	if err != nil {
		return err
	}
	defer markStmt.Close()

	clearWatchlistStmt, err := tx.PrepareContext(ctx, `
		DELETE FROM user_media_marks
		WHERE user_id = ? AND item_id = ? AND kind = ?
	`)
	if err != nil {
		return err
	}
	defer clearWatchlistStmt.Close()

	now := time.Now().UTC()
	for _, u := range updates {
		if u.ApplyProgress {
			posMS := max(int64(0), u.PositionMS)
			durMS := max(int64(0), u.DurationMS)
			completedInt := 0
			playCount := max(0, u.PlayCount)
			if u.Completed {
				completedInt = 1
				if playCount == 0 {
					playCount = 1
				}
			}
			lastPlayed := u.LastPlayedAt
			if lastPlayed.IsZero() {
				lastPlayed = now
			}
			if _, err := progressStmt.ExecContext(ctx,
				userID, u.ItemID, posMS, durMS, completedInt, playCount, formatTime(lastPlayed),
			); err != nil {
				return err
			}
			if u.Completed {
				if _, err := clearWatchlistStmt.ExecContext(ctx, userID, u.ItemID, MarkKindWatchlist); err != nil {
					return err
				}
			}
		}

		if u.AddFavorite {
			if _, err := markStmt.ExecContext(ctx, userID, u.ItemID, MarkKindFavorite); err != nil {
				return err
			}
		}
		if u.AddWatchlist && !u.Completed {
			if _, err := markStmt.ExecContext(ctx, userID, u.ItemID, MarkKindWatchlist); err != nil {
				return err
			}
		}
	}

	return tx.Commit()
}
