package store

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"time"
)

// ExternalRating holds cached third-party ratings for a movie or series.
type ExternalRating struct {
	LookupKey         string
	IMDbRating        *float64
	IMDbVotes         *int
	RTCritic          *int
	RTCriticCertified bool
	RTAudience        *int
	Metacritic        *int
	IMDbUpdatedAt     *time.Time
	MDBListUpdatedAt  *time.Time
}

// RatingTarget identifies a distinct movie or series in the catalog for ratings enrichment.
type RatingTarget struct {
	LookupKey string
	IMDBID    string
	TMDBID    string
	MediaType string // "movie" | "show" | "episode" (IMDb only)
}

// ExternalRatingsStats summarizes cached external ratings coverage.
type ExternalRatingsStats struct {
	Total      int `json:"total"`
	IMDb       int `json:"imdb"`
	RTCritic   int `json:"rt_critic"`
	RTAudience int `json:"rt_audience"`
	Metacritic int `json:"metacritic"`
}

// ExternalRatingKey returns the canonical external_ratings lookup_key for a media item or series.
// Prefers the IMDb ID when present; otherwise falls back to TMDB ID + media kind.
func ExternalRatingKey(imdbID, tmdbID, kind string) string {
	if id := strings.ToLower(strings.TrimSpace(imdbID)); id != "" {
		return "imdb:" + id
	}
	if id := strings.TrimSpace(tmdbID); id != "" {
		if kind == "episode" || kind == "show" || kind == "series" {
			return "tmdb:tv:" + id
		}
		return "tmdb:movie:" + id
	}
	return ""
}

// ListDistinctRatingTargets returns all distinct movies and series in media_items that have
// an IMDb ID or TMDB ID suitable for external ratings lookup.
func (s *Store) ListDistinctRatingTargets(ctx context.Context) ([]RatingTarget, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT
			CASE WHEN kind = 'episode' THEN 'show' ELSE 'movie' END AS media_type,
			LOWER(TRIM(imdb_id)) AS imdb_id,
			TRIM(tmdb_id) AS tmdb_id
		FROM media_items
		WHERE TRIM(imdb_id) != '' OR TRIM(tmdb_id) != ''
		GROUP BY media_type, LOWER(TRIM(imdb_id)), TRIM(tmdb_id)
		UNION ALL
		SELECT DISTINCT 'episode', LOWER(TRIM(episode_imdb_id)), ''
		FROM media_items
		WHERE kind = 'episode' AND TRIM(episode_imdb_id) != ''
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	seen := make(map[string]int)
	var out []RatingTarget
	for rows.Next() {
		var mediaType, imdbID, tmdbID string
		if err := rows.Scan(&mediaType, &imdbID, &tmdbID); err != nil {
			return nil, err
		}
		key := ExternalRatingKey(imdbID, tmdbID, mediaType)
		if key == "" {
			continue
		}
		if idx, exists := seen[key]; exists {
			// Fill in TMDB ID if an earlier row with the same IMDb ID lacked one.
			if out[idx].TMDBID == "" && tmdbID != "" {
				out[idx].TMDBID = tmdbID
			}
			continue
		}
		seen[key] = len(out)
		out = append(out, RatingTarget{
			LookupKey: key,
			IMDBID:    imdbID,
			TMDBID:    tmdbID,
			MediaType: mediaType,
		})
	}
	return out, rows.Err()
}

// GetExternalRatingsMap loads cached external ratings for the provided lookup keys.
func (s *Store) GetExternalRatingsMap(ctx context.Context, keys []string) (map[string]ExternalRating, error) {
	result := make(map[string]ExternalRating)
	if len(keys) == 0 {
		return result, nil
	}

	// Deduplicate non-empty keys.
	unique := make([]string, 0, len(keys))
	seen := make(map[string]struct{}, len(keys))
	for _, k := range keys {
		if k == "" {
			continue
		}
		if _, ok := seen[k]; ok {
			continue
		}
		seen[k] = struct{}{}
		unique = append(unique, k)
	}
	if len(unique) == 0 {
		return result, nil
	}

	// Query in chunks to stay well under SQLite's variable limit.
	const chunkSize = 400
	for start := 0; start < len(unique); start += chunkSize {
		end := start + chunkSize
		if end > len(unique) {
			end = len(unique)
		}
		chunk := unique[start:end]
		placeholders := make([]string, len(chunk))
		args := make([]any, len(chunk))
		for i, k := range chunk {
			placeholders[i] = "?"
			args[i] = k
		}
		query := fmt.Sprintf(`
			SELECT lookup_key, imdb_rating, imdb_votes, rt_critic, rt_critic_certified,
			       rt_audience, metacritic, imdb_updated_at, mdblist_updated_at
			FROM external_ratings
			WHERE lookup_key IN (%s)
		`, strings.Join(placeholders, ","))

		rows, err := s.reader.QueryContext(ctx, query, args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			r, err := scanExternalRating(rows)
			if err != nil {
				rows.Close()
				return nil, err
			}
			result[r.LookupKey] = r
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, err
		}
		rows.Close()
	}
	return result, nil
}

// UpsertIMDbRatings batch-upserts IMDb ratings without clobbering Rotten Tomatoes or Metacritic columns.
func (s *Store) UpsertIMDbRatings(ctx context.Context, entries []ExternalRating) error {
	if len(entries) == 0 {
		return nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	stmt, err := tx.PrepareContext(ctx, `
		INSERT INTO external_ratings (lookup_key, imdb_rating, imdb_votes, imdb_updated_at)
		VALUES (?, ?, ?, ?)
		ON CONFLICT(lookup_key) DO UPDATE SET
			imdb_rating     = excluded.imdb_rating,
			imdb_votes      = excluded.imdb_votes,
			imdb_updated_at = excluded.imdb_updated_at
	`)
	if err != nil {
		return err
	}
	defer stmt.Close()

	now := time.Now().UTC().Format(time.RFC3339)
	for _, e := range entries {
		if e.LookupKey == "" || e.IMDbRating == nil {
			continue
		}
		ts := now
		if e.IMDbUpdatedAt != nil && !e.IMDbUpdatedAt.IsZero() {
			ts = e.IMDbUpdatedAt.UTC().Format(time.RFC3339)
		}
		if _, err := stmt.ExecContext(ctx, e.LookupKey, *e.IMDbRating, nullIntPtr(e.IMDbVotes), ts); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// UpsertMDBListRatings batch-upserts Rotten Tomatoes and Metacritic ratings from MDBList,
// and fills IMDb rating only when not already populated.
func (s *Store) UpsertMDBListRatings(ctx context.Context, entries []ExternalRating) error {
	if len(entries) == 0 {
		return nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	stmt, err := tx.PrepareContext(ctx, `
		INSERT INTO external_ratings (
			lookup_key, imdb_rating, imdb_votes, rt_critic, rt_critic_certified,
			rt_audience, metacritic, imdb_updated_at, mdblist_updated_at
		)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(lookup_key) DO UPDATE SET
			imdb_rating         = COALESCE(external_ratings.imdb_rating, excluded.imdb_rating),
			imdb_votes          = COALESCE(external_ratings.imdb_votes, excluded.imdb_votes),
			imdb_updated_at     = COALESCE(external_ratings.imdb_updated_at, excluded.imdb_updated_at),
			rt_critic           = excluded.rt_critic,
			rt_critic_certified = excluded.rt_critic_certified,
			rt_audience         = excluded.rt_audience,
			metacritic          = excluded.metacritic,
			mdblist_updated_at  = excluded.mdblist_updated_at
	`)
	if err != nil {
		return err
	}
	defer stmt.Close()

	now := time.Now().UTC().Format(time.RFC3339)
	for _, e := range entries {
		if e.LookupKey == "" {
			continue
		}
		ts := now
		if e.MDBListUpdatedAt != nil && !e.MDBListUpdatedAt.IsZero() {
			ts = e.MDBListUpdatedAt.UTC().Format(time.RFC3339)
		}
		var imdbTS any
		if e.IMDbRating != nil {
			imdbTS = ts
		}
		certified := 0
		if e.RTCriticCertified {
			certified = 1
		}
		if _, err := stmt.ExecContext(ctx,
			e.LookupKey,
			nullFloatPtr(e.IMDbRating),
			nullIntPtr(e.IMDbVotes),
			nullIntPtr(e.RTCritic),
			certified,
			nullIntPtr(e.RTAudience),
			nullIntPtr(e.Metacritic),
			imdbTS,
			ts,
		); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// GetExternalRatingsStats returns coverage counts of cached external ratings.
func (s *Store) GetExternalRatingsStats(ctx context.Context) (ExternalRatingsStats, error) {
	var st ExternalRatingsStats
	err := s.reader.QueryRowContext(ctx, `
		SELECT
			COUNT(*),
			COALESCE(SUM(CASE WHEN imdb_rating IS NOT NULL THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN rt_critic IS NOT NULL THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN rt_audience IS NOT NULL THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN metacritic IS NOT NULL THEN 1 ELSE 0 END), 0)
		FROM external_ratings
	`).Scan(&st.Total, &st.IMDb, &st.RTCritic, &st.RTAudience, &st.Metacritic)
	return st, err
}

// GetLastExternalRatingUpdate returns the newest cached rating update timestamp across providers,
// or nil when no external ratings have been stored yet.
func (s *Store) GetLastExternalRatingUpdate(ctx context.Context) (*time.Time, error) {
	var imdbMax, mdbMax sql.NullString
	err := s.reader.QueryRowContext(ctx, `
		SELECT MAX(imdb_updated_at), MAX(mdblist_updated_at)
		FROM external_ratings
	`).Scan(&imdbMax, &mdbMax)
	if err != nil {
		return nil, err
	}
	var latest time.Time
	for _, raw := range []sql.NullString{imdbMax, mdbMax} {
		if !raw.Valid || strings.TrimSpace(raw.String) == "" {
			continue
		}
		if ts, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(raw.String)); err == nil && ts.After(latest) {
			latest = ts
		}
	}
	if latest.IsZero() {
		return nil, nil
	}
	return &latest, nil
}

func scanExternalRating(scanner interface{ Scan(dest ...any) error }) (ExternalRating, error) {
	var r ExternalRating
	var imdbRating sql.NullFloat64
	var imdbVotes, rtCritic, rtAudience, metacritic sql.NullInt64
	var certified int
	var imdbTS, mdbTS sql.NullString

	if err := scanner.Scan(
		&r.LookupKey,
		&imdbRating,
		&imdbVotes,
		&rtCritic,
		&certified,
		&rtAudience,
		&metacritic,
		&imdbTS,
		&mdbTS,
	); err != nil {
		return ExternalRating{}, err
	}
	if imdbRating.Valid {
		v := imdbRating.Float64
		r.IMDbRating = &v
	}
	if imdbVotes.Valid {
		v := int(imdbVotes.Int64)
		r.IMDbVotes = &v
	}
	if rtCritic.Valid {
		v := int(rtCritic.Int64)
		r.RTCritic = &v
	}
	r.RTCriticCertified = certified != 0
	if rtAudience.Valid {
		v := int(rtAudience.Int64)
		r.RTAudience = &v
	}
	if metacritic.Valid {
		v := int(metacritic.Int64)
		r.Metacritic = &v
	}
	if imdbTS.Valid && imdbTS.String != "" {
		if t, err := time.Parse(time.RFC3339, imdbTS.String); err == nil {
			r.IMDbUpdatedAt = &t
		}
	}
	if mdbTS.Valid && mdbTS.String != "" {
		if t, err := time.Parse(time.RFC3339, mdbTS.String); err == nil {
			r.MDBListUpdatedAt = &t
		}
	}
	return r, nil
}

func nullIntPtr(p *int) any {
	if p == nil {
		return nil
	}
	return *p
}

func nullInt64Ptr(v sql.NullInt64) *int {
	if !v.Valid {
		return nil
	}
	n := int(v.Int64)
	return &n
}

func nullFloatPtr(p *float64) any {
	if p == nil {
		return nil
	}
	return *p
}
