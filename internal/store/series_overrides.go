package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
)

// SeriesOverride holds admin-edited series metadata. Only fields named in LockedFields apply;
// the rest of a series' metadata is still derived from its episodes.
type SeriesOverride struct {
	ID        string
	LibraryID string
	// SeriesTitle is the grouping title of the series the override is attached to ("" while
	// detached). CanonicalizeSeriesTitles keeps it current.
	SeriesTitle string
	TMDBID      string
	Aliases     []string
	// BaseTitle is the series title from before the title was locked, restored on unlock.
	BaseTitle     string
	Title         string
	OriginalTitle string
	Year          *int
	Overview      string
	Tagline       string
	Rating        float64
	ContentRating string
	GenresJSON    string
	StudiosJSON   string
	CastJSON      string
	// PosterPath / BackdropPath are local artwork files (TMDB cache or an upload) shown while
	// "poster" / "backdrop" are locked.
	PosterPath   string
	BackdropPath string
	LockedFields []string
	UpdatedAt    time.Time
}

// Locked reports whether field is locked on the override.
func (o SeriesOverride) Locked(field string) bool {
	for _, f := range o.LockedFields {
		if f == field {
			return true
		}
	}
	return false
}

// Ref is the override as title planning sees it.
func (o SeriesOverride) Ref() SeriesOverrideRef {
	ref := SeriesOverrideRef{ID: o.ID, SeriesTitle: o.SeriesTitle, TMDBID: strings.TrimSpace(o.TMDBID), Aliases: o.Aliases}
	if o.Locked("title") {
		ref.LockedTitle = o.Title
	}
	return ref
}

const seriesOverrideColumns = `id, library_id, COALESCE(series_title, ''), tmdb_id, aliases, base_title,
	title, original_title, year, overview, tagline, rating, content_rating, genres_json, studios_json,
	cast_json, poster_path, backdrop_path, locked_fields, updated_at`

func scanSeriesOverride(row rowScanner) (SeriesOverride, error) {
	var o SeriesOverride
	var year sql.NullInt64
	var aliases, locked, updated string
	if err := row.Scan(&o.ID, &o.LibraryID, &o.SeriesTitle, &o.TMDBID, &aliases, &o.BaseTitle,
		&o.Title, &o.OriginalTitle, &year, &o.Overview, &o.Tagline, &o.Rating, &o.ContentRating,
		&o.GenresJSON, &o.StudiosJSON, &o.CastJSON, &o.PosterPath, &o.BackdropPath, &locked, &updated); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return SeriesOverride{}, ErrNotFound
		}
		return SeriesOverride{}, err
	}
	if year.Valid {
		v := int(year.Int64)
		o.Year = &v
	}
	o.Aliases = decodeLockedFields(aliases)
	o.LockedFields = decodeLockedFields(locked)
	o.UpdatedAt = parseTime(updated)
	return o, nil
}

// GetSeriesOverrideByID returns one override by ID, or ErrNotFound.
func (s *Store) GetSeriesOverrideByID(ctx context.Context, id string) (SeriesOverride, error) {
	return scanSeriesOverride(s.reader.QueryRowContext(ctx, `SELECT `+seriesOverrideColumns+`
		FROM series_overrides WHERE id = ?`, id))
}

// ListSeriesOverrides returns a library's series overrides, most recently edited first.
func (s *Store) ListSeriesOverrides(ctx context.Context, libraryID string) ([]SeriesOverride, error) {
	rows, err := s.reader.QueryContext(ctx, `SELECT `+seriesOverrideColumns+`
		FROM series_overrides WHERE library_id = ? ORDER BY updated_at DESC, id`, libraryID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []SeriesOverride
	for rows.Next() {
		o, err := scanSeriesOverride(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, o)
	}
	return out, rows.Err()
}

// GetSeriesOverride returns the override attached to a series, or ErrNotFound.
func (s *Store) GetSeriesOverride(ctx context.Context, libraryID, seriesTitle string) (SeriesOverride, error) {
	return scanSeriesOverride(s.reader.QueryRowContext(ctx, `SELECT `+seriesOverrideColumns+`
		FROM series_overrides WHERE library_id = ? AND series_title = ? COLLATE NOCASE`, libraryID, seriesTitle))
}

// SaveSeriesOverride inserts or updates an override (assigning an ID when empty).
func (s *Store) SaveSeriesOverride(ctx context.Context, o SeriesOverride) (SeriesOverride, error) {
	if o.ID == "" {
		o.ID = uuid.NewString()
	}
	var year sql.NullInt64
	if o.Year != nil {
		year = sql.NullInt64{Int64: int64(*o.Year), Valid: true}
	}
	var seriesTitle sql.NullString
	if o.SeriesTitle != "" {
		seriesTitle = sql.NullString{String: o.SeriesTitle, Valid: true}
	}
	aliases, _ := json.Marshal(nonNilStrings(sortedUnique(o.Aliases)))
	locked, _ := json.Marshal(nonNilStrings(o.LockedFields))
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO series_overrides (id, library_id, series_title, tmdb_id, aliases, base_title,
			title, original_title, year, overview, tagline, rating, content_rating, genres_json, studios_json,
			cast_json, poster_path, backdrop_path, locked_fields)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			series_title = excluded.series_title, tmdb_id = excluded.tmdb_id, aliases = excluded.aliases,
			base_title = excluded.base_title, title = excluded.title, original_title = excluded.original_title,
			year = excluded.year, overview = excluded.overview, tagline = excluded.tagline, rating = excluded.rating,
			content_rating = excluded.content_rating, genres_json = excluded.genres_json,
			studios_json = excluded.studios_json, cast_json = excluded.cast_json,
			poster_path = excluded.poster_path, backdrop_path = excluded.backdrop_path,
			locked_fields = excluded.locked_fields,
			updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
		o.ID, o.LibraryID, seriesTitle, strings.TrimSpace(o.TMDBID), string(aliases), o.BaseTitle,
		o.Title, o.OriginalTitle, year, o.Overview, o.Tagline, o.Rating, o.ContentRating,
		defaultJSONArray(o.GenresJSON), defaultJSONArray(o.StudiosJSON), defaultJSONArray(o.CastJSON),
		o.PosterPath, o.BackdropPath, string(locked))
	if err != nil {
		return SeriesOverride{}, err
	}
	o.Aliases = sortedUnique(o.Aliases)
	return o, nil
}

// DeleteSeriesOverride removes an override (used once nothing is locked any more).
func (s *Store) DeleteSeriesOverride(ctx context.Context, id string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM series_overrides WHERE id = ?`, id)
	return err
}

// DetachSeriesOverride detaches any override other than exceptID attached to seriesTitle.
func (s *Store) DetachSeriesOverride(ctx context.Context, libraryID, seriesTitle, exceptID string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE series_overrides SET series_title = NULL
		WHERE library_id = ? AND series_title = ? COLLATE NOCASE AND id != ?`, libraryID, seriesTitle, exceptID)
	return err
}

// RenameSeriesEpisodes sets series_title on every episode of a series in a library.
func (s *Store) RenameSeriesEpisodes(ctx context.Context, libraryID, fromTitle, toTitle string) (int, error) {
	res, err := s.db.ExecContext(ctx, `UPDATE media_items SET series_title = ?
		WHERE library_id = ? AND kind = 'episode' AND series_title = ? COLLATE NOCASE`, toTitle, libraryID, fromTitle)
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	return int(n), nil
}

// saveOverrideAttachments writes planned attachments. Every changed override is detached first
// so moving titles between overrides never trips the one-override-per-series index.
func saveOverrideAttachments(ctx context.Context, tx *sql.Tx, libraryID string, changed []SeriesOverrideAttachment) error {
	for _, a := range changed {
		if _, err := tx.ExecContext(ctx, `UPDATE series_overrides SET series_title = NULL WHERE id = ? AND library_id = ?`, a.ID, libraryID); err != nil {
			return err
		}
	}
	for _, a := range changed {
		var title sql.NullString
		if a.SeriesTitle != "" {
			title = sql.NullString{String: a.SeriesTitle, Valid: true}
		}
		aliases, _ := json.Marshal(nonNilStrings(a.Aliases))
		if _, err := tx.ExecContext(ctx, `UPDATE series_overrides SET series_title = ?, tmdb_id = ?, aliases = ?
			WHERE id = ? AND library_id = ?`, title, a.TMDBID, string(aliases), a.ID, libraryID); err != nil {
			return err
		}
	}
	return nil
}

// ApplySeriesOverride overlays an override's locked fields onto a series summary.
func ApplySeriesOverride(ss *SeriesSummary, o SeriesOverride) {
	if o.Locked("title") && o.Title != "" {
		ss.Title = o.Title
	}
	if o.Locked("original_title") {
		ss.OriginalTitle = o.OriginalTitle
	}
	if o.Locked("year") {
		ss.Year = o.Year
	}
	if o.Locked("overview") {
		ss.Overview = o.Overview
	}
	if o.Locked("rating") {
		ss.Rating = o.Rating
		ss.RatingVotes = nil
	}
	if o.Locked("content_rating") {
		ss.ContentRating = o.ContentRating
	}
	if o.Locked("genres") {
		ss.GenresJSON = defaultJSONArray(o.GenresJSON)
	}
	if o.Locked("poster") && o.PosterPath != "" {
		ss.PosterOverrideID = o.ID
		ss.ArtVersion = o.UpdatedAt.UnixMilli()
	}
	if o.Locked("backdrop") && o.BackdropPath != "" {
		ss.BackdropOverrideID = o.ID
		ss.ArtVersion = o.UpdatedAt.UnixMilli()
	}
}

// applySeriesOverrides overlays each summary's attached override, if any.
func (s *Store) applySeriesOverrides(ctx context.Context, list []SeriesSummary) error {
	byLib := make(map[string]map[string]SeriesOverride)
	for i := range list {
		ss := &list[i]
		m, ok := byLib[ss.LibraryID]
		if !ok {
			overrides, err := s.ListSeriesOverrides(ctx, ss.LibraryID)
			if err != nil {
				return err
			}
			m = make(map[string]SeriesOverride, len(overrides))
			for _, o := range overrides {
				if o.SeriesTitle != "" {
					m[strings.ToLower(o.SeriesTitle)] = o
				}
			}
			byLib[ss.LibraryID] = m
		}
		if o, ok := m[strings.ToLower(ss.Title)]; ok {
			ApplySeriesOverride(ss, o)
		}
	}
	return nil
}

func nonNilStrings(in []string) []string {
	if in == nil {
		return []string{}
	}
	return in
}
