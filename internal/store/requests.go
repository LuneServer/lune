package store

import (
	"context"
	"database/sql"
	"errors"
	"strconv"
	"strings"
	"time"
)

const (
	RequestStatusPending    = "pending"
	RequestStatusApproved   = "approved"
	RequestStatusProcessing = "processing"
	RequestStatusAvailable  = "available"
	RequestStatusDeclined   = "declined"
	RequestStatusFailed     = "failed"
)

// MediaRequest represents a user's request for a movie or TV/anime series.
type MediaRequest struct {
	ID              string
	UserID          string
	MediaType       string // "movie" | "tv"
	IsAnime         bool
	TMDBID          int
	TVDBID          int
	Title           string
	OriginalTitle   string
	Year            *int
	Overview        string
	PosterPath      string
	BackdropPath    string
	Status          string // "pending" | "approved" | "processing" | "available" | "declined" | "failed"
	StatusNote      string
	ExternalService string
	ExternalID      int
	ReviewedBy      string
	ReviewedAt      *time.Time
	CreatedAt       time.Time
	UpdatedAt       time.Time
}

// MediaRequestWithUser pairs a MediaRequest with the requesting user's identity.
type MediaRequestWithUser struct {
	MediaRequest
	Username    string
	DisplayName string
	// ReviewerName is the display name (else username) of ReviewedBy; empty when the request has
	// no reviewer or their account is gone.
	ReviewerName string
}

// LocalMediaMatch describes an existing catalog entry matched by TMDB ID.
type LocalMediaMatch struct {
	ItemID      string
	LibraryID   string
	SeriesTitle string
	Kind        string
}

const mediaRequestColumnsR = `
	r.id, r.user_id, r.media_type, r.is_anime, r.tmdb_id, r.tvdb_id,
	r.title, r.original_title, r.year, r.overview, r.poster_path, r.backdrop_path,
	r.status, r.status_note, r.external_service, r.external_id,
	r.reviewed_by, r.reviewed_at, r.created_at, r.updated_at
`

// mediaRequestWithUserSelect reads requests with who asked and who reviewed them, for
// scanMediaRequestWithUser.
const mediaRequestWithUserSelect = `
	SELECT ` + mediaRequestColumnsR + `, u.username, u.display_name,
	       COALESCE(NULLIF(TRIM(rv.display_name), ''), rv.username, '')
	FROM media_requests r
	JOIN users u ON u.id = r.user_id
	LEFT JOIN users rv ON rv.id = r.reviewed_by
`

// openRequestStatuses are the statuses a request can still be fulfilled from. A failed one (its
// title couldn't be sent to Radarr or Sonarr) is open too: it was approved, and an admin can try
// again. It is left out of the database's one-active-request index, so CreateRequest checks it.
const openRequestStatuses = `'pending','approved','processing','failed'`

// CreateMediaRequest inserts a new media request, returning ErrAlreadyExists if an active request
// for the same (media_type, tmdb_id) already exists.
func (s *Store) CreateMediaRequest(ctx context.Context, req MediaRequest) error {
	isAnime := 0
	if req.IsAnime {
		isAnime = 1
	}
	var yearVal sql.NullInt64
	if req.Year != nil && *req.Year > 0 {
		yearVal = sql.NullInt64{Int64: int64(*req.Year), Valid: true}
	}
	var reviewedBy sql.NullString
	if req.ReviewedBy != "" {
		reviewedBy = sql.NullString{String: req.ReviewedBy, Valid: true}
	}
	var reviewedAt sql.NullString
	if req.ReviewedAt != nil {
		reviewedAt = sql.NullString{String: formatTime(*req.ReviewedAt), Valid: true}
	}

	_, err := s.db.ExecContext(ctx, `
		INSERT INTO media_requests (
			id, user_id, media_type, is_anime, tmdb_id, tvdb_id,
			title, original_title, year, overview, poster_path, backdrop_path,
			status, status_note, external_service, external_id,
			reviewed_by, reviewed_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, req.ID, req.UserID, req.MediaType, isAnime, req.TMDBID, req.TVDBID,
		req.Title, req.OriginalTitle, yearVal, req.Overview, req.PosterPath, req.BackdropPath,
		req.Status, req.StatusNote, req.ExternalService, req.ExternalID,
		reviewedBy, reviewedAt)
	if err != nil && containsUnique(err.Error()) {
		return ErrAlreadyExists
	}
	return err
}

// GetMediaRequest retrieves a single media request joined with its requesting user.
func (s *Store) GetMediaRequest(ctx context.Context, id string) (MediaRequestWithUser, error) {
	row := s.reader.QueryRowContext(ctx, mediaRequestWithUserSelect+` WHERE r.id = ?`, id)
	return scanMediaRequestWithUser(row)
}

// MediaRequestFilter selects a page of media requests.
type MediaRequestFilter struct {
	UserID   string   // only this person's requests; empty = everyone's
	Statuses []string // any of these stored statuses; empty = all
	Limit    int      // 1-200, else 100
	Offset   int
	// NeedsAttentionFirst puts failed requests first, then pending ones, then the rest (newest
	// first within each).
	NeedsAttentionFirst bool
}

// ListMediaRequests lists media requests optionally filtered by user_id and/or status, ordered newest first.
func (s *Store) ListMediaRequests(ctx context.Context, userIDFilter, statusFilter string, limit int) ([]MediaRequestWithUser, error) {
	f := MediaRequestFilter{UserID: userIDFilter, Limit: limit}
	if statusFilter != "" {
		f.Statuses = []string{statusFilter}
	}
	out, _, err := s.ListMediaRequestsPage(ctx, f)
	return out, err
}

// ListMediaRequestsPage lists the requests matching f, and whether more follow this page.
func (s *Store) ListMediaRequestsPage(ctx context.Context, f MediaRequestFilter) ([]MediaRequestWithUser, bool, error) {
	if f.Limit <= 0 || f.Limit > 200 {
		f.Limit = 100
	}
	var where []string
	var args []any
	if f.UserID != "" {
		where = append(where, "r.user_id = ?")
		args = append(args, f.UserID)
	}
	if len(f.Statuses) > 0 {
		where = append(where, "r.status IN (?"+strings.Repeat(",?", len(f.Statuses)-1)+")")
		for _, st := range f.Statuses {
			args = append(args, st)
		}
	}
	query := mediaRequestWithUserSelect
	if len(where) > 0 {
		query += " WHERE " + strings.Join(where, " AND ")
	}
	query += " ORDER BY "
	if f.NeedsAttentionFirst {
		query += "CASE r.status WHEN 'failed' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END, "
	}
	query += "r.created_at DESC, r.id LIMIT ? OFFSET ?"
	args = append(args, f.Limit+1, max(f.Offset, 0))

	rows, err := s.reader.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()

	out := make([]MediaRequestWithUser, 0)
	for rows.Next() {
		item, err := scanMediaRequestWithUser(rows)
		if err != nil {
			return nil, false, err
		}
		out = append(out, item)
	}
	if err := rows.Err(); err != nil {
		return nil, false, err
	}
	if len(out) > f.Limit {
		return out[:f.Limit], true, nil
	}
	return out, false, nil
}

// CountMediaRequestsByStatus returns how many requests are stored under each status, for one
// person or (empty userID) everyone. Statuses without any are left out.
func (s *Store) CountMediaRequestsByStatus(ctx context.Context, userID string) (map[string]int, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT status, COUNT(1) FROM media_requests
		WHERE ? = '' OR user_id = ?
		GROUP BY status
	`, userID, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make(map[string]int)
	for rows.Next() {
		var status string
		var n int
		if err := rows.Scan(&status, &n); err != nil {
			return nil, err
		}
		out[status] = n
	}
	return out, rows.Err()
}

// CountPendingRequests returns the total number of requests currently in 'pending' status.
func (s *Store) CountPendingRequests(ctx context.Context) (int, error) {
	var n int
	if err := s.reader.QueryRowContext(ctx, `SELECT COUNT(1) FROM media_requests WHERE status = 'pending'`).Scan(&n); err != nil {
		return 0, err
	}
	return n, nil
}

// ErrRequestChanged means a request no longer has the status an update was meant for.
var ErrRequestChanged = errors.New("media request status changed")

// MediaRequestStatusUpdate specifies fields to update on a media request.
type MediaRequestStatusUpdate struct {
	// From limits the update to a request that still has one of these statuses; otherwise nothing is
	// written and the answer is ErrRequestChanged. Empty updates it whatever its status.
	From            []string
	Status          string
	StatusNote      string
	ExternalService string
	ExternalID      int
	ReviewedBy      string
	ReviewedAt      *time.Time
	IsAnime         *bool
}

// UpdateMediaRequestStatus updates the status, review metadata, external service linkage,
// and optional anime classification of a media request.
func (s *Store) UpdateMediaRequestStatus(ctx context.Context, id string, upd MediaRequestStatusUpdate) error {
	sets := []string{
		"status = ?",
		"status_note = ?",
		"updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
	}
	args := []any{upd.Status, upd.StatusNote}

	if upd.ExternalService != "" {
		sets = append(sets, "external_service = ?")
		args = append(args, upd.ExternalService)
	}
	if upd.ExternalID > 0 {
		sets = append(sets, "external_id = ?")
		args = append(args, upd.ExternalID)
	}
	if upd.ReviewedBy != "" {
		sets = append(sets, "reviewed_by = ?")
		args = append(args, upd.ReviewedBy)
	}
	if upd.ReviewedAt != nil {
		sets = append(sets, "reviewed_at = ?")
		args = append(args, formatTime(*upd.ReviewedAt))
	}
	if upd.IsAnime != nil {
		v := 0
		if *upd.IsAnime {
			v = 1
		}
		sets = append(sets, "is_anime = ?")
		args = append(args, v)
	}

	where := " WHERE id = ?"
	args = append(args, id)
	if len(upd.From) > 0 {
		where += " AND status IN (?" + strings.Repeat(",?", len(upd.From)-1) + ")"
		for _, st := range upd.From {
			args = append(args, st)
		}
	}
	res, err := s.db.ExecContext(ctx, "UPDATE media_requests SET "+strings.Join(sets, ", ")+where, args...)
	if err != nil {
		if containsUnique(err.Error()) {
			return ErrAlreadyExists
		}
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		if len(upd.From) > 0 {
			return ErrRequestChanged
		}
		return ErrNotFound
	}
	return nil
}

// SetMediaRequestExternal records where a request was sent, leaving its status alone.
func (s *Store) SetMediaRequestExternal(ctx context.Context, id, service string, externalID int) error {
	_, err := s.db.ExecContext(ctx, `
		UPDATE media_requests SET external_service = ?, external_id = ? WHERE id = ?
	`, service, externalID, id)
	return err
}

// ListOpenMediaRequests returns every open request (see openRequestStatuses), oldest first.
func (s *Store) ListOpenMediaRequests(ctx context.Context) ([]MediaRequest, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT `+mediaRequestColumnsR+`
		FROM media_requests r
		WHERE r.status IN (`+openRequestStatuses+`)
		ORDER BY r.created_at, r.id
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []MediaRequest
	for rows.Next() {
		req, err := scanMediaRequest(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, req)
	}
	return out, rows.Err()
}

// DeleteMediaRequest permanently removes a media request by ID.
func (s *Store) DeleteMediaRequest(ctx context.Context, id string) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM media_requests WHERE id = ?`, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// FindActiveRequestsByTMDB returns the open request (see openRequestStatuses) for each tmdb_id of
// the given mediaType ('movie' or 'tv'). When a title has several, one still in progress wins over
// a failed one, then the newest.
func (s *Store) FindActiveRequestsByTMDB(ctx context.Context, mediaType string, tmdbIDs []int) (map[int]MediaRequest, error) {
	out := make(map[int]MediaRequest)
	if len(tmdbIDs) == 0 {
		return out, nil
	}
	placeholders := make([]string, len(tmdbIDs))
	args := make([]any, 0, len(tmdbIDs)+1)
	args = append(args, mediaType)
	for i, id := range tmdbIDs {
		placeholders[i] = "?"
		args = append(args, id)
	}

	rows, err := s.reader.QueryContext(ctx, `
		SELECT `+mediaRequestColumnsR+`
		FROM media_requests r
		WHERE r.media_type = ?
		  AND r.status IN (`+openRequestStatuses+`)
		  AND r.tmdb_id IN (`+strings.Join(placeholders, ",")+`)
		ORDER BY CASE r.status WHEN 'failed' THEN 0 ELSE 1 END, r.created_at
	`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		req, err := scanMediaRequest(rows)
		if err != nil {
			return nil, err
		}
		out[req.TMDBID] = req
	}
	return out, rows.Err()
}

// FindFailedRequest returns userID's newest failed request for a title, or ErrNotFound.
func (s *Store) FindFailedRequest(ctx context.Context, userID, mediaType string, tmdbID int) (MediaRequest, error) {
	row := s.reader.QueryRowContext(ctx, `
		SELECT `+mediaRequestColumnsR+`
		FROM media_requests r
		WHERE r.user_id = ? AND r.media_type = ? AND r.tmdb_id = ? AND r.status = 'failed'
		ORDER BY r.created_at DESC
		LIMIT 1
	`, userID, mediaType, tmdbID)
	return scanMediaRequest(row)
}

// FindLocalMediaByTMDB returns existing local catalog items matching any of tmdbIDs,
// scoped to the user's allowed libraries when restrictLibraries is true.
func (s *Store) FindLocalMediaByTMDB(ctx context.Context, tmdbIDs []int, allowedLibraryIDs []string, restrictLibraries bool) (map[int]LocalMediaMatch, error) {
	return s.FindLocalMediaByTMDBAndType(ctx, "", tmdbIDs, allowedLibraryIDs, restrictLibraries)
}

// FindLocalMediaByTMDBAndType returns existing local catalog items matching tmdbIDs and an optional
// mediaType ("movie" -> kind='movie', "tv" -> kind='episode', empty -> any).
func (s *Store) FindLocalMediaByTMDBAndType(ctx context.Context, mediaType string, tmdbIDs []int, allowedLibraryIDs []string, restrictLibraries bool) (map[int]LocalMediaMatch, error) {
	out := make(map[int]LocalMediaMatch)
	if len(tmdbIDs) == 0 {
		return out, nil
	}
	if restrictLibraries && len(allowedLibraryIDs) == 0 {
		return out, nil
	}

	idPlaceholders := make([]string, len(tmdbIDs))
	args := make([]any, 0, len(tmdbIDs)+len(allowedLibraryIDs)+1)
	for i, id := range tmdbIDs {
		idPlaceholders[i] = "?"
		args = append(args, strconv.Itoa(id))
	}

	where := []string{"tmdb_id IN (" + strings.Join(idPlaceholders, ",") + ")"}
	switch mediaType {
	case "movie":
		where = append(where, "kind = 'movie'")
	case "tv":
		where = append(where, "kind = 'episode'")
	}
	if restrictLibraries {
		libPlaceholders := make([]string, len(allowedLibraryIDs))
		for i, lid := range allowedLibraryIDs {
			libPlaceholders[i] = "?"
			args = append(args, lid)
		}
		where = append(where, "library_id IN ("+strings.Join(libPlaceholders, ",")+")")
	}

	rows, err := s.reader.QueryContext(ctx, `
		SELECT tmdb_id, id, library_id, series_title, kind
		FROM media_items
		WHERE `+strings.Join(where, " AND ")+`
		ORDER BY created_at DESC
	`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var tmdbStr string
		var m LocalMediaMatch
		if err := rows.Scan(&tmdbStr, &m.ItemID, &m.LibraryID, &m.SeriesTitle, &m.Kind); err != nil {
			return nil, err
		}
		id, err := strconv.Atoi(strings.TrimSpace(tmdbStr))
		if err != nil || id <= 0 {
			continue
		}
		if _, exists := out[id]; !exists {
			out[id] = m
		}
	}
	return out, rows.Err()
}

// CatalogIMDbIDsByTMDB returns the IMDb ID the catalog already knows for each TMDB ID of the
// given mediaType ("movie" -> movies, "tv" -> a series via its episodes). It ignores library
// ACLs: an IMDb ID is public TMDB data, used only to look up a title's cached ratings.
func (s *Store) CatalogIMDbIDsByTMDB(ctx context.Context, mediaType string, tmdbIDs []int) (map[int]string, error) {
	out := make(map[int]string)
	kind := ""
	switch mediaType {
	case "movie":
		kind = "movie"
	case "tv":
		kind = "episode"
	}
	if kind == "" || len(tmdbIDs) == 0 {
		return out, nil
	}
	placeholders := make([]string, len(tmdbIDs))
	args := make([]any, 0, len(tmdbIDs)+1)
	args = append(args, kind)
	for i, id := range tmdbIDs {
		placeholders[i] = "?"
		args = append(args, strconv.Itoa(id))
	}
	rows, err := s.reader.QueryContext(ctx, `
		SELECT tmdb_id, MAX(LOWER(TRIM(imdb_id)))
		FROM media_items
		WHERE kind = ? AND tmdb_id IN (`+strings.Join(placeholders, ",")+`) AND TRIM(imdb_id) != ''
		GROUP BY tmdb_id
	`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var tmdbStr, imdbID string
		if err := rows.Scan(&tmdbStr, &imdbID); err != nil {
			return nil, err
		}
		if id, err := strconv.Atoi(strings.TrimSpace(tmdbStr)); err == nil && id > 0 && imdbID != "" {
			out[id] = imdbID
		}
	}
	return out, rows.Err()
}

// MarkRequestsAvailableByTMDB transitions any open (see openRequestStatuses)
// media requests matching tmdbID (and optional mediaType) to 'available'.
func (s *Store) MarkRequestsAvailableByTMDB(ctx context.Context, tmdbID int, mediaType ...string) (int64, error) {
	reqs, err := s.MarkRequestsAvailableByTMDBReturning(ctx, tmdbID, mediaType...)
	return int64(len(reqs)), err
}

// MarkRequestsAvailableByTMDBReturning transitions any open (see openRequestStatuses)
// media requests matching tmdbID (and optional mediaType) to 'available' and returns the
// transitioned requests with their requesting user's identity. A failed request's error note is
// cleared with it.
func (s *Store) MarkRequestsAvailableByTMDBReturning(ctx context.Context, tmdbID int, mediaType ...string) ([]MediaRequestWithUser, error) {
	if tmdbID <= 0 {
		return nil, nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	where := ` WHERE r.tmdb_id = ? AND r.status IN (` + openRequestStatuses + `)`
	args := []any{tmdbID}
	if len(mediaType) > 0 && mediaType[0] != "" {
		where += ` AND r.media_type = ?`
		args = append(args, mediaType[0])
	}
	rows, err := tx.QueryContext(ctx, mediaRequestWithUserSelect+where, args...)
	if err != nil {
		return nil, err
	}

	var matched []MediaRequestWithUser
	for rows.Next() {
		r, err := scanMediaRequestWithUser(rows)
		if err != nil {
			rows.Close()
			return nil, err
		}
		matched = append(matched, r)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	if len(matched) == 0 {
		return nil, nil
	}

	if _, err := tx.ExecContext(ctx, `
		UPDATE media_requests AS r
		SET status = 'available',
		    status_note = '',
		    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	`+where, args...); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}

	now := time.Now().UTC()
	for i := range matched {
		matched[i].Status = RequestStatusAvailable
		matched[i].StatusNote = ""
		matched[i].UpdatedAt = now
	}
	return matched, nil
}

func scanMediaRequest(row rowScanner) (MediaRequest, error) {
	var r MediaRequest
	var isAnime int
	var year sql.NullInt64
	var reviewedBy, reviewedAt sql.NullString
	var createdStr, updatedStr string
	if err := row.Scan(
		&r.ID, &r.UserID, &r.MediaType, &isAnime, &r.TMDBID, &r.TVDBID,
		&r.Title, &r.OriginalTitle, &year, &r.Overview, &r.PosterPath, &r.BackdropPath,
		&r.Status, &r.StatusNote, &r.ExternalService, &r.ExternalID,
		&reviewedBy, &reviewedAt, &createdStr, &updatedStr,
	); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return MediaRequest{}, ErrNotFound
		}
		return MediaRequest{}, err
	}
	r.IsAnime = isAnime != 0
	if year.Valid && year.Int64 > 0 {
		y := int(year.Int64)
		r.Year = &y
	}
	r.ReviewedBy = reviewedBy.String
	if reviewedAt.Valid && reviewedAt.String != "" {
		t := parseTime(reviewedAt.String)
		r.ReviewedAt = &t
	}
	r.CreatedAt = parseTime(createdStr)
	r.UpdatedAt = parseTime(updatedStr)
	return r, nil
}

func scanMediaRequestWithUser(row rowScanner) (MediaRequestWithUser, error) {
	var r MediaRequestWithUser
	var isAnime int
	var year sql.NullInt64
	var reviewedBy, reviewedAt sql.NullString
	var createdStr, updatedStr string
	if err := row.Scan(
		&r.ID, &r.UserID, &r.MediaType, &isAnime, &r.TMDBID, &r.TVDBID,
		&r.Title, &r.OriginalTitle, &year, &r.Overview, &r.PosterPath, &r.BackdropPath,
		&r.Status, &r.StatusNote, &r.ExternalService, &r.ExternalID,
		&reviewedBy, &reviewedAt, &createdStr, &updatedStr,
		&r.Username, &r.DisplayName, &r.ReviewerName,
	); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return MediaRequestWithUser{}, ErrNotFound
		}
		return MediaRequestWithUser{}, err
	}
	r.IsAnime = isAnime != 0
	if year.Valid && year.Int64 > 0 {
		y := int(year.Int64)
		r.Year = &y
	}
	r.ReviewedBy = reviewedBy.String
	if reviewedAt.Valid && reviewedAt.String != "" {
		t := parseTime(reviewedAt.String)
		r.ReviewedAt = &t
	}
	r.CreatedAt = parseTime(createdStr)
	r.UpdatedAt = parseTime(updatedStr)
	return r, nil
}
