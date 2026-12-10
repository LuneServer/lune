package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// MediaIdentityKeys returns ordered logical identity keys (strongest to weakest) for a movie or
// episode so watch progress, marks, and item identity survive file replacements and renames.
// Returns nil for non-movie/non-episode items or items with insufficient metadata.
func MediaIdentityKeys(item MediaItem) []string {
	var keys []string
	add := func(k string) {
		if k != "" {
			keys = append(keys, k)
		}
	}

	switch item.Kind {
	case "movie":
		if id := strings.TrimSpace(item.TMDBID); id != "" {
			add("movie:tmdb:" + id)
		}
		if id := strings.ToLower(strings.TrimSpace(item.IMDBID)); id != "" {
			add("movie:imdb:" + id)
		}
		if norm := NormalizeSeriesKey(item.Title); norm != "" {
			if item.Year != nil && *item.Year > 0 {
				add("movie:title:" + norm + ":" + strconv.Itoa(*item.Year))
			} else {
				add("movie:title:" + norm)
			}
		}

	case "episode":
		hasSE := item.SeasonNumber != nil && item.EpisodeNumber != nil
		seSuffix := ""
		if hasSE {
			seSuffix = fmt.Sprintf(":s%de%d", *item.SeasonNumber, *item.EpisodeNumber)
		}
		if hasSE {
			if id := strings.TrimSpace(item.TMDBID); id != "" {
				add("episode:tmdb:" + id + seSuffix)
			}
		}
		if id := strings.TrimSpace(item.EpisodeTMDBID); id != "" {
			add("episode:etmdb:" + id)
		}
		if hasSE {
			if id := strings.ToLower(strings.TrimSpace(item.IMDBID)); id != "" {
				add("episode:imdb:" + id + seSuffix)
			}
		}
		if id := strings.ToLower(strings.TrimSpace(item.EpisodeIMDBID)); id != "" {
			add("episode:eimdb:" + id)
		}
		if hasSE {
			if norm := NormalizeSeriesKey(item.SeriesTitle); norm != "" {
				add("episode:title:" + norm + seSuffix)
			}
		}
	}

	return keys
}

// ComputeVersionGroupKey returns the primary logical grouping key for multi-version
// deduplication of a movie or episode within a library, or "" if the item cannot be grouped.
// Movies group only by a TMDB or IMDb ID: two unmatched films that merely share a title and
// year (home videos, remakes nobody identified) must stay separate cards. Episodes may still
// group by series title + season/episode, because series grouping already uses the title.
func ComputeVersionGroupKey(item MediaItem) string {
	for _, k := range MediaIdentityKeys(item) {
		if strings.HasPrefix(k, "movie:title:") {
			continue
		}
		return k
	}
	return ""
}

// VersionGroupBackfillRow is the minimal media item state needed to recompute edition and
// version_group_key without re-probing or re-enriching.
type VersionGroupBackfillRow struct {
	Item            MediaItem
	RootPath        string
	AdditionalPaths []string
	LibKind         string
	OldEdition      string
	OldKey          string
}

// AllPaths returns the ordered root paths of the row's library.
func (r VersionGroupBackfillRow) AllPaths() []string {
	return Library{RootPath: r.RootPath, AdditionalPaths: r.AdditionalPaths}.AllPaths()
}

// ListVersionGroupBackfillRows returns every movie and episode with its library roots and kind.
func (s *Store) ListVersionGroupBackfillRows(ctx context.Context) ([]VersionGroupBackfillRow, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT m.id, m.library_id, m.kind, m.title, m.year, m.series_title, m.season_number, m.episode_number,
		       m.tmdb_id, m.imdb_id, m.episode_tmdb_id, m.episode_imdb_id, m.file_path, m.locked_fields,
		       m.edition, m.version_group_key, l.root_path, l.additional_paths_json, l.kind
		FROM media_items m
		JOIN libraries l ON l.id = m.library_id
		WHERE m.kind IN ('movie', 'episode')
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []VersionGroupBackfillRow
	for rows.Next() {
		var r VersionGroupBackfillRow
		var year, season, episode sql.NullInt64
		var locked, addPathsJSON string
		if err := rows.Scan(&r.Item.ID, &r.Item.LibraryID, &r.Item.Kind, &r.Item.Title, &year, &r.Item.SeriesTitle,
			&season, &episode, &r.Item.TMDBID, &r.Item.IMDBID, &r.Item.EpisodeTMDBID, &r.Item.EpisodeIMDBID,
			&r.Item.FilePath, &locked, &r.OldEdition, &r.OldKey, &r.RootPath, &addPathsJSON, &r.LibKind); err != nil {
			return nil, err
		}
		r.AdditionalPaths = decodeStringSliceJSON(addPathsJSON)
		if year.Valid {
			v := int(year.Int64)
			r.Item.Year = &v
		}
		if season.Valid {
			v := int(season.Int64)
			r.Item.SeasonNumber = &v
		}
		if episode.Valid {
			v := int(episode.Int64)
			r.Item.EpisodeNumber = &v
		}
		r.Item.LockedFields = decodeLockedFields(locked)
		r.Item.Edition = r.OldEdition
		out = append(out, r)
	}
	return out, rows.Err()
}

// VersionGroupUpdate sets an item's edition and version_group_key.
type VersionGroupUpdate struct {
	ID, Edition, Key string
}

// ApplyVersionGroupUpdates writes edition/version_group_key changes in batched transactions.
// It touches no other column (not even updated_at), so it never looks like a metadata change.
func (s *Store) ApplyVersionGroupUpdates(ctx context.Context, updates []VersionGroupUpdate) error {
	const batch = 500
	for start := 0; start < len(updates); start += batch {
		end := min(start+batch, len(updates))
		tx, err := s.db.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		stmt, err := tx.PrepareContext(ctx, `UPDATE media_items SET edition = ?, version_group_key = ? WHERE id = ?`)
		if err != nil {
			_ = tx.Rollback()
			return err
		}
		for _, u := range updates[start:end] {
			if _, err := stmt.ExecContext(ctx, u.Edition, u.Key, u.ID); err != nil {
				_ = stmt.Close()
				_ = tx.Rollback()
				return err
			}
		}
		_ = stmt.Close()
		if err := tx.Commit(); err != nil {
			return err
		}
	}
	return nil
}

// GetMediaItemsByIDs fetches full media item rows for the given IDs.
func (s *Store) GetMediaItemsByIDs(ctx context.Context, ids []string) ([]MediaItem, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	const chunkSize = 500
	out := make([]MediaItem, 0, len(ids))
	for start := 0; start < len(ids); start += chunkSize {
		end := min(start+chunkSize, len(ids))
		chunk := ids[start:end]
		placeholders := make([]string, len(chunk))
		args := make([]any, len(chunk))
		for i, id := range chunk {
			placeholders[i] = "?"
			args[i] = id
		}
		rows, err := s.reader.QueryContext(ctx, `
			SELECT `+mediaItemColumns+`
			FROM media_items
			WHERE id IN (`+strings.Join(placeholders, ",")+`)
		`, args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			item, err := scanMediaItem(rows)
			if err != nil {
				rows.Close()
				return nil, err
			}
			out = append(out, item)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, err
		}
		rows.Close()
	}
	return out, nil
}

const replaceMediaItemByIDSQL = `
	UPDATE media_items SET
		library_id              = ?,
		kind                    = ?,
		title                   = ?,
		original_title          = ?,
		sort_title              = ?,
		year                    = ?,
		series_title            = ?,
		season_number           = ?,
		episode_number          = ?,
		absolute_episode_number = ?,
		release_group           = ?,
		edition                 = ?,
		version_group_key       = ?,
		file_path               = ?,
		file_size               = ?,
		file_mtime              = ?,
		container               = ?,
		duration_ms             = ?,
		bitrate                 = ?,
		video_codec             = ?,
		video_width             = ?,
		video_height            = ?,
		video_hdr               = ?,
		audio_codec             = ?,
		audio_channels          = ?,
		audio_languages         = ?,
		streams_json            = ?,
		subtitles_json          = ?,
		chapters_json           = ?,
		poster_path             = ?,
		backdrop_path           = ?,
		overview                = ?,
		tagline                 = ?,
		rating                  = ?,
		rating_votes            = CASE WHEN rating = ? THEN COALESCE(?, rating_votes) ELSE ? END,
		genres_json             = ?,
		content_rating          = ?,
		release_date            = ?,
		directors_json          = ?,
		writers_json            = ?,
		studios_json            = ?,
		cast_json               = ?,
		tmdb_id                 = ?,
		imdb_id                 = ?,
		episode_tmdb_id         = ?,
		episode_imdb_id         = ?,
		metadata_version        = ?,
		sidecar_sig             = CASE WHEN ? = '' THEN media_items.sidecar_sig ELSE ? END,
		probed_at               = ?,
		title_pending_since     = CASE
			WHEN ? = '' THEN ''
			WHEN media_items.title_pending_since != '' THEN media_items.title_pending_since
			ELSE ? END,
		updated_at              = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	WHERE id = ?
`

// ReplaceMediaItemByID updates an existing media_items row in place (including its file_path)
// when a scan detects that a missing file was replaced by a new version of the same title.
// Because the row ID is preserved, playback_progress, user_media_marks, locked_fields, and
// created_at stay intact.
func (s *Store) ReplaceMediaItemByID(ctx context.Context, item MediaItem) error {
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

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	res, err := tx.ExecContext(ctx, replaceMediaItemByIDSQL,
		item.LibraryID, item.Kind, item.Title, item.OriginalTitle, item.SortTitle, year,
		item.SeriesTitle, season, episode, absEpisode, item.ReleaseGroup,
		item.Edition, item.VersionGroupKey,
		item.FilePath, item.FileSize, item.FileMtime, item.Container,
		item.DurationMS, item.Bitrate, item.VideoCodec, item.VideoWidth, item.VideoHeight, item.VideoHDR,
		item.AudioCodec, item.AudioChannels, item.AudioLanguages,
		defaultJSONArray(item.StreamsJSON), defaultJSONArray(item.SubtitlesJSON), defaultJSONArray(item.ChaptersJSON),
		item.PosterPath, item.BackdropPath,
		item.Overview, item.Tagline, item.Rating, item.Rating, nullIntPtr(item.RatingVotes), nullIntPtr(item.RatingVotes), defaultJSONArray(item.GenresJSON),
		item.ContentRating, item.ReleaseDate,
		defaultJSONArray(item.DirectorsJSON), defaultJSONArray(item.WritersJSON),
		defaultJSONArray(item.StudiosJSON), defaultJSONArray(item.CastJSON),
		item.TMDBID, item.IMDBID, item.EpisodeTMDBID, item.EpisodeIMDBID,
		item.MetadataVersion,
		item.SidecarSig, item.SidecarSig,
		probedAt,
		pendingSince, pendingSince,
		item.ID,
	)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}

	// Keep existing watch progress durations aligned with the replacement file and ensure
	// in-progress resume positions never exceed the new file's duration.
	if item.DurationMS > 0 {
		clamped := max(int64(0), item.DurationMS-1000)
		if _, err := tx.ExecContext(ctx, `
			UPDATE playback_progress
			SET duration_ms = ?,
			    position_ms = CASE WHEN completed = 0 AND position_ms >= ? THEN ? ELSE position_ms END
			WHERE item_id = ?
		`, item.DurationMS, item.DurationMS, clamped, item.ID); err != nil {
			return err
		}
	}

	return tx.Commit()
}

type itemIdentityRow struct {
	item       MediaItem
	durationMS int64
}

type rawProgressRow struct {
	userID       string
	positionMS   int64
	durationMS   int64
	completed    int
	playCount    int
	lastPlayedAt string
}

type rawMarkRow struct {
	userID    string
	kind      string
	createdAt string
}

func adjustProgressForDuration(posMS, durMS int64, completed int, newDurationMS int64) (int64, int64) {
	if newDurationMS <= 0 {
		return posMS, durMS
	}
	durMS = newDurationMS
	if completed == 0 && posMS >= newDurationMS {
		posMS = max(int64(0), newDurationMS-1000)
	}
	return posMS, durMS
}

// PruneMediaItems deletes stale media items removed from disk while preserving per-user watch
// progress and marks (watchlist/favorites):
//   - If another live item in the same library matches the pruned item's logical identity
//     (add-then-delete upgrade), its progress and marks are migrated onto that surviving item.
//   - Otherwise (delete-then-add upgrade), its progress and marks are archived under the item's
//     primary identity key so a future scan restores them automatically.
func (s *Store) PruneMediaItems(ctx context.Context, libraryID string, ids []string) (int64, error) {
	if len(ids) == 0 {
		return 0, nil
	}

	staleSet := make(map[string]struct{}, len(ids))
	for _, id := range ids {
		staleSet[id] = struct{}{}
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()

	// Lazy-load live sibling index only if at least one stale item has user state to preserve.
	var siblingIndex map[string]itemIdentityRow
	loadSiblings := func() error {
		if siblingIndex != nil {
			return nil
		}
		siblingIndex = make(map[string]itemIdentityRow)
		rows, err := tx.QueryContext(ctx, `
			SELECT id, kind, title, year, series_title, season_number, episode_number,
			       tmdb_id, imdb_id, episode_tmdb_id, episode_imdb_id, duration_ms
			FROM media_items
			WHERE library_id = ?
		`, libraryID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			row, err := scanIdentityRow(rows)
			if err != nil {
				return err
			}
			if _, isStale := staleSet[row.item.ID]; isStale {
				continue
			}
			for _, k := range MediaIdentityKeys(row.item) {
				if _, exists := siblingIndex[k]; !exists {
					siblingIndex[k] = row
				}
			}
		}
		return rows.Err()
	}

	delStmt, err := tx.PrepareContext(ctx, `DELETE FROM media_items WHERE id = ?`)
	if err != nil {
		return 0, err
	}
	defer delStmt.Close()

	var deleted int64
	for _, id := range ids {
		progressRows, err := listItemProgressTx(ctx, tx, id)
		if err != nil {
			return 0, err
		}
		markRows, err := listItemMarksTx(ctx, tx, id)
		if err != nil {
			return 0, err
		}

		if len(progressRows) > 0 || len(markRows) > 0 {
			staleItem, err := getItemIdentityTx(ctx, tx, id)
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return 0, err
			}
			if err == nil {
				keys := MediaIdentityKeys(staleItem.item)
				if len(keys) > 0 {
					if err := loadSiblings(); err != nil {
						return 0, err
					}
					var target *itemIdentityRow
					for _, k := range keys {
						if sib, ok := siblingIndex[k]; ok {
							sibCopy := sib
							target = &sibCopy
							break
						}
					}

					if target != nil {
						if err := migrateUserStateTx(ctx, tx, target.item.ID, target.durationMS, progressRows, markRows); err != nil {
							return 0, err
						}
					} else {
						if err := archiveUserStateTx(ctx, tx, libraryID, keys[0], progressRows, markRows); err != nil {
							return 0, err
						}
					}
				}
			}
		}

		res, err := delStmt.ExecContext(ctx, id)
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

// RestoreArchivedUserState restores archived watch progress and marks for newly indexed items
// whose logical identity matches previously pruned media in the same library.
func (s *Store) RestoreArchivedUserState(ctx context.Context, libraryID string, items []MediaItem) (int, error) {
	if len(items) == 0 || libraryID == "" {
		return 0, nil
	}

	// Fast read-only check: skip acquiring the write lock when the library has no archived state.
	var hasArchived int
	if err := s.reader.QueryRowContext(ctx, `
		SELECT EXISTS(SELECT 1 FROM archived_playback_progress WHERE library_id = ?)
		    OR EXISTS(SELECT 1 FROM archived_user_media_marks WHERE library_id = ?)
	`, libraryID, libraryID).Scan(&hasArchived); err != nil {
		return 0, err
	}
	if hasArchived == 0 {
		return 0, nil
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()

	restored := 0
	for _, item := range items {
		keys := MediaIdentityKeys(item)
		if len(keys) == 0 {
			continue
		}
		for _, key := range keys {
			pRows, err := listArchivedProgressTx(ctx, tx, libraryID, key)
			if err != nil {
				return 0, err
			}
			for _, p := range pRows {
				posMS, durMS := adjustProgressForDuration(p.positionMS, p.durationMS, p.completed, item.DurationMS)
				res, err := tx.ExecContext(ctx, `
					INSERT OR IGNORE INTO playback_progress
						(user_id, item_id, position_ms, duration_ms, completed, play_count, last_played_at)
					VALUES (?, ?, ?, ?, ?, ?, ?)
				`, p.userID, item.ID, posMS, durMS, p.completed, p.playCount, p.lastPlayedAt)
				if err != nil {
					return 0, err
				}
				if n, _ := res.RowsAffected(); n > 0 {
					restored++
				}
			}
			if len(pRows) > 0 {
				if _, err := tx.ExecContext(ctx, `
					DELETE FROM archived_playback_progress WHERE library_id = ? AND identity_key = ?
				`, libraryID, key); err != nil {
					return 0, err
				}
			}

			mRows, err := listArchivedMarksTx(ctx, tx, libraryID, key)
			if err != nil {
				return 0, err
			}
			for _, m := range mRows {
				res, err := tx.ExecContext(ctx, `
					INSERT OR IGNORE INTO user_media_marks (user_id, item_id, kind, created_at)
					VALUES (?, ?, ?, ?)
				`, m.userID, item.ID, m.kind, m.createdAt)
				if err != nil {
					return 0, err
				}
				if n, _ := res.RowsAffected(); n > 0 {
					restored++
				}
			}
			if len(mRows) > 0 {
				if _, err := tx.ExecContext(ctx, `
					DELETE FROM archived_user_media_marks WHERE library_id = ? AND identity_key = ?
				`, libraryID, key); err != nil {
					return 0, err
				}
			}
		}
	}

	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return restored, nil
}

func scanIdentityRow(scanner interface{ Scan(...any) error }) (itemIdentityRow, error) {
	var r itemIdentityRow
	var year, season, episode sql.NullInt64
	if err := scanner.Scan(
		&r.item.ID, &r.item.Kind, &r.item.Title, &year,
		&r.item.SeriesTitle, &season, &episode,
		&r.item.TMDBID, &r.item.IMDBID, &r.item.EpisodeTMDBID, &r.item.EpisodeIMDBID,
		&r.durationMS,
	); err != nil {
		return itemIdentityRow{}, err
	}
	if year.Valid {
		v := int(year.Int64)
		r.item.Year = &v
	}
	if season.Valid {
		v := int(season.Int64)
		r.item.SeasonNumber = &v
	}
	if episode.Valid {
		v := int(episode.Int64)
		r.item.EpisodeNumber = &v
	}
	return r, nil
}

func getItemIdentityTx(ctx context.Context, tx *sql.Tx, id string) (itemIdentityRow, error) {
	row := tx.QueryRowContext(ctx, `
		SELECT id, kind, title, year, series_title, season_number, episode_number,
		       tmdb_id, imdb_id, episode_tmdb_id, episode_imdb_id, duration_ms
		FROM media_items
		WHERE id = ?
	`, id)
	return scanIdentityRow(row)
}

func listItemProgressTx(ctx context.Context, tx *sql.Tx, itemID string) ([]rawProgressRow, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT user_id, position_ms, duration_ms, completed, play_count, last_played_at
		FROM playback_progress
		WHERE item_id = ?
	`, itemID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []rawProgressRow
	for rows.Next() {
		var p rawProgressRow
		if err := rows.Scan(&p.userID, &p.positionMS, &p.durationMS, &p.completed, &p.playCount, &p.lastPlayedAt); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func listItemMarksTx(ctx context.Context, tx *sql.Tx, itemID string) ([]rawMarkRow, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT user_id, kind, created_at
		FROM user_media_marks
		WHERE item_id = ?
	`, itemID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []rawMarkRow
	for rows.Next() {
		var m rawMarkRow
		if err := rows.Scan(&m.userID, &m.kind, &m.createdAt); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func listArchivedProgressTx(ctx context.Context, tx *sql.Tx, libraryID, key string) ([]rawProgressRow, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT user_id, position_ms, duration_ms, completed, play_count, last_played_at
		FROM archived_playback_progress
		WHERE library_id = ? AND identity_key = ?
	`, libraryID, key)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []rawProgressRow
	for rows.Next() {
		var p rawProgressRow
		if err := rows.Scan(&p.userID, &p.positionMS, &p.durationMS, &p.completed, &p.playCount, &p.lastPlayedAt); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func listArchivedMarksTx(ctx context.Context, tx *sql.Tx, libraryID, key string) ([]rawMarkRow, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT user_id, kind, created_at
		FROM archived_user_media_marks
		WHERE library_id = ? AND identity_key = ?
	`, libraryID, key)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []rawMarkRow
	for rows.Next() {
		var m rawMarkRow
		if err := rows.Scan(&m.userID, &m.kind, &m.createdAt); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func migrateUserStateTx(ctx context.Context, tx *sql.Tx, targetID string, targetDurationMS int64, progress []rawProgressRow, marks []rawMarkRow) error {
	for _, p := range progress {
		posMS, durMS := adjustProgressForDuration(p.positionMS, p.durationMS, p.completed, targetDurationMS)
		var existing rawProgressRow
		err := tx.QueryRowContext(ctx, `
			SELECT user_id, position_ms, duration_ms, completed, play_count, last_played_at
			FROM playback_progress
			WHERE user_id = ? AND item_id = ?
		`, p.userID, targetID).Scan(&existing.userID, &existing.positionMS, &existing.durationMS, &existing.completed, &existing.playCount, &existing.lastPlayedAt)
		if errors.Is(err, sql.ErrNoRows) {
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO playback_progress
					(user_id, item_id, position_ms, duration_ms, completed, play_count, last_played_at)
				VALUES (?, ?, ?, ?, ?, ?, ?)
			`, p.userID, targetID, posMS, durMS, p.completed, p.playCount, p.lastPlayedAt); err != nil {
				return err
			}
			continue
		}
		if err != nil {
			return err
		}

		// Target already has progress for this user: merge without losing play count or newer state.
		mergedPlayCount := max(existing.playCount, p.playCount)
		mergedCompleted := existing.completed
		mergedPos := existing.positionMS
		mergedDur := existing.durationMS
		mergedLast := existing.lastPlayedAt
		if p.lastPlayedAt > existing.lastPlayedAt {
			mergedPos = posMS
			mergedDur = durMS
			mergedCompleted = p.completed
			mergedLast = p.lastPlayedAt
		} else if p.completed != 0 && existing.completed == 0 {
			mergedCompleted = 1
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE playback_progress
			SET position_ms = ?, duration_ms = ?, completed = ?, play_count = ?, last_played_at = ?
			WHERE user_id = ? AND item_id = ?
		`, mergedPos, mergedDur, mergedCompleted, mergedPlayCount, mergedLast, p.userID, targetID); err != nil {
			return err
		}
	}

	for _, m := range marks {
		if _, err := tx.ExecContext(ctx, `
			INSERT OR IGNORE INTO user_media_marks (user_id, item_id, kind, created_at)
			VALUES (?, ?, ?, ?)
		`, m.userID, targetID, m.kind, m.createdAt); err != nil {
			return err
		}
	}
	return nil
}

func archiveUserStateTx(ctx context.Context, tx *sql.Tx, libraryID, identityKey string, progress []rawProgressRow, marks []rawMarkRow) error {
	for _, p := range progress {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO archived_playback_progress
				(library_id, identity_key, user_id, position_ms, duration_ms, completed, play_count, last_played_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(library_id, identity_key, user_id) DO UPDATE SET
				position_ms    = CASE WHEN excluded.last_played_at >= archived_playback_progress.last_played_at THEN excluded.position_ms ELSE archived_playback_progress.position_ms END,
				duration_ms    = CASE WHEN excluded.last_played_at >= archived_playback_progress.last_played_at THEN excluded.duration_ms ELSE archived_playback_progress.duration_ms END,
				completed      = CASE WHEN excluded.last_played_at >= archived_playback_progress.last_played_at THEN excluded.completed ELSE archived_playback_progress.completed END,
				play_count     = MAX(archived_playback_progress.play_count, excluded.play_count),
				last_played_at = MAX(archived_playback_progress.last_played_at, excluded.last_played_at),
				archived_at    = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		`, libraryID, identityKey, p.userID, p.positionMS, p.durationMS, p.completed, p.playCount, p.lastPlayedAt); err != nil {
			return err
		}
	}

	for _, m := range marks {
		if _, err := tx.ExecContext(ctx, `
			INSERT OR IGNORE INTO archived_user_media_marks
				(library_id, identity_key, user_id, kind, created_at)
			VALUES (?, ?, ?, ?, ?)
		`, libraryID, identityKey, m.userID, m.kind, m.createdAt); err != nil {
			return err
		}
	}
	return nil
}
