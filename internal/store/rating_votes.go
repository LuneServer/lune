package store

import "context"

// RatingVotesSeason is one season of a TMDB show with episodes missing their vote counts.
type RatingVotesSeason struct {
	ShowTMDBID string
	Season     int
}

// ratingVotesMissing selects TMDB-scored rows (not admin-locked) whose vote count is unknown.
const ratingVotesMissing = `tmdb_id != '' AND rating > 0 AND rating_votes IS NULL
	AND instr(COALESCE(locked_fields, ''), '"rating"') = 0`

// ListMoviesMissingRatingVotes returns the TMDB IDs of movies whose score has no vote count.
func (s *Store) ListMoviesMissingRatingVotes(ctx context.Context) ([]string, error) {
	return s.queryStrings(ctx, `SELECT DISTINCT tmdb_id FROM media_items WHERE kind = 'movie' AND `+ratingVotesMissing+` ORDER BY tmdb_id`)
}

// ListShowsMissingRatingVotes returns the shows whose own score has no vote count.
func (s *Store) ListShowsMissingRatingVotes(ctx context.Context) ([]string, error) {
	return s.queryStrings(ctx, `SELECT tmdb_id FROM tmdb_show_ratings WHERE votes IS NULL ORDER BY tmdb_id`)
}

// ListSeasonsMissingRatingVotes returns the seasons with episodes whose score has no vote count.
func (s *Store) ListSeasonsMissingRatingVotes(ctx context.Context) ([]RatingVotesSeason, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT DISTINCT tmdb_id, season_number FROM media_items
		WHERE kind = 'episode' AND season_number IS NOT NULL AND `+ratingVotesMissing+`
		ORDER BY tmdb_id, season_number`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []RatingVotesSeason
	for rows.Next() {
		var r RatingVotesSeason
		if err := rows.Scan(&r.ShowTMDBID, &r.Season); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *Store) queryStrings(ctx context.Context, query string, args ...any) ([]string, error) {
	rows, err := s.reader.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var v string
		if err := rows.Scan(&v); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

// SetMovieRatingVotes records the vote count of every movie bound to tmdbID that lacks one.
func (s *Store) SetMovieRatingVotes(ctx context.Context, tmdbID string, votes int) error {
	_, err := s.db.ExecContext(ctx, `UPDATE media_items SET rating_votes = ?
		WHERE kind = 'movie' AND tmdb_id = ? AND `+ratingVotesMissing, votes, tmdbID)
	return err
}

// SetShowRatingVotes records a show's vote count, keeping its stored score.
func (s *Store) SetShowRatingVotes(ctx context.Context, tmdbID string, votes int) error {
	_, err := s.db.ExecContext(ctx, `UPDATE tmdb_show_ratings SET votes = ? WHERE tmdb_id = ?`, votes, tmdbID)
	return err
}

// SetSeasonRatingVotes records the vote counts of one season's episodes (by TMDB episode
// number) on episodes that lack one.
func (s *Store) SetSeasonRatingVotes(ctx context.Context, showTMDBID string, season int, votes map[int]int) error {
	if len(votes) == 0 {
		return nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	stmt, err := tx.PrepareContext(ctx, `UPDATE media_items SET rating_votes = ?
		WHERE kind = 'episode' AND tmdb_id = ? AND season_number = ? AND episode_number = ? AND `+ratingVotesMissing)
	if err != nil {
		return err
	}
	defer stmt.Close()
	for episode, n := range votes {
		if _, err := stmt.ExecContext(ctx, n, showTMDBID, season, episode); err != nil {
			return err
		}
	}
	return tx.Commit()
}
