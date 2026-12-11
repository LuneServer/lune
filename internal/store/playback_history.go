package store

import (
	"context"
	"database/sql"
	"errors"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
)

const (
	// historyMaxGap caps how much wall-clock time one heartbeat can add to a session's watched
	// time, so a paused or abandoned player never inflates it.
	historyMaxGap = 60 * time.Second
	// historyMinPlayMS is the watched time at which a session counts as a "play" in statistics.
	historyMinPlayMS = 30_000
)

// HistoryHeartbeat is one progress report for a playback session.
type HistoryHeartbeat struct {
	SessionID  string
	UserID     string
	Item       MediaItem
	Mode       string
	ClientName string
	PositionMS int64
	DurationMS int64
	Completed  bool
	At         time.Time
}

// PlaybackHistoryEntry is one row of the append-only playback history.
type PlaybackHistoryEntry struct {
	ID          string
	SessionID   string
	UserID      string
	Username    string
	ItemID      string
	LibraryID   string
	Kind        string
	Title       string
	SeriesTitle string
	Mode        string
	ClientName  string
	StartedAt   time.Time
	EndedAt     time.Time
	WatchedMS   int64
	PositionMS  int64
	DurationMS  int64
	Completed   bool
}

// HistoryFilter scopes history and statistics queries.
type HistoryFilter struct {
	UserID string // "" = every user (admin views)
	Since  time.Time
	// RestrictLibraries limits results to LibraryIDs (an empty list matches nothing).
	RestrictLibraries bool
	LibraryIDs        []string
}

type HistoryModeStat struct {
	Mode      string
	Plays     int
	WatchedMS int64
}

type HistoryTitleStat struct {
	Title     string
	Kind      string
	ItemID    string
	Plays     int
	WatchedMS int64
}

type HistoryDayStat struct {
	Day       string // YYYY-MM-DD (UTC)
	Plays     int
	WatchedMS int64
}

type HistoryUserStat struct {
	UserID      string
	Username    string
	DisplayName string
	Plays       int
	WatchedMS   int64
}

type HistoryStats struct {
	Plays       int
	WatchedMS   int64
	UniqueItems int
	ByMode      []HistoryModeStat
	TopTitles   []HistoryTitleStat
	Daily       []HistoryDayStat
	ByUser      []HistoryUserStat
}

func historyTime(t time.Time) string {
	return t.UTC().Format("2006-01-02T15:04:05.000Z")
}

// RecordHistoryHeartbeat creates or advances the history row for a playback session.
func (s *Store) RecordHistoryHeartbeat(ctx context.Context, hb HistoryHeartbeat) error {
	if hb.SessionID == "" || hb.UserID == "" || hb.Item.ID == "" {
		return nil
	}
	if hb.At.IsZero() {
		hb.At = time.Now()
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	var (
		endedStr   string
		prevPos    int64
		prevWatch  int64
		prevDone   int
		rowID      string
		existsFlag = true
	)
	err = tx.QueryRowContext(ctx, `
		SELECT id, ended_at, position_ms, watched_ms, completed FROM playback_history WHERE session_id = ?
	`, hb.SessionID).Scan(&rowID, &endedStr, &prevPos, &prevWatch, &prevDone)
	if errors.Is(err, sql.ErrNoRows) {
		existsFlag = false
	} else if err != nil {
		return err
	}

	completed := 0
	if hb.Completed || prevDone == 1 {
		completed = 1
	}
	duration := hb.DurationMS
	if duration <= 0 {
		duration = hb.Item.DurationMS
	}

	if !existsFlag {
		_, err = tx.ExecContext(ctx, `
			INSERT INTO playback_history
				(id, session_id, user_id, item_id, library_id, kind, title, series_title, mode, client_name,
				 started_at, ended_at, watched_ms, position_ms, duration_ms, completed)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
		`, uuid.NewString(), hb.SessionID, hb.UserID, hb.Item.ID, hb.Item.LibraryID, hb.Item.Kind,
			hb.Item.Title, hb.Item.SeriesTitle, hb.Mode, hb.ClientName,
			historyTime(hb.At), historyTime(hb.At), hb.PositionMS, duration, completed)
		if err != nil {
			return err
		}
		return tx.Commit()
	}

	watched := prevWatch
	if last, perr := time.Parse(time.RFC3339Nano, endedStr); perr == nil {
		gap := hb.At.Sub(last)
		// Only time during which the position moved counts as watching (paused players don't).
		if gap > 0 && hb.PositionMS != prevPos {
			if gap > historyMaxGap {
				gap = historyMaxGap
			}
			watched += gap.Milliseconds()
		}
	}
	_, err = tx.ExecContext(ctx, `
		UPDATE playback_history
		SET ended_at = ?, watched_ms = ?, position_ms = ?, duration_ms = ?, completed = ?
		WHERE id = ?
	`, historyTime(hb.At), watched, hb.PositionMS, duration, completed, rowID)
	if err != nil {
		return err
	}
	return tx.Commit()
}

func (f HistoryFilter) where(alias string) (string, []any) {
	p := alias
	if p != "" {
		p += "."
	}
	conds := []string{"1=1"}
	var args []any
	if f.UserID != "" {
		conds = append(conds, p+"user_id = ?")
		args = append(args, f.UserID)
	}
	if !f.Since.IsZero() {
		conds = append(conds, p+"started_at >= ?")
		args = append(args, historyTime(f.Since))
	}
	if f.RestrictLibraries {
		if len(f.LibraryIDs) == 0 {
			conds = append(conds, "0=1")
		} else {
			ph := strings.TrimSuffix(strings.Repeat("?,", len(f.LibraryIDs)), ",")
			conds = append(conds, p+"library_id IN ("+ph+")")
			for _, id := range f.LibraryIDs {
				args = append(args, id)
			}
		}
	}
	return strings.Join(conds, " AND "), args
}

// ListPlaybackHistory returns history newest-first.
func (s *Store) ListPlaybackHistory(ctx context.Context, f HistoryFilter, limit, offset int) ([]PlaybackHistoryEntry, int, error) {
	if limit <= 0 {
		limit = 50
	}
	if offset < 0 {
		offset = 0
	}
	where, args := f.where("h")

	var total int
	if err := s.reader.QueryRowContext(ctx, `SELECT COUNT(*) FROM playback_history h WHERE `+where, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	rows, err := s.reader.QueryContext(ctx, `
		SELECT h.id, h.session_id, h.user_id, COALESCE(u.username, ''), h.item_id, h.library_id, h.kind, h.title,
		       h.series_title, h.mode, h.client_name, h.started_at, h.ended_at, h.watched_ms, h.position_ms,
		       h.duration_ms, h.completed
		FROM playback_history h
		LEFT JOIN users u ON u.id = h.user_id
		WHERE `+where+`
		ORDER BY h.started_at DESC, h.id
		LIMIT ? OFFSET ?
	`, append(args, limit, offset)...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	var out []PlaybackHistoryEntry
	for rows.Next() {
		var e PlaybackHistoryEntry
		var started, ended string
		var completed int
		if err := rows.Scan(&e.ID, &e.SessionID, &e.UserID, &e.Username, &e.ItemID, &e.LibraryID, &e.Kind, &e.Title,
			&e.SeriesTitle, &e.Mode, &e.ClientName, &started, &ended, &e.WatchedMS, &e.PositionMS,
			&e.DurationMS, &completed); err != nil {
			return nil, 0, err
		}
		e.StartedAt, _ = time.Parse(time.RFC3339Nano, started)
		e.EndedAt, _ = time.Parse(time.RFC3339Nano, ended)
		e.Completed = completed == 1
		out = append(out, e)
	}
	return out, total, rows.Err()
}

// PlaybackHistoryStats aggregates history. includeUsers adds the per-user breakdown (admin only).
func (s *Store) PlaybackHistoryStats(ctx context.Context, f HistoryFilter, includeUsers bool) (HistoryStats, error) {
	where, args := f.where("h")
	var st HistoryStats

	// A "play" is a session that was watched for at least historyMinPlayMS or finished.
	play := `(h.watched_ms >= ` + strconv.Itoa(historyMinPlayMS) + ` OR h.completed = 1)`

	if err := s.reader.QueryRowContext(ctx, `
		SELECT COALESCE(SUM(CASE WHEN `+play+` THEN 1 ELSE 0 END), 0), COALESCE(SUM(h.watched_ms), 0),
		       COUNT(DISTINCT CASE WHEN `+play+` THEN h.item_id END)
		FROM playback_history h WHERE `+where, args...).Scan(&st.Plays, &st.WatchedMS, &st.UniqueItems); err != nil {
		return st, err
	}

	modeRows, err := s.reader.QueryContext(ctx, `
		SELECT h.mode, SUM(CASE WHEN `+play+` THEN 1 ELSE 0 END), SUM(h.watched_ms)
		FROM playback_history h WHERE `+where+` GROUP BY h.mode ORDER BY 2 DESC, h.mode
	`, args...)
	if err != nil {
		return st, err
	}
	for modeRows.Next() {
		var m HistoryModeStat
		if err := modeRows.Scan(&m.Mode, &m.Plays, &m.WatchedMS); err != nil {
			modeRows.Close()
			return st, err
		}
		st.ByMode = append(st.ByMode, m)
	}
	modeRows.Close()
	if err := modeRows.Err(); err != nil {
		return st, err
	}

	// Episodes roll up to their series so a binge counts for the show, not a single episode.
	titleRows, err := s.reader.QueryContext(ctx, `
		SELECT CASE WHEN h.kind = 'episode' AND h.series_title <> '' THEN h.series_title ELSE h.title END AS name,
		       CASE WHEN h.kind = 'episode' AND h.series_title <> '' THEN 'series' ELSE h.kind END AS k,
		       MAX(h.item_id), SUM(CASE WHEN `+play+` THEN 1 ELSE 0 END), SUM(h.watched_ms)
		FROM playback_history h WHERE `+where+`
		GROUP BY name, k
		HAVING SUM(CASE WHEN `+play+` THEN 1 ELSE 0 END) > 0
		ORDER BY SUM(h.watched_ms) DESC, name
		LIMIT 10
	`, args...)
	if err != nil {
		return st, err
	}
	for titleRows.Next() {
		var t HistoryTitleStat
		if err := titleRows.Scan(&t.Title, &t.Kind, &t.ItemID, &t.Plays, &t.WatchedMS); err != nil {
			titleRows.Close()
			return st, err
		}
		st.TopTitles = append(st.TopTitles, t)
	}
	titleRows.Close()
	if err := titleRows.Err(); err != nil {
		return st, err
	}

	dayRows, err := s.reader.QueryContext(ctx, `
		SELECT substr(h.started_at, 1, 10), SUM(CASE WHEN `+play+` THEN 1 ELSE 0 END), SUM(h.watched_ms)
		FROM playback_history h WHERE `+where+` GROUP BY 1 ORDER BY 1
	`, args...)
	if err != nil {
		return st, err
	}
	for dayRows.Next() {
		var d HistoryDayStat
		if err := dayRows.Scan(&d.Day, &d.Plays, &d.WatchedMS); err != nil {
			dayRows.Close()
			return st, err
		}
		st.Daily = append(st.Daily, d)
	}
	dayRows.Close()
	if err := dayRows.Err(); err != nil {
		return st, err
	}

	if includeUsers {
		userRows, err := s.reader.QueryContext(ctx, `
			SELECT h.user_id, COALESCE(u.username, ''), COALESCE(u.display_name, ''),
			       SUM(CASE WHEN `+play+` THEN 1 ELSE 0 END), SUM(h.watched_ms)
			FROM playback_history h LEFT JOIN users u ON u.id = h.user_id
			WHERE `+where+` GROUP BY h.user_id ORDER BY SUM(h.watched_ms) DESC, h.user_id LIMIT 20
		`, args...)
		if err != nil {
			return st, err
		}
		defer userRows.Close()
		for userRows.Next() {
			var u HistoryUserStat
			if err := userRows.Scan(&u.UserID, &u.Username, &u.DisplayName, &u.Plays, &u.WatchedMS); err != nil {
				return st, err
			}
			st.ByUser = append(st.ByUser, u)
		}
		if err := userRows.Err(); err != nil {
			return st, err
		}
	}
	return st, nil
}
