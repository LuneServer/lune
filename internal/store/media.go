package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

type Library struct {
	ID              string
	Name            string
	Kind            string // "movies" | "shows" | "anime" | "music" | "other"
	RootPath        string
	AdditionalPaths []string
	IgnorePatterns  []string
	ItemCount       int
	CreatedAt       time.Time
	UpdatedAt       time.Time
}

// AllPaths returns all configured root paths for the library (primary RootPath followed by
// AdditionalPaths), cleaned, non-empty, and deduplicated while preserving order.
func (l Library) AllPaths() []string {
	out := make([]string, 0, 1+len(l.AdditionalPaths))
	seen := make(map[string]struct{}, 1+len(l.AdditionalPaths))
	add := func(raw string) {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			return
		}
		clean := filepath.Clean(trimmed)
		if _, ok := seen[clean]; ok {
			return
		}
		seen[clean] = struct{}{}
		out = append(out, clean)
	}
	add(l.RootPath)
	for _, p := range l.AdditionalPaths {
		add(p)
	}
	return out
}

type MediaItem struct {
	ID                    string
	LibraryID             string
	Kind                  string // "movie" | "episode" | "track" | "other"
	Title                 string
	OriginalTitle         string
	SortTitle             string
	Year                  *int
	SeriesTitle           string
	SeasonNumber          *int
	EpisodeNumber         *int
	AbsoluteEpisodeNumber *int
	ReleaseGroup          string
	Edition               string
	VersionGroupKey       string
	VersionCount          int     // populated on deduplicated list queries; not stored in DB
	SearchScore           float64 // relevance of a search match (ListMediaItems with Query); not stored
	FilePath              string
	FileSize              int64
	FileMtime             int64
	Container             string
	DurationMS            int64
	Bitrate               int64
	VideoCodec            string
	VideoWidth            int
	VideoHeight           int
	VideoHDR              string
	AudioCodec            string
	AudioChannels         int
	AudioLanguages        string // comma-separated normalized ISO-639-1 audio languages, e.g. "ja,en"
	StreamsJSON           string
	SubtitlesJSON         string
	ChaptersJSON          string
	PosterPath            string
	BackdropPath          string
	Overview              string
	Tagline               string
	Rating                float64
	RatingVotes           *int // TMDB vote count behind Rating; nil = unknown
	GenresJSON            string
	ContentRating         string
	ReleaseDate           string
	DirectorsJSON         string
	WritersJSON           string
	StudiosJSON           string
	CastJSON              string
	TMDBID                string
	IMDBID                string
	EpisodeTMDBID         string
	EpisodeIMDBID         string
	MetadataVersion       int
	// SidecarSig fingerprints the item's sidecar files (see library.sidecarSignature);
	// empty until a scan or refresh records it.
	SidecarSig string
	// TitlePendingSince is when an episode was first matched on TMDB without a real name
	// ("TBA"); scans re-check TMDB for it until it gets one (see library.titleRecheckDue). Nil
	// means not pending. An upsert keeps the stored time while the item stays pending.
	TitlePendingSince *time.Time
	// LockedFields lists metadata fields an admin edited and locked (see library.LockableFields).
	// Upserts never write it; only UpdateMediaItemMetadata does.
	LockedFields []string
	ProbedAt     *time.Time
	CreatedAt    time.Time
	UpdatedAt    time.Time
}

type MediaFileFingerprint struct {
	ID              string
	FilePath        string
	FileSize        int64
	FileMtime       int64
	MetadataVersion int
	TMDBID          string
	HasLockedFields bool
	SidecarSig      string
	// TitlePendingSince is zero unless the item is waiting for TMDB to name it.
	TitlePendingSince time.Time
	UpdatedAt         time.Time
}

type MediaListFilter struct {
	LibraryID         string
	AllowedLibraryIDs []string
	RestrictLibraries bool
	MaxContentRating  string
	UserID            string
	Kind              string
	Query             string
	Genre             string
	Person            string
	Studio            string
	ContentRating     string
	MinRating         float64
	RatingSource      string // source MinRating and the rating sort use (default TMDB)
	Year              int
	Decade            int
	Resolution        string // "4k" | "1080p" | "720p"
	HDR               bool
	DualAudio         bool
	Watched           string // "" | "watched" | "unwatched"
	Favorite          bool   // only the user's favourites (UserID)
	Standalone        bool   // leave out episodes, which ListSeriesFiltered lists by series
	Sort              string // "title" | "recent" | "year" | "rating"
	Limit             int
	Offset            int
}

// LibraryFacets summarizes distinct filterable values present in a library.
type LibraryFacets struct {
	Genres         []string `json:"genres"`
	ContentRatings []string `json:"content_ratings"`
	Years          []int    `json:"years"`
	Has4K          bool     `json:"has_4k"`
	HasHDR         bool     `json:"has_hdr"`
	HasDualAudio   bool     `json:"has_dual_audio"`
}

func (s *Store) CreateLibrary(ctx context.Context, lib Library) error {
	addJSON, err := encodeStringSliceJSON(lib.AdditionalPaths)
	if err != nil {
		return err
	}
	ignoreJSON, err := encodeStringSliceJSON(lib.IgnorePatterns)
	if err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx, `
		INSERT INTO libraries (id, name, kind, root_path, additional_paths_json, ignore_patterns_json)
		VALUES (?, ?, ?, ?, ?, ?)
	`, lib.ID, lib.Name, lib.Kind, lib.RootPath, addJSON, ignoreJSON)
	if err != nil && strings.Contains(err.Error(), "UNIQUE") {
		return ErrAlreadyExists
	}
	return err
}

func (s *Store) UpdateLibrary(ctx context.Context, lib Library) error {
	addJSON, err := encodeStringSliceJSON(lib.AdditionalPaths)
	if err != nil {
		return err
	}
	ignoreJSON, err := encodeStringSliceJSON(lib.IgnorePatterns)
	if err != nil {
		return err
	}
	res, err := s.db.ExecContext(ctx, `
		UPDATE libraries
		SET name = ?,
		    root_path = ?,
		    additional_paths_json = ?,
		    ignore_patterns_json = ?,
		    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		WHERE id = ?
	`, lib.Name, lib.RootPath, addJSON, ignoreJSON, lib.ID)
	if err != nil {
		if strings.Contains(err.Error(), "UNIQUE") {
			return ErrAlreadyExists
		}
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Store) GetLibrary(ctx context.Context, id string) (Library, error) {
	row := s.reader.QueryRowContext(ctx, `
		SELECT l.id, l.name, l.kind, l.root_path, l.additional_paths_json, l.ignore_patterns_json,
		       COUNT(m.id), l.created_at, l.updated_at
		FROM libraries l
		LEFT JOIN media_items m ON m.library_id = l.id
		WHERE l.id = ?
		GROUP BY l.id
	`, id)
	return scanLibrary(row)
}

func (s *Store) ListLibraries(ctx context.Context) ([]Library, error) {
	return s.ListLibrariesFiltered(ctx, nil, false)
}

// ListLibrariesFiltered lists the libraries the caller may open. With a content-rating cap,
// ItemCount counts only the items under it, so the number never gives away a hidden title.
func (s *Store) ListLibrariesFiltered(ctx context.Context, allowedIDs []string, restrict bool, maxContentRating ...string) ([]Library, error) {
	if restrict && len(allowedIDs) == 0 {
		return []Library{}, nil
	}
	whereSQL, joinFilter := "", ""
	var args []any
	if len(maxContentRating) > 0 {
		if clause, rArgs := contentRatingSQLClause(effectiveContentRatingExpr("m"), maxContentRating[0]); clause != "" {
			joinFilter = " AND " + clause
			args = append(args, rArgs...)
		}
	}
	if restrict {
		placeholders := make([]string, len(allowedIDs))
		for i, id := range allowedIDs {
			placeholders[i] = "?"
			args = append(args, id)
		}
		whereSQL = "WHERE l.id IN (" + strings.Join(placeholders, ",") + ")"
	}
	rows, err := s.reader.QueryContext(ctx, `
		SELECT l.id, l.name, l.kind, l.root_path, l.additional_paths_json, l.ignore_patterns_json,
		       COUNT(m.id), l.created_at, l.updated_at
		FROM libraries l
		LEFT JOIN media_items m ON m.library_id = l.id`+joinFilter+`
		`+whereSQL+`
		GROUP BY l.id
		ORDER BY l.name COLLATE NOCASE ASC
	`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []Library
	for rows.Next() {
		lib, err := scanLibrary(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, lib)
	}
	return out, rows.Err()
}

func (s *Store) DeleteLibrary(ctx context.Context, id string) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM libraries WHERE id = ?`, id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Store) ListLibraryFingerprints(ctx context.Context, libraryID string) (map[string]MediaFileFingerprint, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT id, file_path, file_size, file_mtime, metadata_version, tmdb_id, locked_fields != '[]', sidecar_sig,
		       title_pending_since, updated_at
		FROM media_items
		WHERE library_id = ?
	`, libraryID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make(map[string]MediaFileFingerprint)
	for rows.Next() {
		var fp MediaFileFingerprint
		var pendingStr, updatedStr string
		if err := rows.Scan(&fp.ID, &fp.FilePath, &fp.FileSize, &fp.FileMtime, &fp.MetadataVersion, &fp.TMDBID, &fp.HasLockedFields, &fp.SidecarSig,
			&pendingStr, &updatedStr); err != nil {
			return nil, err
		}
		if pendingStr != "" {
			fp.TitlePendingSince = parseTime(pendingStr)
		}
		fp.UpdatedAt = parseTime(updatedStr)
		out[fp.FilePath] = fp
	}
	return out, rows.Err()
}

// ListLibrariesNeedingMetadataBackfill returns library IDs (for enrichable video libraries)
// that contain at least one item with metadata_version < currentVersion.
func (s *Store) ListLibrariesNeedingMetadataBackfill(ctx context.Context, currentVersion int) ([]string, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT DISTINCT m.library_id
		FROM media_items m
		JOIN libraries l ON l.id = m.library_id
		WHERE m.metadata_version < ?
		  AND l.kind IN ('movies', 'shows', 'anime')
	`, currentVersion)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

const upsertMediaItemSQL = `
	INSERT INTO media_items (
		id, library_id, kind, title, original_title, sort_title, year,
		series_title, season_number, episode_number, absolute_episode_number, release_group,
		edition, version_group_key,
		file_path, file_size, file_mtime, container,
		duration_ms, bitrate, video_codec, video_width, video_height, video_hdr,
		audio_codec, audio_channels, audio_languages, streams_json, subtitles_json, chapters_json,
		poster_path, backdrop_path,
		overview, tagline, rating, genres_json,
		content_rating, release_date, directors_json, writers_json, studios_json, cast_json,
		tmdb_id, imdb_id, episode_tmdb_id, episode_imdb_id, metadata_version, sidecar_sig, probed_at,
		title_pending_since, rating_votes
	) VALUES (
		?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
		?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
		?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
		?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
		?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
		?
	)
	ON CONFLICT(file_path) DO UPDATE SET
		library_id              = excluded.library_id,
		kind                    = excluded.kind,
		title                   = excluded.title,
		original_title          = excluded.original_title,
		sort_title              = excluded.sort_title,
		year                    = excluded.year,
		series_title            = excluded.series_title,
		season_number           = excluded.season_number,
		episode_number          = excluded.episode_number,
		absolute_episode_number = excluded.absolute_episode_number,
		release_group           = excluded.release_group,
		edition                 = excluded.edition,
		version_group_key       = excluded.version_group_key,
		file_size               = excluded.file_size,
		file_mtime              = excluded.file_mtime,
		container               = excluded.container,
		duration_ms             = excluded.duration_ms,
		bitrate                 = excluded.bitrate,
		video_codec             = excluded.video_codec,
		video_width             = excluded.video_width,
		video_height            = excluded.video_height,
		video_hdr               = excluded.video_hdr,
		audio_codec             = excluded.audio_codec,
		audio_channels          = excluded.audio_channels,
		audio_languages         = excluded.audio_languages,
		streams_json            = excluded.streams_json,
		subtitles_json          = excluded.subtitles_json,
		chapters_json           = excluded.chapters_json,
		poster_path             = excluded.poster_path,
		backdrop_path           = excluded.backdrop_path,
		overview                = excluded.overview,
		tagline                 = excluded.tagline,
		rating                  = excluded.rating,
		rating_votes            = CASE WHEN excluded.rating = media_items.rating THEN COALESCE(excluded.rating_votes, media_items.rating_votes) ELSE excluded.rating_votes END,
		genres_json             = excluded.genres_json,
		content_rating          = excluded.content_rating,
		release_date            = excluded.release_date,
		directors_json          = excluded.directors_json,
		writers_json            = excluded.writers_json,
		studios_json            = excluded.studios_json,
		cast_json               = excluded.cast_json,
		tmdb_id                 = excluded.tmdb_id,
		imdb_id                 = excluded.imdb_id,
		episode_tmdb_id         = excluded.episode_tmdb_id,
		episode_imdb_id         = CASE
				WHEN excluded.episode_imdb_id != '' THEN excluded.episode_imdb_id
				WHEN media_items.tmdb_id = excluded.tmdb_id
					AND media_items.season_number IS excluded.season_number
					AND media_items.episode_number IS excluded.episode_number THEN media_items.episode_imdb_id
				ELSE ''
			END,
		metadata_version        = excluded.metadata_version,
		sidecar_sig             = CASE WHEN excluded.sidecar_sig = '' THEN media_items.sidecar_sig ELSE excluded.sidecar_sig END,
		probed_at               = excluded.probed_at,
		title_pending_since     = CASE
			WHEN excluded.title_pending_since = '' THEN ''
			WHEN media_items.title_pending_since != '' THEN media_items.title_pending_since
			ELSE excluded.title_pending_since END,
		updated_at              = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
`

func mediaItemUpsertArgs(item MediaItem) []any {
	var year, season, episode, absEpisode sql.NullInt64
	if item.Year != nil {
		year = sql.NullInt64{Int64: int64(*item.Year), Valid: true}
	}
	if item.SeasonNumber != nil {
		season = sql.NullInt64{Int64: int64(*item.SeasonNumber), Valid: true}
	}
	if item.EpisodeNumber != nil {
		episode = sql.NullInt64{Int64: int64(*item.EpisodeNumber), Valid: true}
	}
	if item.AbsoluteEpisodeNumber != nil {
		absEpisode = sql.NullInt64{Int64: int64(*item.AbsoluteEpisodeNumber), Valid: true}
	}
	pendingSince := ""
	if item.TitlePendingSince != nil {
		pendingSince = formatTime(*item.TitlePendingSince)
	}
	var probedAt sql.NullString
	if item.ProbedAt != nil {
		probedAt = sql.NullString{String: formatTime(*item.ProbedAt), Valid: true}
	}
	streamsJSON := defaultJSONArray(item.StreamsJSON)
	subtitlesJSON := defaultJSONArray(item.SubtitlesJSON)
	chaptersJSON := defaultJSONArray(item.ChaptersJSON)
	genresJSON := defaultJSONArray(item.GenresJSON)
	directorsJSON := defaultJSONArray(item.DirectorsJSON)
	writersJSON := defaultJSONArray(item.WritersJSON)
	studiosJSON := defaultJSONArray(item.StudiosJSON)
	castJSON := defaultJSONArray(item.CastJSON)
	return []any{
		item.ID, item.LibraryID, item.Kind, item.Title, item.OriginalTitle, item.SortTitle, year,
		item.SeriesTitle, season, episode, absEpisode, item.ReleaseGroup,
		item.Edition, item.VersionGroupKey,
		item.FilePath, item.FileSize, item.FileMtime, item.Container,
		item.DurationMS, item.Bitrate, item.VideoCodec, item.VideoWidth, item.VideoHeight, item.VideoHDR,
		item.AudioCodec, item.AudioChannels, item.AudioLanguages, streamsJSON, subtitlesJSON, chaptersJSON,
		item.PosterPath, item.BackdropPath,
		item.Overview, item.Tagline, item.Rating, genresJSON,
		item.ContentRating, item.ReleaseDate, directorsJSON, writersJSON, studiosJSON, castJSON,
		item.TMDBID, item.IMDBID, item.EpisodeTMDBID, item.EpisodeIMDBID, item.MetadataVersion, item.SidecarSig, probedAt,
		pendingSince, nullIntPtr(item.RatingVotes),
	}
}

func defaultJSONArray(raw string) string {
	if raw == "" {
		return "[]"
	}
	return raw
}

func (s *Store) UpsertMediaItem(ctx context.Context, item MediaItem) error {
	_, err := s.db.ExecContext(ctx, upsertMediaItemSQL, mediaItemUpsertArgs(item)...)
	return err
}

// SetSidecarSignatures records sidecar signatures (item ID -> signature) without touching
// any other column or updated_at, in one transaction.
func (s *Store) SetSidecarSignatures(ctx context.Context, sigs map[string]string) error {
	if len(sigs) == 0 {
		return nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	stmt, err := tx.PrepareContext(ctx, `UPDATE media_items SET sidecar_sig = ? WHERE id = ?`)
	if err != nil {
		return err
	}
	defer stmt.Close()
	for id, sig := range sigs {
		if _, err := stmt.ExecContext(ctx, sig, id); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// UpsertMediaItemsBatch persists a slice of media items in a single prepared transaction,
// eliminating per-item fsync overhead and writer lock contention during large scans.
func (s *Store) UpsertMediaItemsBatch(ctx context.Context, items []MediaItem) error {
	if len(items) == 0 {
		return nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	stmt, err := tx.PrepareContext(ctx, upsertMediaItemSQL)
	if err != nil {
		return err
	}
	defer stmt.Close()

	for _, item := range items {
		if _, err := stmt.ExecContext(ctx, mediaItemUpsertArgs(item)...); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// SetMediaItemArtwork sets an item's poster or backdrop path (kind "poster" | "backdrop") and
// its locked field list. It returns ErrNotFound when no item has id.
func (s *Store) SetMediaItemArtwork(ctx context.Context, id, kind, path string, locked []string) error {
	column := ""
	switch kind {
	case "poster":
		column = "poster_path"
	case "backdrop":
		column = "backdrop_path"
	default:
		return errors.New("unknown artwork kind " + kind)
	}
	if locked == nil {
		locked = []string{}
	}
	lockedJSON, err := json.Marshal(locked)
	if err != nil {
		return err
	}
	res, err := s.db.ExecContext(ctx, `UPDATE media_items SET `+column+` = ?, locked_fields = ?,
		updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`, path, string(lockedJSON), id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// UpdateMediaItemMetadata saves admin-edited descriptive fields and the item's locked field list.
// It returns ErrNotFound when no item has item.ID.
func (s *Store) UpdateMediaItemMetadata(ctx context.Context, item MediaItem) error {
	var year sql.NullInt64
	if item.Year != nil {
		year = sql.NullInt64{Int64: int64(*item.Year), Valid: true}
	}
	locked := item.LockedFields
	if locked == nil {
		locked = []string{}
	}
	lockedJSON, err := json.Marshal(locked)
	if err != nil {
		return err
	}
	res, err := s.db.ExecContext(ctx, `
		UPDATE media_items SET
			title = ?, sort_title = ?, original_title = ?, year = ?,
			edition = ?, version_group_key = ?,
			overview = ?, tagline = ?, rating = ?, content_rating = ?, release_date = ?,
			rating_votes = CASE WHEN rating = ? THEN rating_votes END,
			genres_json = ?, studios_json = ?, directors_json = ?, writers_json = ?, cast_json = ?,
			locked_fields = ?,
			updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		WHERE id = ?
	`, item.Title, item.SortTitle, item.OriginalTitle, year,
		item.Edition, item.VersionGroupKey,
		item.Overview, item.Tagline, item.Rating, item.ContentRating, item.ReleaseDate,
		item.Rating,
		defaultJSONArray(item.GenresJSON), defaultJSONArray(item.StudiosJSON),
		defaultJSONArray(item.DirectorsJSON), defaultJSONArray(item.WritersJSON), defaultJSONArray(item.CastJSON),
		string(lockedJSON), item.ID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Store) DeleteMediaItemsByIDs(ctx context.Context, ids []string) (int64, error) {
	if len(ids) == 0 {
		return 0, nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()

	stmt, err := tx.PrepareContext(ctx, `DELETE FROM media_items WHERE id = ?`)
	if err != nil {
		return 0, err
	}
	defer stmt.Close()

	var deleted int64
	for _, id := range ids {
		res, err := stmt.ExecContext(ctx, id)
		if err != nil {
			return 0, err
		}
		n, _ := res.RowsAffected()
		deleted += n
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return deleted, nil
}

const mediaItemColumns = `id, library_id, kind, title, original_title, sort_title, year,
		       series_title, season_number, episode_number, absolute_episode_number, release_group,
		       edition, version_group_key,
		       file_path, file_size, file_mtime, container,
		       duration_ms, bitrate, video_codec, video_width, video_height, video_hdr,
		       audio_codec, audio_channels, audio_languages, streams_json, subtitles_json, chapters_json,
		       poster_path, backdrop_path,
		       overview, tagline, rating, genres_json,
		       content_rating, release_date, directors_json, writers_json, studios_json, cast_json,
		       tmdb_id, imdb_id, episode_tmdb_id, episode_imdb_id, metadata_version, locked_fields, sidecar_sig,
		       title_pending_since, probed_at, created_at, updated_at, rating_votes`

const mediaItemColumnsM = `m.id, m.library_id, m.kind, m.title, m.original_title, m.sort_title, m.year,
		       m.series_title, m.season_number, m.episode_number, m.absolute_episode_number, m.release_group,
		       m.edition, m.version_group_key,
		       m.file_path, m.file_size, m.file_mtime, m.container,
		       m.duration_ms, m.bitrate, m.video_codec, m.video_width, m.video_height, m.video_hdr,
		       m.audio_codec, m.audio_channels, m.audio_languages, m.streams_json, m.subtitles_json, m.chapters_json,
		       m.poster_path, m.backdrop_path,
		       m.overview, m.tagline, m.rating, m.genres_json,
		       m.content_rating, m.release_date, m.directors_json, m.writers_json, m.studios_json, m.cast_json,
		       m.tmdb_id, m.imdb_id, m.episode_tmdb_id, m.episode_imdb_id, m.metadata_version, m.locked_fields, m.sidecar_sig,
		       m.title_pending_since, m.probed_at, m.created_at, m.updated_at, m.rating_votes`

func (s *Store) GetMediaItem(ctx context.Context, id string) (MediaItem, error) {
	row := s.reader.QueryRowContext(ctx, `
		SELECT `+mediaItemColumns+`
		FROM media_items
		WHERE id = ?
	`, id)
	return scanMediaItem(row)
}

// mediaListSQL is a MediaListFilter turned into SQL, shared by the list itself and its letter index
// so both always see the same titles in the same order.
type mediaListSQL struct {
	from     string
	fromArgs []any
	where    string
	args     []any
	rank     string // search rank column, "0" without a text query
	score    string // external score column, empty for TMDB
	userID   string
	order    string
	scores   map[string]float64
}

// mediaListSQL builds the filter and order for f; nil means nothing can match.
func (s *Store) mediaListSQL(ctx context.Context, f MediaListFilter) (*mediaListSQL, error) {
	if f.RestrictLibraries && len(f.AllowedLibraryIDs) == 0 {
		return nil, nil
	}

	var where []string
	var args []any
	if f.LibraryID != "" {
		where = append(where, "m.library_id = ?")
		args = append(args, f.LibraryID)
	}
	if f.RestrictLibraries {
		placeholders := make([]string, len(f.AllowedLibraryIDs))
		for i, id := range f.AllowedLibraryIDs {
			placeholders[i] = "?"
			args = append(args, id)
		}
		where = append(where, "m.library_id IN ("+strings.Join(placeholders, ",")+")")
	}
	if f.Standalone {
		where = append(where, "m.kind != 'episode'")
	}
	if f.Kind != "" {
		where = append(where, "m.kind = ?")
		args = append(args, f.Kind)
	}
	// A text query ranks matches in Go (search_index.go); SQL then walks them in rank order
	// (h.key) and applies every other filter.
	fromSQL := "media_items m"
	rankColumn := "0"
	var fromArgs []any
	var scores map[string]float64
	q := strings.TrimSpace(f.Query)
	if q != "" {
		ids, sc, err := s.searchItemIDs(ctx, q, searchScope{
			libraryID:         f.LibraryID,
			allowedLibraryIDs: f.AllowedLibraryIDs,
			restrict:          f.RestrictLibraries,
			kind:              f.Kind,
		})
		if err != nil {
			return nil, err
		}
		if len(ids) == 0 {
			return nil, nil
		}
		idsJSON, err := json.Marshal(ids)
		if err != nil {
			return nil, err
		}
		fromSQL = "json_each(?) AS h CROSS JOIN media_items m"
		fromArgs = []any{string(idsJSON)}
		where = append(where, "m.id = h.value")
		rankColumn = "h.key"
		scores = sc
	}
	if genre := strings.TrimSpace(f.Genre); genre != "" {
		where = append(where, `m.genres_json LIKE ? COLLATE NOCASE`)
		args = append(args, `%"`+escapeJSONLike(genre)+`"%`)
	}
	if studio := strings.TrimSpace(f.Studio); studio != "" {
		where = append(where, `m.studios_json LIKE ? COLLATE NOCASE`)
		args = append(args, `%"`+escapeJSONLike(studio)+`"%`)
	}
	if person := strings.TrimSpace(f.Person); person != "" {
		pat := `%"` + escapeJSONLike(person) + `"%`
		where = append(where, `(m.cast_json LIKE ? COLLATE NOCASE OR m.directors_json LIKE ? COLLATE NOCASE OR m.writers_json LIKE ? COLLATE NOCASE)`)
		args = append(args, pat, pat, pat)
	}
	if cr := strings.TrimSpace(f.ContentRating); cr != "" {
		where = append(where, "m.content_rating = ? COLLATE NOCASE")
		args = append(args, cr)
	}
	if f.MaxContentRating != "" {
		if clause, rArgs := contentRatingSQLClause(effectiveContentRatingExpr("m"), f.MaxContentRating); clause != "" {
			where = append(where, clause)
			args = append(args, rArgs...)
		}
	}
	scoreSQL := externalScoreSQL(f.RatingSource, "movie")
	if f.MinRating > 0 {
		score := scoreSQL
		if score == "" {
			score = "m.rating"
		}
		where = append(where, score+" >= ?")
		args = append(args, f.MinRating)
	}
	if f.Year > 0 {
		where = append(where, "m.year = ?")
		args = append(args, f.Year)
	} else if f.Decade > 0 {
		where = append(where, "m.year >= ? AND m.year <= ?")
		args = append(args, f.Decade, f.Decade+9)
	}
	switch strings.ToLower(strings.TrimSpace(f.Resolution)) {
	case "4k":
		where = append(where, "(m.video_width >= 3200 OR m.video_height >= 2000)")
	case "1080p":
		where = append(where, "NOT (m.video_width >= 3200 OR m.video_height >= 2000) AND (m.video_width >= 1800 OR m.video_height >= 1000)")
	case "720p":
		where = append(where, "NOT (m.video_width >= 3200 OR m.video_height >= 2000) AND NOT (m.video_width >= 1800 OR m.video_height >= 1000) AND (m.video_width >= 1200 OR m.video_height >= 700)")
	}
	if f.HDR {
		where = append(where, "m.video_hdr != '' AND lower(m.video_hdr) != 'sdr'")
	}
	if f.DualAudio {
		where = append(where, "instr(m.audio_languages, ',') > 0")
	}
	if f.UserID != "" {
		switch strings.ToLower(strings.TrimSpace(f.Watched)) {
		case "watched":
			// Split the direct PK check from the sibling version-group lookup and repeat
			// s.version_group_key != '' so SQLite uses the partial idx_media_items_version_group
			// index instead of scanning the library in a nested loop over playback_progress.
			where = append(where, `(
				EXISTS (
					SELECT 1 FROM playback_progress p
					WHERE p.user_id = ? AND p.item_id = m.id AND p.completed = 1
				) OR (
					m.version_group_key != '' AND EXISTS (
						SELECT 1 FROM media_items s
						CROSS JOIN playback_progress p
						WHERE s.library_id = m.library_id
						  AND s.version_group_key = m.version_group_key
						  AND s.version_group_key != ''
						  AND p.user_id = ? AND p.item_id = s.id AND p.completed = 1
					)
				)
			)`)
			args = append(args, f.UserID, f.UserID)
		case "unwatched":
			where = append(where, `NOT EXISTS (
				SELECT 1 FROM playback_progress p
				WHERE p.user_id = ? AND p.item_id = m.id AND p.completed = 1
			) AND (
				m.version_group_key = '' OR NOT EXISTS (
					SELECT 1 FROM media_items s
					CROSS JOIN playback_progress p
					WHERE s.library_id = m.library_id
					  AND s.version_group_key = m.version_group_key
					  AND s.version_group_key != ''
					  AND p.user_id = ? AND p.item_id = s.id AND p.completed = 1
				)
			)`)
			args = append(args, f.UserID, f.UserID)
		}
	}
	if f.Favorite {
		// A favourite in any of its versions counts, as with Watched above.
		where = append(where, `(
			m.id IN (SELECT item_id FROM user_media_marks WHERE user_id = ? AND kind = 'favorite')
			OR (m.version_group_key != '' AND EXISTS (
				SELECT 1 FROM media_items s
				CROSS JOIN user_media_marks k
				WHERE s.library_id = m.library_id
				  AND s.version_group_key = m.version_group_key
				  AND s.version_group_key != ''
				  AND k.user_id = ? AND k.item_id = s.id AND k.kind = 'favorite'
			))
		)`)
		args = append(args, f.UserID, f.UserID)
	}

	whereSQL := ""
	if len(where) > 0 {
		whereSQL = "WHERE " + strings.Join(where, " AND ")
	}

	orderSQL := "ORDER BY sort_title COLLATE NOCASE ASC, season_number ASC, episode_number ASC"
	switch f.Sort {
	case "", "relevance":
		if q != "" {
			orderSQL = "ORDER BY _grank ASC"
		}
	case "recent":
		orderSQL = "ORDER BY created_at DESC, sort_title COLLATE NOCASE ASC"
	case "year":
		orderSQL = "ORDER BY COALESCE(year, 0) DESC, sort_title COLLATE NOCASE ASC"
	case "rating":
		orderSQL = "ORDER BY rating DESC, sort_title COLLATE NOCASE ASC"
		if scoreSQL != "" {
			orderSQL = "ORDER BY _score DESC, sort_title COLLATE NOCASE ASC"
		}
	}

	return &mediaListSQL{
		from: fromSQL, fromArgs: fromArgs, where: whereSQL, args: args,
		rank: rankColumn, score: scoreSQL, userID: f.UserID, order: orderSQL, scores: scores,
	}, nil
}

// rankedVersions is the CTE "ranked" holding the given columns of every match, with _rn = 1 on the
// version that stands for its group. It returns the CTE's arguments with it.
func (q *mediaListSQL) rankedVersions(columns string) (string, []any) {
	scoreColumn := q.score
	if scoreColumn == "" {
		scoreColumn = "m.rating"
	}

	queryArgs := append(append([]any{}, q.fromArgs...), q.args...)
	userProgressOrder := ""
	if q.userID != "" {
		userProgressOrder = `CASE WHEN EXISTS (
			SELECT 1 FROM playback_progress p
			WHERE p.item_id = filtered.id AND p.user_id = ? AND p.completed = 0 AND p.position_ms > 0
		) THEN 0 ELSE 1 END ASC,`
		queryArgs = append(queryArgs, q.userID)
	}

	cte := `
		WITH filtered AS (
			SELECT ` + columns + `,
			       ` + scoreColumn + ` AS _score,
			       ` + q.rank + ` AS _rank,
			       CASE WHEN m.version_group_key != '' THEN m.library_id || char(0) || m.version_group_key ELSE m.id END AS _vgroup
			FROM ` + q.from + ` ` + q.where + `
		),
		ranked AS (
			SELECT *,
			       ROW_NUMBER() OVER (
			           PARTITION BY _vgroup
			           ORDER BY
			               ` + userProgressOrder + `
			               (video_width * video_height) DESC,
			               bitrate DESC,
			               file_size DESC,
			               CASE WHEN edition = '' THEN 0 ELSE 1 END ASC,
			               id ASC
			       ) AS _rn,
			       COUNT(*) OVER (PARTITION BY _vgroup) AS _vcount,
			       MIN(_rank) OVER (PARTITION BY _vgroup) AS _grank
			FROM filtered
		)`
	return cte, queryArgs
}

func (s *Store) ListMediaItems(ctx context.Context, f MediaListFilter) ([]MediaItem, int, error) {
	if f.Limit <= 0 || f.Limit > 200 {
		f.Limit = 50
	}
	if f.Offset < 0 {
		f.Offset = 0
	}

	list, err := s.mediaListSQL(ctx, f)
	if err != nil {
		return nil, 0, err
	}
	if list == nil {
		return []MediaItem{}, 0, nil
	}

	var total int
	countSQL := `
		SELECT COUNT(DISTINCT CASE WHEN m.version_group_key != '' THEN m.library_id || char(0) || m.version_group_key ELSE m.id END)
		FROM ` + list.from + ` ` + list.where
	if err := s.reader.QueryRowContext(ctx, countSQL, append(append([]any{}, list.fromArgs...), list.args...)...).Scan(&total); err != nil {
		return nil, 0, err
	}

	cte, queryArgs := list.rankedVersions(mediaItemColumnsM)
	querySQL := cte + `
		SELECT ` + mediaItemColumns + `, _vcount
		FROM ranked
		WHERE _rn = 1
		` + list.order + `
		LIMIT ? OFFSET ?`

	queryArgs = append(queryArgs, f.Limit, f.Offset)
	rows, err := s.reader.QueryContext(ctx, querySQL, queryArgs...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	var items []MediaItem
	for rows.Next() {
		item, err := scanMediaItemWithVersionCount(rows)
		if err != nil {
			return nil, 0, err
		}
		item.SearchScore = list.scores[item.ID]
		items = append(items, item)
	}
	return items, total, rows.Err()
}

// MediaItemLetters indexes the titles ListMediaItems would return for f by first letter (Limit and
// Offset are ignored). It is nil when f is not sorted by title.
func (s *Store) MediaItemLetters(ctx context.Context, f MediaListFilter) ([]TitleLetter, error) {
	if !SortsByTitle(f.Sort, f.Query) {
		return nil, nil
	}
	list, err := s.mediaListSQL(ctx, f)
	if err != nil || list == nil {
		return nil, err
	}
	// Only what the version ranking and the order need: the full rows are far heavier.
	cte, args := list.rankedVersions(`m.id, m.sort_title, m.season_number, m.episode_number,
			       m.video_width, m.video_height, m.bitrate, m.file_size, m.edition`)
	titles, err := s.queryStrings(ctx, cte+`
		SELECT sort_title
		FROM ranked
		WHERE _rn = 1
		`+list.order, args...)
	if err != nil {
		return nil, err
	}
	return TitleLetters(titles), nil
}

// ListMediaItemVersions returns all media items sharing the same non-empty version_group_key
// within libraryID, ordered by edition (standard/unlabelled first, then alphabetically) and
// resolution/bitrate descending.
func (s *Store) ListMediaItemVersions(ctx context.Context, libraryID, versionGroupKey string) ([]MediaItem, error) {
	if libraryID == "" || versionGroupKey == "" {
		return nil, nil
	}
	rows, err := s.reader.QueryContext(ctx, `
		SELECT `+mediaItemColumns+`
		FROM media_items
		WHERE library_id = ? AND version_group_key = ? AND version_group_key != ''
		ORDER BY
			CASE WHEN edition = '' THEN 0 ELSE 1 END ASC,
			edition COLLATE NOCASE ASC,
			(video_width * video_height) DESC,
			bitrate DESC,
			file_size DESC,
			id ASC
	`, libraryID, versionGroupKey)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []MediaItem
	for rows.Next() {
		item, err := scanMediaItem(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func escapeJSONLike(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `"`, `\"`)
	return s
}

func decodeJSONStrings(raw string) []string {
	if raw == "" || raw == "[]" {
		return nil
	}
	var out []string
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		return nil
	}
	return out
}

func toLowerSet(list []string) map[string]struct{} {
	if len(list) == 0 {
		return nil
	}
	m := make(map[string]struct{}, len(list))
	for _, v := range list {
		if t := strings.ToLower(strings.TrimSpace(v)); t != "" {
			m[t] = struct{}{}
		}
	}
	return m
}

func countOverlap(a, b map[string]struct{}) int {
	if len(a) == 0 || len(b) == 0 {
		return 0
	}
	n := 0
	for k := range a {
		if _, ok := b[k]; ok {
			n++
		}
	}
	return n
}

func decodeCastNames(raw string) []string {
	if raw == "" || raw == "[]" {
		return nil
	}
	var people []struct {
		Name string `json:"name"`
	}
	if err := json.Unmarshal([]byte(raw), &people); err != nil {
		return nil
	}
	names := make([]string, 0, len(people))
	for _, p := range people {
		if n := strings.TrimSpace(p.Name); n != "" {
			names = append(names, n)
		}
	}
	return names
}

type similaritySeed struct {
	libraryID   string
	libraryKind string
	genres      map[string]struct{}
	directors   map[string]struct{}
	writers     map[string]struct{}
	studios     map[string]struct{}
	cast        map[string]struct{}
}

func scoreSimilarity(seed similaritySeed, candLibID, candLibKind, genresJSON, directorsJSON, writersJSON, studiosJSON, castJSON string) int {
	candGenres := toLowerSet(decodeJSONStrings(genresJSON))
	specificGenreOverlap := 0
	animationOverlap := false
	for g := range seed.genres {
		if _, ok := candGenres[g]; ok {
			if g == "animation" {
				animationOverlap = true
			} else {
				specificGenreOverlap++
			}
		}
	}

	dirOverlap := countOverlap(seed.directors, toLowerSet(decodeJSONStrings(directorsJSON)))
	writerOverlap := countOverlap(seed.writers, toLowerSet(decodeJSONStrings(writersJSON)))
	studioOverlap := countOverlap(seed.studios, toLowerSet(decodeJSONStrings(studiosJSON)))
	castOverlap := countOverlap(seed.cast, toLowerSet(decodeCastNames(castJSON)))
	if castOverlap > 3 {
		castOverlap = 3
	}

	nonAnimScore := specificGenreOverlap*3 + dirOverlap*5 + writerOverlap*3 + studioOverlap*2 + castOverlap*2
	contentScore := nonAnimScore
	if animationOverlap {
		// Generic "animation" gets weight 1; if it is the ONLY overlap across different library kinds, ignore it.
		if nonAnimScore > 0 || seed.libraryKind == "" || candLibKind == "" || strings.EqualFold(seed.libraryKind, candLibKind) {
			contentScore += 1
		}
	}
	if contentScore == 0 {
		return 0
	}
	if candLibID == seed.libraryID {
		contentScore += 1
	}
	return contentScore
}

// FindSimilarMedia scores local movies and series in accessible libraries by shared genres,
// directors, writers, studios, and cast without making any external network requests.
func (s *Store) FindSimilarMedia(ctx context.Context, seed MediaItem, allowedLibraryIDs []string, restrictLibraries bool, limit int, maxContentRating ...string) ([]MediaItem, []SeriesSummary, error) {
	if limit <= 0 || limit > 24 {
		limit = 12
	}
	if restrictLibraries && len(allowedLibraryIDs) == 0 {
		return []MediaItem{}, []SeriesSummary{}, nil
	}
	maxRating := ""
	if len(maxContentRating) > 0 {
		maxRating = maxContentRating[0]
	}

	libKinds := make(map[string]string)
	if kRows, err := s.reader.QueryContext(ctx, `SELECT id, kind FROM libraries`); err == nil {
		for kRows.Next() {
			var id, kind string
			if err := kRows.Scan(&id, &kind); err == nil {
				libKinds[id] = kind
			}
		}
		_ = kRows.Close()
	}

	simSeed := similaritySeed{
		libraryID:   seed.LibraryID,
		libraryKind: libKinds[seed.LibraryID],
		genres:      toLowerSet(decodeJSONStrings(seed.GenresJSON)),
		directors:   toLowerSet(decodeJSONStrings(seed.DirectorsJSON)),
		writers:     toLowerSet(decodeJSONStrings(seed.WritersJSON)),
		studios:     toLowerSet(decodeJSONStrings(seed.StudiosJSON)),
		cast:        toLowerSet(decodeCastNames(seed.CastJSON)),
	}

	// For episodes, recommend similar series; for movies/other, recommend similar non-episode items.
	if seed.Kind == "episode" {
		var where []string
		var args []any
		where = append(where, "m.kind = 'episode'", "m.series_title != ''")
		if seed.SeriesTitle != "" {
			where = append(where, "NOT (m.library_id = ? AND m.series_title = ? COLLATE NOCASE)")
			args = append(args, seed.LibraryID, seed.SeriesTitle)
		}
		if restrictLibraries {
			placeholders := make([]string, len(allowedLibraryIDs))
			for i, id := range allowedLibraryIDs {
				placeholders[i] = "?"
				args = append(args, id)
			}
			where = append(where, "m.library_id IN ("+strings.Join(placeholders, ",")+")")
		}
		if maxRating != "" {
			if clause, rArgs := contentRatingSQLClause(effectiveContentRatingExpr("m"), maxRating); clause != "" {
				where = append(where, clause)
				args = append(args, rArgs...)
			}
		}

		rows, err := s.reader.QueryContext(ctx, `
			SELECT
				m.library_id,
				l.kind,
				m.series_title,
				MAX(m.original_title) AS original_title,
				MIN(m.year) AS min_year,
				COUNT(DISTINCT COALESCE(m.season_number, 1)) AS season_count,
				COUNT(1) AS episode_count,
				MIN(m.id) AS rep_id,
				MAX(CASE WHEN m.poster_path != '' THEN 1 ELSE 0 END) AS has_poster,
				MAX(CASE WHEN m.backdrop_path != '' THEN 1 ELSE 0 END) AS has_backdrop,
				MAX(CASE WHEN instr(m.audio_languages, ',') > 0 THEN 1 ELSE 0 END) AS dual_audio,
				MAX(m.created_at) AS latest_added,
				COALESCE(MAX(NULLIF(m.genres_json, '[]')), '[]') AS genres_json,
				COALESCE(MAX(NULLIF(m.directors_json, '[]')), '[]') AS directors_json,
				COALESCE(MAX(NULLIF(m.writers_json, '[]')), '[]') AS writers_json,
				COALESCE(MAX(NULLIF(m.studios_json, '[]')), '[]') AS studios_json,
				COALESCE(MAX(NULLIF(m.cast_json, '[]')), '[]') AS cast_json,
				MAX(COALESCE((SELECT sr.rating FROM tmdb_show_ratings sr WHERE sr.tmdb_id = m.tmdb_id), m.rating)) AS rating,
				COALESCE(MAX(m.imdb_id), '') AS imdb_id,
				COALESCE(MAX(m.tmdb_id), '') AS tmdb_id
			FROM media_items m
			JOIN libraries l ON l.id = m.library_id
			WHERE `+strings.Join(where, " AND ")+`
			GROUP BY m.library_id, m.series_title COLLATE NOCASE
			LIMIT 250
		`, args...)
		if err != nil {
			return nil, nil, err
		}
		defer rows.Close()

		type scoredSeries struct {
			ss    SeriesSummary
			score int
		}
		var scored []scoredSeries
		for rows.Next() {
			var ss SeriesSummary
			var minYear sql.NullInt64
			var hasPoster, hasBackdrop, dualAudio int
			var latestStr, genresJSON, directorsJSON, writersJSON, studiosJSON, castJSON string
			if err := rows.Scan(
				&ss.LibraryID, &ss.LibraryKind, &ss.Title, &ss.OriginalTitle, &minYear,
				&ss.SeasonCount, &ss.EpisodeCount, &ss.RepresentativeItemID,
				&hasPoster, &hasBackdrop, &dualAudio, &latestStr,
				&genresJSON, &directorsJSON, &writersJSON, &studiosJSON, &castJSON,
				&ss.Rating, &ss.IMDBID, &ss.TMDBID,
			); err != nil {
				return nil, nil, err
			}
			if minYear.Valid && minYear.Int64 > 0 {
				v := int(minYear.Int64)
				ss.Year = &v
			}
			ss.HasPoster = hasPoster != 0
			ss.HasBackdrop = hasBackdrop != 0
			ss.DualAudio = dualAudio != 0
			ss.LatestAddedAt = parseTime(latestStr)

			sc := scoreSimilarity(simSeed, ss.LibraryID, ss.LibraryKind, genresJSON, directorsJSON, writersJSON, studiosJSON, castJSON)
			if sc > 0 {
				scored = append(scored, scoredSeries{ss: ss, score: sc})
			}
		}
		if err := rows.Err(); err != nil {
			return nil, nil, err
		}
		sort.SliceStable(scored, func(i, j int) bool {
			if scored[i].score != scored[j].score {
				return scored[i].score > scored[j].score
			}
			return scored[i].ss.LatestAddedAt.After(scored[j].ss.LatestAddedAt)
		})
		if len(scored) > limit {
			scored = scored[:limit]
		}
		out := make([]SeriesSummary, 0, len(scored))
		for _, item := range scored {
			out = append(out, item.ss)
		}
		if err := s.applySeriesOverrides(ctx, out); err != nil {
			return nil, nil, err
		}
		return []MediaItem{}, out, nil
	}

	var where []string
	var args []any
	where = append(where, "kind = ?", "id != ?")
	args = append(args, seed.Kind, seed.ID)
	if seed.VersionGroupKey != "" {
		where = append(where, "NOT (library_id = ? AND version_group_key = ?)")
		args = append(args, seed.LibraryID, seed.VersionGroupKey)
	}
	if restrictLibraries {
		placeholders := make([]string, len(allowedLibraryIDs))
		for i, id := range allowedLibraryIDs {
			placeholders[i] = "?"
			args = append(args, id)
		}
		where = append(where, "library_id IN ("+strings.Join(placeholders, ",")+")")
	}
	if maxRating != "" {
		if clause, rArgs := contentRatingSQLClause(effectiveContentRatingExpr("media_items"), maxRating); clause != "" {
			where = append(where, clause)
			args = append(args, rArgs...)
		}
	}

	rows, err := s.reader.QueryContext(ctx, `
		SELECT `+mediaItemColumns+`
		FROM media_items
		WHERE `+strings.Join(where, " AND ")+`
		ORDER BY rating DESC, created_at DESC
		LIMIT 250
	`, args...)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()

	type scoredItem struct {
		item  MediaItem
		score int
	}
	var scored []scoredItem
	seenGroups := make(map[string]struct{})
	for rows.Next() {
		cand, err := scanMediaItem(rows)
		if err != nil {
			return nil, nil, err
		}
		if cand.VersionGroupKey != "" {
			gk := cand.LibraryID + "\x00" + cand.VersionGroupKey
			if _, dup := seenGroups[gk]; dup {
				continue
			}
			seenGroups[gk] = struct{}{}
		}
		sc := scoreSimilarity(simSeed, cand.LibraryID, libKinds[cand.LibraryID], cand.GenresJSON, cand.DirectorsJSON, cand.WritersJSON, cand.StudiosJSON, cand.CastJSON)
		if sc > 0 {
			scored = append(scored, scoredItem{item: cand, score: sc})
		}
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}
	sort.SliceStable(scored, func(i, j int) bool {
		if scored[i].score != scored[j].score {
			return scored[i].score > scored[j].score
		}
		return scored[i].item.Rating > scored[j].item.Rating
	})
	if len(scored) > limit {
		scored = scored[:limit]
	}
	out := make([]MediaItem, 0, len(scored))
	for _, s := range scored {
		out = append(out, s.item)
	}
	return out, []SeriesSummary{}, nil
}

// GetLibraryFacets inspects indexed items in a library and returns the distinct genres,
// content ratings, release years, and video/audio capabilities available for filtering. A
// genre exists while at least one title uses it, so edited genres appear and disappear here.
// With a content-rating cap only titles under it contribute.
func (s *Store) GetLibraryFacets(ctx context.Context, libraryID string, maxContentRating ...string) (LibraryFacets, error) {
	facets := LibraryFacets{
		Genres:         []string{},
		ContentRatings: []string{},
		Years:          []int{},
	}

	capSQL := ""
	args := []any{libraryID}
	if len(maxContentRating) > 0 {
		if clause, rArgs := contentRatingSQLClause(effectiveContentRatingExpr("m"), maxContentRating[0]); clause != "" {
			capSQL = " AND " + clause
			args = append(args, rArgs...)
		}
	}

	// Episodes of a series with locked genres, content rating or year contribute the series'
	// edited values instead of their own (seriesField), matching what the series filters match.
	rows, err := s.reader.QueryContext(ctx, `
		SELECT `+seriesField("genres", "genres_json")+`, `+seriesField("content_rating", "content_rating")+`,
		       `+seriesField("year", "year")+`, m.video_width, m.video_height, m.video_hdr, m.audio_languages
		FROM media_items m
		`+seriesOverrideJoin+`
		WHERE m.library_id = ?`+capSQL+`
	`, args...)
	if err != nil {
		return facets, err
	}
	defer rows.Close()

	genreSet := make(map[string]string) // lower -> canonical display
	ratingSet := make(map[string]string)
	yearSet := make(map[int]struct{})

	for rows.Next() {
		var genresJSON, cert, hdr, audioLangs string
		var yr sql.NullInt64
		var width, height int
		if err := rows.Scan(&genresJSON, &cert, &yr, &width, &height, &hdr, &audioLangs); err != nil {
			return facets, err
		}
		for _, g := range decodeJSONStrings(genresJSON) {
			trimmed := strings.TrimSpace(g)
			if trimmed == "" {
				continue
			}
			low := strings.ToLower(trimmed)
			if _, exists := genreSet[low]; !exists {
				genreSet[low] = trimmed
			}
		}
		if trimmed := strings.TrimSpace(cert); trimmed != "" {
			low := strings.ToLower(trimmed)
			if _, exists := ratingSet[low]; !exists {
				ratingSet[low] = trimmed
			}
		}
		if yr.Valid && yr.Int64 > 1880 {
			yearSet[int(yr.Int64)] = struct{}{}
		}
		if width >= 3200 || height >= 2000 {
			facets.Has4K = true
		}
		if hdr != "" && !strings.EqualFold(hdr, "sdr") {
			facets.HasHDR = true
		}
		if strings.Contains(audioLangs, ",") {
			facets.HasDualAudio = true
		}
	}
	if err := rows.Err(); err != nil {
		return facets, err
	}

	for _, g := range genreSet {
		facets.Genres = append(facets.Genres, g)
	}
	sort.Slice(facets.Genres, func(i, j int) bool {
		return strings.ToLower(facets.Genres[i]) < strings.ToLower(facets.Genres[j])
	})

	for _, r := range ratingSet {
		facets.ContentRatings = append(facets.ContentRatings, r)
	}
	sort.Slice(facets.ContentRatings, func(i, j int) bool {
		return strings.ToLower(facets.ContentRatings[i]) < strings.ToLower(facets.ContentRatings[j])
	})

	for y := range yearSet {
		facets.Years = append(facets.Years, y)
	}
	sort.Slice(facets.Years, func(i, j int) bool {
		return facets.Years[i] > facets.Years[j]
	})

	return facets, nil
}

// ChapterSourceItem holds the minimal fields required to generate chapter still thumbnails.
type ChapterSourceItem struct {
	ID           string
	Title        string
	FilePath     string
	FileMtime    int64
	VideoHDR     string
	ChaptersJSON string
}

// ListItemsWithChapters returns all indexed media items that have non-empty chapter metadata.
func (s *Store) ListItemsWithChapters(ctx context.Context) ([]ChapterSourceItem, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT id, title, file_path, file_mtime, video_hdr, chapters_json
		FROM media_items
		WHERE chapters_json != '' AND chapters_json != '[]'
		ORDER BY created_at DESC, id ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []ChapterSourceItem
	for rows.Next() {
		var item ChapterSourceItem
		if err := rows.Scan(&item.ID, &item.Title, &item.FilePath, &item.FileMtime, &item.VideoHDR, &item.ChaptersJSON); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

// TrickplaySourceItem holds the minimal fields required to generate trickplay sprite sheets.
type TrickplaySourceItem struct {
	ID         string
	Title      string
	FilePath   string
	FileMtime  int64
	DurationMS int64
	VideoHDR   string
}

// ListItemsForTrickplay returns indexed video items with a known duration, newest first.
func (s *Store) ListItemsForTrickplay(ctx context.Context) ([]TrickplaySourceItem, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT id, title, file_path, file_mtime, duration_ms, video_hdr
		FROM media_items
		WHERE kind IN ('movie', 'episode', 'other') AND video_codec != '' AND duration_ms > 0
		ORDER BY created_at DESC, id ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []TrickplaySourceItem
	for rows.Next() {
		var item TrickplaySourceItem
		if err := rows.Scan(&item.ID, &item.Title, &item.FilePath, &item.FileMtime, &item.DurationMS, &item.VideoHDR); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

// ListAllMediaItemIDs returns the set of all live media_items IDs.
func (s *Store) ListAllMediaItemIDs(ctx context.Context) (map[string]struct{}, error) {
	rows, err := s.reader.QueryContext(ctx, `SELECT id FROM media_items`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	ids := make(map[string]struct{})
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids[id] = struct{}{}
	}
	return ids, rows.Err()
}

// HasIndexedPersonPhoto reports whether filename is referenced in any indexed media item's cast_json.
func (s *Store) HasIndexedPersonPhoto(ctx context.Context, filename string) (bool, error) {
	if filename == "" {
		return false, nil
	}
	var one int
	err := s.reader.QueryRowContext(ctx, `
		SELECT 1 FROM media_items WHERE instr(cast_json, ?) > 0
		UNION ALL
		SELECT 1 FROM series_overrides WHERE instr(cast_json, ?) > 0
		LIMIT 1
	`, filename, filename).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

func scanLibrary(row rowScanner) (Library, error) {
	var lib Library
	var addJSON, ignoreJSON, createdStr, updatedStr string
	if err := row.Scan(&lib.ID, &lib.Name, &lib.Kind, &lib.RootPath, &addJSON, &ignoreJSON, &lib.ItemCount, &createdStr, &updatedStr); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Library{}, ErrNotFound
		}
		return Library{}, err
	}
	lib.AdditionalPaths = decodeStringSliceJSON(addJSON)
	lib.IgnorePatterns = decodeStringSliceJSON(ignoreJSON)
	lib.CreatedAt = parseTime(createdStr)
	lib.UpdatedAt = parseTime(updatedStr)
	return lib, nil
}

func encodeStringSliceJSON(list []string) (string, error) {
	if len(list) == 0 {
		return "[]", nil
	}
	b, err := json.Marshal(list)
	if err != nil {
		return "[]", err
	}
	return string(b), nil
}

func decodeStringSliceJSON(raw string) []string {
	var out []string
	if raw != "" && raw != "[]" {
		_ = json.Unmarshal([]byte(raw), &out)
	}
	if out == nil {
		return []string{}
	}
	return out
}

func scanMediaItem(row rowScanner) (MediaItem, error) {
	return scanMediaItemCols(row, false)
}

func scanMediaItemWithVersionCount(row rowScanner) (MediaItem, error) {
	return scanMediaItemCols(row, true)
}

func scanMediaItemCols(row rowScanner, withVersionCount bool) (MediaItem, error) {
	var m MediaItem
	var year, season, episode, absEpisode sql.NullInt64
	var probedStr sql.NullString
	var createdStr, updatedStr, lockedJSON, pendingStr string
	var ratingVotes sql.NullInt64
	dest := []any{
		&m.ID, &m.LibraryID, &m.Kind, &m.Title, &m.OriginalTitle, &m.SortTitle, &year,
		&m.SeriesTitle, &season, &episode, &absEpisode, &m.ReleaseGroup,
		&m.Edition, &m.VersionGroupKey,
		&m.FilePath, &m.FileSize, &m.FileMtime, &m.Container,
		&m.DurationMS, &m.Bitrate, &m.VideoCodec, &m.VideoWidth, &m.VideoHeight, &m.VideoHDR,
		&m.AudioCodec, &m.AudioChannels, &m.AudioLanguages, &m.StreamsJSON, &m.SubtitlesJSON, &m.ChaptersJSON,
		&m.PosterPath, &m.BackdropPath,
		&m.Overview, &m.Tagline, &m.Rating, &m.GenresJSON,
		&m.ContentRating, &m.ReleaseDate, &m.DirectorsJSON, &m.WritersJSON, &m.StudiosJSON, &m.CastJSON,
		&m.TMDBID, &m.IMDBID, &m.EpisodeTMDBID, &m.EpisodeIMDBID, &m.MetadataVersion, &lockedJSON, &m.SidecarSig,
		&pendingStr, &probedStr, &createdStr, &updatedStr, &ratingVotes,
	}
	if withVersionCount {
		dest = append(dest, &m.VersionCount)
	}
	if err := row.Scan(dest...); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return MediaItem{}, ErrNotFound
		}
		return MediaItem{}, err
	}
	m.RatingVotes = nullInt64Ptr(ratingVotes)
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
	if absEpisode.Valid {
		v := int(absEpisode.Int64)
		m.AbsoluteEpisodeNumber = &v
	}
	if probedStr.Valid {
		t := parseTime(probedStr.String)
		m.ProbedAt = &t
	}
	m.LockedFields = decodeLockedFields(lockedJSON)
	if pendingStr != "" {
		t := parseTime(pendingStr)
		m.TitlePendingSince = &t
	}
	m.CreatedAt = parseTime(createdStr)
	m.UpdatedAt = parseTime(updatedStr)
	return m, nil
}

func decodeLockedFields(raw string) []string {
	var out []string
	if raw != "" && raw != "[]" {
		_ = json.Unmarshal([]byte(raw), &out)
	}
	return out
}
