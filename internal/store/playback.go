package store

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"sort"
	"strings"
	"time"
)

type PlaybackProgress struct {
	UserID       string
	ItemID       string
	PositionMS   int64
	DurationMS   int64
	Completed    bool
	PlayCount    int
	LastPlayedAt time.Time
}

type ContinueWatchingEntry struct {
	Item     MediaItem
	Progress PlaybackProgress
}

type NextUpEntry struct {
	Item         MediaItem
	LastPlayedAt time.Time
	// ActivityAt orders Next Up: the later of LastPlayedAt and, when the next episode was added
	// after the user last watched the series, that episode's CreatedAt. NewEpisode reports the latter.
	ActivityAt time.Time
	NewEpisode bool
}

// GetOrCreateSetting atomically retrieves a server setting or initializes it with generate().
func (s *Store) GetOrCreateSetting(ctx context.Context, key string, generate func() (string, error)) (string, error) {
	var val string
	err := s.reader.QueryRowContext(ctx, `SELECT value FROM server_settings WHERE key = ?`, key).Scan(&val)
	if err == nil {
		return val, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}

	newVal, err := generate()
	if err != nil {
		return "", err
	}
	if _, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO server_settings (key, value) VALUES (?, ?)`, key, newVal); err != nil {
		return "", err
	}
	if err := s.reader.QueryRowContext(ctx, `SELECT value FROM server_settings WHERE key = ?`, key).Scan(&val); err != nil {
		return "", err
	}
	return val, nil
}

// UpsertPlaybackProgress records a user's watch position and completion status for an item.
func (s *Store) UpsertPlaybackProgress(ctx context.Context, userID, itemID string, positionMS, durationMS int64, completedOverride *bool) (PlaybackProgress, error) {
	if positionMS < 0 {
		positionMS = 0
	}

	var prevCompleted int
	var prevPlayCount int
	err := s.reader.QueryRowContext(ctx, `
		SELECT completed, play_count FROM playback_progress WHERE user_id = ? AND item_id = ?
	`, userID, itemID).Scan(&prevCompleted, &prevPlayCount)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return PlaybackProgress{}, err
	}

	completed := false
	if completedOverride != nil {
		completed = *completedOverride
	} else if durationMS > 0 && float64(positionMS)/float64(durationMS) >= 0.92 {
		completed = true
	}

	playCount := prevPlayCount
	if completed && prevCompleted == 0 {
		playCount++
	}
	completedInt := 0
	if completed {
		completedInt = 1
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return PlaybackProgress{}, err
	}
	defer func() { _ = tx.Rollback() }()

	_, err = tx.ExecContext(ctx, `
		INSERT INTO playback_progress (user_id, item_id, position_ms, duration_ms, completed, play_count, last_played_at)
		VALUES (?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
		ON CONFLICT(user_id, item_id) DO UPDATE SET
			position_ms    = excluded.position_ms,
			duration_ms    = CASE WHEN excluded.duration_ms > 0 THEN excluded.duration_ms ELSE playback_progress.duration_ms END,
			completed      = excluded.completed,
			play_count     = excluded.play_count,
			last_played_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	`, userID, itemID, positionMS, durationMS, completedInt, playCount)
	if err != nil {
		return PlaybackProgress{}, err
	}

	// Completing an item automatically clears it from the user's Watchlist queue while preserving Favorites.
	if completed {
		if _, err := tx.ExecContext(ctx, `
			DELETE FROM user_media_marks
			WHERE user_id = ? AND item_id = ? AND kind = ?
		`, userID, itemID, MarkKindWatchlist); err != nil {
			return PlaybackProgress{}, err
		}
	}

	if err := tx.Commit(); err != nil {
		return PlaybackProgress{}, err
	}

	return s.GetPlaybackProgress(ctx, userID, itemID)
}

func (s *Store) GetPlaybackProgress(ctx context.Context, userID, itemID string) (PlaybackProgress, error) {
	var p PlaybackProgress
	var completed int
	var lastStr string
	err := s.reader.QueryRowContext(ctx, `
		SELECT user_id, item_id, position_ms, duration_ms, completed, play_count, last_played_at
		FROM playback_progress
		WHERE user_id = ? AND item_id = ?
	`, userID, itemID).Scan(&p.UserID, &p.ItemID, &p.PositionMS, &p.DurationMS, &completed, &p.PlayCount, &lastStr)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return PlaybackProgress{}, ErrNotFound
		}
		return PlaybackProgress{}, err
	}
	p.Completed = completed != 0
	p.LastPlayedAt = parseTime(lastStr)
	return p, nil
}

// ListPlaybackProgress returns the user's progress on the given items, keyed by item ID. Items the
// user has no progress on are left out.
func (s *Store) ListPlaybackProgress(ctx context.Context, userID string, itemIDs []string) (map[string]PlaybackProgress, error) {
	out := make(map[string]PlaybackProgress, len(itemIDs))
	for chunk := range slices.Chunk(itemIDs, 500) {
		args := make([]any, 0, len(chunk)+1)
		args = append(args, userID)
		for _, id := range chunk {
			args = append(args, id)
		}
		rows, err := s.reader.QueryContext(ctx, `
			SELECT user_id, item_id, position_ms, duration_ms, completed, play_count, last_played_at
			FROM playback_progress
			WHERE user_id = ? AND item_id IN (?`+strings.Repeat(",?", len(chunk)-1)+`)
		`, args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var p PlaybackProgress
			var completed int
			var lastStr string
			if err := rows.Scan(&p.UserID, &p.ItemID, &p.PositionMS, &p.DurationMS, &completed, &p.PlayCount, &lastStr); err != nil {
				rows.Close()
				return nil, err
			}
			p.Completed = completed != 0
			p.LastPlayedAt = parseTime(lastStr)
			out[p.ItemID] = p
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return nil, err
		}
	}
	return out, nil
}

// DeletePlaybackProgress removes a user's watch progress record for an item,
// clearing its resume position and removing it from Continue Watching.
func (s *Store) DeletePlaybackProgress(ctx context.Context, userID, itemID string) error {
	_, err := s.db.ExecContext(ctx, `
		DELETE FROM playback_progress
		WHERE user_id = ? AND item_id = ?
	`, userID, itemID)
	return err
}

// HideSeriesFromNextUp hides a series from the user's Next Up until they play
// one of its episodes again (any progress update after now brings it back).
func (s *Store) HideSeriesFromNextUp(ctx context.Context, userID, libraryID, seriesTitle string) error {
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO next_up_hidden (user_id, library_id, series_title, hidden_at)
		VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
		ON CONFLICT(user_id, library_id, series_title) DO UPDATE SET
			hidden_at = excluded.hidden_at
	`, userID, libraryID, seriesTitle)
	return err
}

func (s *Store) ListContinueWatching(ctx context.Context, userID string, limit int, allowedLibraryIDs []string, restrictLibraries bool, maxContentRating ...string) ([]ContinueWatchingEntry, error) {
	if limit <= 0 || limit > 50 {
		limit = 20
	}
	if restrictLibraries && len(allowedLibraryIDs) == 0 {
		return []ContinueWatchingEntry{}, nil
	}

	args := []any{userID}
	libClause := ""
	if restrictLibraries {
		placeholders := make([]string, len(allowedLibraryIDs))
		for i, id := range allowedLibraryIDs {
			placeholders[i] = "?"
			args = append(args, id)
		}
		libClause = "AND m.library_id IN (" + strings.Join(placeholders, ",") + ")"
	}
	if len(maxContentRating) > 0 && maxContentRating[0] != "" {
		if clause, rArgs := contentRatingSQLClause(effectiveContentRatingExpr("m"), maxContentRating[0]); clause != "" {
			libClause += " AND " + clause
			args = append(args, rArgs...)
		}
	}
	args = append(args, limit)

	rows, err := s.reader.QueryContext(ctx, `
		WITH cw AS (
			SELECT m.id, m.library_id, m.kind, m.title, m.original_title, m.sort_title, m.year,
			       m.series_title, m.season_number, m.episode_number, m.absolute_episode_number, m.release_group,
			       m.edition, m.version_group_key,
			       m.file_path, m.file_size, m.file_mtime, m.container,
			       m.duration_ms, m.bitrate, m.video_codec, m.video_width, m.video_height, m.video_hdr,
			       m.audio_codec, m.audio_channels, m.audio_languages, m.streams_json, m.poster_path, m.backdrop_path,
			       m.overview, m.rating, m.rating_votes, m.content_rating, m.genres_json,
			       m.tmdb_id, m.imdb_id, m.episode_imdb_id,
			       m.probed_at, m.created_at, m.updated_at,
			       p.position_ms, p.duration_ms AS p_duration_ms, p.completed, p.play_count, p.last_played_at,
			       ROW_NUMBER() OVER (
			           PARTITION BY CASE
			               WHEN m.kind = 'episode' AND m.series_title != '' THEN 's:' || m.library_id || char(0) || LOWER(m.series_title)
			               WHEN m.version_group_key != '' THEN 'v:' || m.library_id || char(0) || m.version_group_key
			               ELSE 'i:' || m.id
			           END
			           ORDER BY p.last_played_at DESC,
			                    COALESCE(m.season_number, 1) DESC,
			                    COALESCE(m.episode_number, m.absolute_episode_number, 0) DESC,
			                    p.completed DESC,
			                    m.id ASC
			       ) AS _rn
			FROM playback_progress p
			JOIN media_items m ON m.id = p.item_id
			WHERE p.user_id = ? AND (p.completed = 1 OR p.position_ms > 0) `+libClause+`
		)
		SELECT id, library_id, kind, title, original_title, sort_title, year,
		       series_title, season_number, episode_number, absolute_episode_number, release_group,
		       edition, version_group_key,
		       file_path, file_size, file_mtime, container,
		       duration_ms, bitrate, video_codec, video_width, video_height, video_hdr,
		       audio_codec, audio_channels, audio_languages, streams_json, poster_path, backdrop_path,
		       overview, rating, rating_votes, content_rating, genres_json,
		       tmdb_id, imdb_id, episode_imdb_id,
		       probed_at, created_at, updated_at,
		       position_ms, p_duration_ms, completed, play_count, last_played_at
		FROM cw
		WHERE _rn = 1 AND completed = 0 AND position_ms > 0
		ORDER BY last_played_at DESC
		LIMIT ?
	`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []ContinueWatchingEntry
	for rows.Next() {
		var m MediaItem
		var year, season, episode, absEpisode, ratingVotes sql.NullInt64
		var probedStr sql.NullString
		var createdStr, updatedStr string
		var p PlaybackProgress
		var completed int
		var lastStr string

		if err := rows.Scan(
			&m.ID, &m.LibraryID, &m.Kind, &m.Title, &m.OriginalTitle, &m.SortTitle, &year,
			&m.SeriesTitle, &season, &episode, &absEpisode, &m.ReleaseGroup,
			&m.Edition, &m.VersionGroupKey,
			&m.FilePath, &m.FileSize, &m.FileMtime, &m.Container,
			&m.DurationMS, &m.Bitrate, &m.VideoCodec, &m.VideoWidth, &m.VideoHeight, &m.VideoHDR,
			&m.AudioCodec, &m.AudioChannels, &m.AudioLanguages, &m.StreamsJSON, &m.PosterPath, &m.BackdropPath,
			&m.Overview, &m.Rating, &ratingVotes, &m.ContentRating, &m.GenresJSON,
			&m.TMDBID, &m.IMDBID, &m.EpisodeIMDBID,
			&probedStr, &createdStr, &updatedStr,
			&p.PositionMS, &p.DurationMS, &completed, &p.PlayCount, &lastStr,
		); err != nil {
			return nil, err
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
		m.CreatedAt = parseTime(createdStr)
		m.UpdatedAt = parseTime(updatedStr)

		p.UserID = userID
		p.ItemID = m.ID
		p.Completed = completed != 0
		p.LastPlayedAt = parseTime(lastStr)
		out = append(out, ContinueWatchingEntry{Item: m, Progress: p})
	}
	return out, rows.Err()
}

// ListNextUp returns the next unwatched episode for each series the user has recently watched,
// ordered by the series's most recent playback timestamp. Series hidden with HideSeriesFromNextUp
// are skipped until an episode is played again. allowedLibraryIDs == nil means unrestricted.
func (s *Store) ListNextUp(ctx context.Context, userID string, allowedLibraryIDs []string, limit int, maxContentRating ...string) ([]NextUpEntry, error) {
	if limit <= 0 || limit > 50 {
		limit = 20
	}
	if allowedLibraryIDs != nil && len(allowedLibraryIDs) == 0 {
		return []NextUpEntry{}, nil
	}
	maxRating := ""
	if len(maxContentRating) > 0 {
		maxRating = maxContentRating[0]
	}

	args := []any{userID}
	libClause := ""
	if allowedLibraryIDs != nil {
		placeholders := make([]string, len(allowedLibraryIDs))
		for i, id := range allowedLibraryIDs {
			placeholders[i] = "?"
			args = append(args, id)
		}
		libClause = "AND m.library_id IN (" + strings.Join(placeholders, ",") + ")"
	}
	if maxRating != "" {
		if clause, rArgs := contentRatingSQLClause(effectiveContentRatingExpr("m"), maxRating); clause != "" {
			libClause += " AND " + clause
			args = append(args, rArgs...)
		}
	}

	rows, err := s.reader.QueryContext(ctx, `
		SELECT a.library_id, a.series_title, a.last_played, COALESCE(n.newest_added, '')
		FROM (
			SELECT p.user_id, m.library_id, m.series_title, MAX(p.last_played_at) AS last_played
			FROM playback_progress p
			JOIN media_items m ON m.id = p.item_id
			WHERE p.user_id = ? AND (p.completed = 1 OR p.position_ms > 0) AND m.kind = 'episode' AND m.series_title != '' `+libClause+`
			GROUP BY m.library_id, m.series_title COLLATE NOCASE
		) a
		LEFT JOIN (
			SELECT e.library_id, e.series_title COLLATE NOCASE AS series_title, MAX(e.created_at) AS newest_added
			FROM media_items e
			WHERE e.kind = 'episode' AND e.series_title != ''
			GROUP BY e.library_id, e.series_title COLLATE NOCASE
		) n ON n.library_id = a.library_id AND n.series_title = a.series_title COLLATE NOCASE
		WHERE NOT EXISTS (
			SELECT 1 FROM next_up_hidden h
			WHERE h.user_id = a.user_id AND h.library_id = a.library_id
			  AND h.series_title = a.series_title COLLATE NOCASE
			  AND h.hidden_at >= a.last_played
		)
		ORDER BY a.last_played DESC
	`, args...)
	if err != nil {
		return nil, err
	}

	type seriesActivity struct {
		libraryID    string
		seriesTitle  string
		lastPlayedAt time.Time
		// bound is the latest ActivityAt this series can have: its newest episode's added
		// time when that is after the last play, else the last play.
		bound time.Time
	}
	var activeSeries []seriesActivity
	for rows.Next() {
		var sr seriesActivity
		var lastStr, newestStr string
		if err := rows.Scan(&sr.libraryID, &sr.seriesTitle, &lastStr, &newestStr); err != nil {
			rows.Close()
			return nil, err
		}
		sr.lastPlayedAt = parseTime(lastStr)
		sr.bound = sr.lastPlayedAt
		if newest := parseTime(newestStr); newest.After(sr.bound) {
			sr.bound = newest
		}
		activeSeries = append(activeSeries, sr)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	// A newly added next episode brings its series to the front, so series are visited by
	// their upper bound and the walk stops once no remaining series can beat the limit-th entry.
	sort.SliceStable(activeSeries, func(i, j int) bool { return activeSeries[i].bound.After(activeSeries[j].bound) })
	byActivity := func(out []NextUpEntry) {
		sort.SliceStable(out, func(i, j int) bool { return out[i].ActivityAt.After(out[j].ActivityAt) })
	}

	out := make([]NextUpEntry, 0, min(len(activeSeries), limit))
	for _, sr := range activeSeries {
		if len(out) >= limit && !out[limit-1].ActivityAt.Before(sr.bound) {
			break
		}
		eps, err := s.ListSeriesEpisodes(ctx, sr.libraryID, sr.seriesTitle, userID, nil, false, maxRating)
		if err != nil {
			return nil, err
		}
		if len(eps) == 0 {
			continue
		}

		// If the series's most recent active playback row is in progress, it belongs in
		// Continue Watching instead of Next Up (never duplicate the same series across both).
		latestIdx, hasLatest := latestActiveEpisodeIndex(eps)
		if !hasLatest || (!eps[latestIdx].Progress.Completed && eps[latestIdx].Progress.PositionMS > 0) {
			continue
		}

		nextIdx, ok := nextUnwatchedAfterCompletedIndex(eps)
		if !ok {
			continue
		}
		ep := eps[nextIdx]
		lastPlayed := sr.lastPlayedAt
		if lastPlayed.IsZero() {
			lastPlayed = ep.Item.CreatedAt
		}
		entry := NextUpEntry{
			Item:         ep.Item,
			LastPlayedAt: lastPlayed,
			ActivityAt:   lastPlayed,
		}
		if ep.Item.CreatedAt.After(lastPlayed) {
			entry.ActivityAt = ep.Item.CreatedAt
			entry.NewEpisode = true
		}
		out = append(out, entry)
		byActivity(out)
	}
	if len(out) > limit {
		out = out[:limit]
	}
	return out, nil
}

func episodeSeasonNum(m MediaItem) int {
	if m.SeasonNumber != nil {
		return *m.SeasonNumber
	}
	return 1
}

func episodeOrderNum(m MediaItem) int {
	if m.EpisodeNumber != nil {
		return *m.EpisodeNumber
	}
	if m.AbsoluteEpisodeNumber != nil {
		return *m.AbsoluteEpisodeNumber
	}
	return 0
}

// episodeActivityAfter reports whether a ranks ahead of b as the series's most recent
// active playback row, matching ListContinueWatching's window ordering.
func episodeActivityAfter(a, b EpisodeWithProgress) bool {
	if !a.Progress.LastPlayedAt.Equal(b.Progress.LastPlayedAt) {
		return a.Progress.LastPlayedAt.After(b.Progress.LastPlayedAt)
	}
	if sa, sb := episodeSeasonNum(a.Item), episodeSeasonNum(b.Item); sa != sb {
		return sa > sb
	}
	if ea, eb := episodeOrderNum(a.Item), episodeOrderNum(b.Item); ea != eb {
		return ea > eb
	}
	if a.Progress.Completed != b.Progress.Completed {
		return a.Progress.Completed
	}
	return a.Item.ID < b.Item.ID
}

// latestActiveEpisodeIndex returns the index of the most recently played active episode
// (completed or with resume position > 0) in eps.
func latestActiveEpisodeIndex(eps []EpisodeWithProgress) (int, bool) {
	best := -1
	for i, ep := range eps {
		if ep.Progress == nil || (!ep.Progress.Completed && ep.Progress.PositionMS <= 0) {
			continue
		}
		if best < 0 || episodeActivityAfter(ep, eps[best]) {
			best = i
		}
	}
	return best, best >= 0
}

// nextUnwatchedAfterCompletedIndex returns the first unwatched episode after the highest
// completed regular-season episode (falling back to season 0 if no regular-season episodes
// have been completed).
func nextUnwatchedAfterCompletedIndex(eps []EpisodeWithProgress) (int, bool) {
	lastCompletedIdx := -1
	for i, ep := range eps {
		if ep.Progress != nil && ep.Progress.Completed && episodeSeasonNum(ep.Item) > 0 {
			lastCompletedIdx = i
		}
	}
	regularOnly := true
	if lastCompletedIdx < 0 {
		for i, ep := range eps {
			if ep.Progress != nil && ep.Progress.Completed {
				lastCompletedIdx = i
			}
		}
		regularOnly = false
	}
	if lastCompletedIdx < 0 {
		return -1, false
	}
	for i := lastCompletedIdx + 1; i < len(eps); i++ {
		ep := eps[i]
		if regularOnly && episodeSeasonNum(ep.Item) <= 0 {
			continue
		}
		if ep.Progress != nil && ep.Progress.Completed {
			continue
		}
		return i, true
	}
	return -1, false
}

// SelectSeriesNextUpIndex picks the episode a series detail page should surface as Next Up,
// agreeing with ListContinueWatching and ListNextUp:
//  1. If the series's most recent active playback row is in progress, resume that episode.
//  2. Otherwise, pick the first unwatched episode after the highest completed episode.
//  3. Fall back to the first unwatched episode overall, or eps[0] when all are completed.
func SelectSeriesNextUpIndex(eps []EpisodeWithProgress) int {
	if len(eps) == 0 {
		return -1
	}
	if latestIdx, ok := latestActiveEpisodeIndex(eps); ok {
		if !eps[latestIdx].Progress.Completed && eps[latestIdx].Progress.PositionMS > 0 {
			return latestIdx
		}
		if nextIdx, ok := nextUnwatchedAfterCompletedIndex(eps); ok {
			return nextIdx
		}
	}
	for i, ep := range eps {
		if ep.Progress == nil || !ep.Progress.Completed {
			return i
		}
	}
	return 0
}

// CompletedItemIDs returns the subset of itemIDs that userID has completed, including
// completion recorded on a sibling version sharing the same library_id and version_group_key.
func (s *Store) CompletedItemIDs(ctx context.Context, userID string, itemIDs []string) (map[string]bool, error) {
	if userID == "" || len(itemIDs) == 0 {
		return nil, nil
	}
	seen := make(map[string]struct{}, len(itemIDs))
	unique := make([]string, 0, len(itemIDs))
	for _, id := range itemIDs {
		if id == "" {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		unique = append(unique, id)
	}
	if len(unique) == 0 {
		return nil, nil
	}

	completed := make(map[string]bool)
	const chunkSize = 400
	for start := 0; start < len(unique); start += chunkSize {
		end := start + chunkSize
		if end > len(unique) {
			end = len(unique)
		}
		chunk := unique[start:end]
		placeholders := strings.TrimSuffix(strings.Repeat("?,", len(chunk)), ",")
		// Two indexed branches joined with UNION so SQLite uses playback_progress's
		// (user_id, item_id) PK and idx_media_items_version_group instead of scanning
		// all completed progress rows per item.
		args := make([]any, 0, 2*(len(chunk)+1))
		args = append(args, userID)
		for _, id := range chunk {
			args = append(args, id)
		}
		args = append(args, userID)
		for _, id := range chunk {
			args = append(args, id)
		}

		rows, err := s.reader.QueryContext(ctx, `
			SELECT m.id
			FROM media_items m
			CROSS JOIN playback_progress p ON p.user_id = ? AND p.item_id = m.id AND p.completed = 1
			WHERE m.id IN (`+placeholders+`)
			UNION
			SELECT m.id
			FROM media_items m
			CROSS JOIN media_items s
				ON s.library_id = m.library_id
				AND s.version_group_key = m.version_group_key
				AND s.version_group_key != ''
			CROSS JOIN playback_progress p ON p.user_id = ? AND p.item_id = s.id AND p.completed = 1
			WHERE m.id IN (`+placeholders+`) AND m.version_group_key != ''
		`, args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return nil, err
			}
			completed[id] = true
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, err
		}
		rows.Close()
	}
	return completed, nil
}
