package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// SetShowRating records a show's own TMDB score and, when known, its vote count (a nil
// count keeps the stored one). Zero or negative scores are ignored.
func (s *Store) SetShowRating(ctx context.Context, tmdbID string, rating float64, votes *int) error {
	if tmdbID == "" || rating <= 0 {
		return nil
	}
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO tmdb_show_ratings (tmdb_id, rating, votes) VALUES (?, ?, ?)
		ON CONFLICT(tmdb_id) DO UPDATE SET
			rating = excluded.rating,
			votes  = COALESCE(excluded.votes, tmdb_show_ratings.votes)
	`, tmdbID, rating, nullIntPtr(votes))
	return err
}

// GetShowRating returns a show's own TMDB score (0 when unknown) and its vote count (nil when
// unknown).
func (s *Store) GetShowRating(ctx context.Context, tmdbID string) (float64, *int, error) {
	var rating float64
	var votes sql.NullInt64
	err := s.reader.QueryRowContext(ctx, `SELECT rating, votes FROM tmdb_show_ratings WHERE tmdb_id = ?`, tmdbID).Scan(&rating, &votes)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil, nil
	}
	return rating, nullInt64Ptr(votes), err
}

// EpisodeIDCandidate is an identified episode, used to look up its IMDb ID and show score.
type EpisodeIDCandidate struct {
	ItemID        string
	ShowTMDBID    string
	Season        int
	Episode       int
	EpisodeIMDBID string
}

// ListEpisodeIDCandidates returns every episode bound to a TMDB show with known numbering.
func (s *Store) ListEpisodeIDCandidates(ctx context.Context) ([]EpisodeIDCandidate, error) {
	return s.queryEpisodeIDCandidates(ctx, "")
}

// ListRecentEpisodesMissingIMDbID returns the identified episodes without their own IMDb ID
// that aired on or after since. An episode with no air date counts from when it was added.
func (s *Store) ListRecentEpisodesMissingIMDbID(ctx context.Context, since time.Time) ([]EpisodeIDCandidate, error) {
	day := since.UTC().Format("2006-01-02")
	return s.queryEpisodeIDCandidates(ctx, `
		AND episode_imdb_id = ''
		AND CASE WHEN length(release_date) >= 10 THEN release_date ELSE created_at END >= ?`, day)
}

func (s *Store) queryEpisodeIDCandidates(ctx context.Context, filter string, args ...any) ([]EpisodeIDCandidate, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT id, tmdb_id, season_number, episode_number, episode_imdb_id
		FROM media_items
		WHERE kind = 'episode' AND tmdb_id != '' AND season_number IS NOT NULL AND episode_number > 0`+filter+`
		ORDER BY tmdb_id, season_number, episode_number
	`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []EpisodeIDCandidate
	for rows.Next() {
		var c EpisodeIDCandidate
		if err := rows.Scan(&c.ItemID, &c.ShowTMDBID, &c.Season, &c.Episode, &c.EpisodeIMDBID); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// SetEpisodeIMDBID fills an episode's own IMDb ID, leaving an existing one alone.
func (s *Store) SetEpisodeIMDBID(ctx context.Context, itemID, imdbID string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE media_items SET episode_imdb_id = ? WHERE id = ? AND episode_imdb_id = ''`, imdbID, itemID)
	return err
}
