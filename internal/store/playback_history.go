package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/netip"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/LuneServer/lune/internal/security"
)

const (
	// historyMaxGap caps how much wall-clock time one heartbeat can add to a session's watched
	// time. Players report every 5s (web) or 10s (Apple), so a longer gap means a stall, a
	// suspended device or a lost report, and must not inflate watched time.
	historyMaxGap = 30 * time.Second
	// historyMinPlayMS is the watched time at which a session counts as a "play" in statistics.
	historyMinPlayMS = 30_000
	// historyMaxDailyBuckets bounds the zero-filled per-day series.
	historyMaxDailyBuckets = 3700
)

// HistoryHeartbeat is one progress report for a playback session.
type HistoryHeartbeat struct {
	// SessionID keys the history row. Renegotiations of one viewing (seek, quality or audio
	// change) reuse the first session's ID so the viewing stays a single row.
	SessionID  string
	UserID     string
	Item       MediaItem
	Mode       string
	ClientName string
	ClientIP   string
	HWAccel    string
	VideoCodec string
	VideoHDR   string
	AudioCodec string
	// AudioChannels and Bitrate describe the source.
	AudioChannels int
	Bitrate       int64
	PositionMS    int64
	DurationMS    int64
	Completed     bool
	// Paused is the player's state at this report: the time until the next report is not watched.
	Paused bool
	At     time.Time
}

// PlaybackHistoryEntry is one row of the append-only playback history.
type PlaybackHistoryEntry struct {
	ID            string
	SessionID     string
	UserID        string
	Username      string
	DisplayName   string
	AvatarPath    string
	AvatarIcon    string
	ItemID        string
	LibraryID     string
	Kind          string
	Title         string
	SeriesTitle   string
	Year          int
	SeasonNumber  int
	EpisodeNumber int
	Mode          string
	ClientName    string
	ClientIP      string
	HWAccel       string
	VideoCodec    string
	VideoWidth    int
	VideoHeight   int
	VideoHDR      string
	AudioCodec    string
	AudioChannels int
	Bitrate       int64
	StartedAt     time.Time
	EndedAt       time.Time
	WatchedMS     int64
	PositionMS    int64
	DurationMS    int64
	Completed     bool
	// Status is "watched", "engaged" or "abandoned" (see historyStatusSQL).
	Status string
}

// History status buckets. Watched: finished or at least 90% through. Abandoned: under 25%.
const historyStatusSQL = `CASE
	WHEN h.completed = 1 OR (h.duration_ms > 0 AND h.position_ms * 10 >= h.duration_ms * 9) THEN 'watched'
	WHEN h.duration_ms > 0 AND h.position_ms * 4 < h.duration_ms THEN 'abandoned'
	ELSE 'engaged' END`

// historyQualitySQL buckets a session by source resolution. Width or height, matching the catalog's
// badges: a 2.40:1 1080p film is 1920x800 and a 4K one 3840x1600, so height alone undercounts them.
const historyQualitySQL = `CASE
	WHEN h.video_width >= 3200 OR h.video_height >= 2000 THEN '4K'
	WHEN h.video_width >= 1800 OR h.video_height >= 1000 THEN '1080p'
	WHEN h.video_width >= 1200 OR h.video_height >= 700 THEN '720p'
	WHEN h.video_width > 0 OR h.video_height > 0 THEN 'SD'
	ELSE 'Unknown' END`

// HistoryFilter scopes history and statistics queries.
type HistoryFilter struct {
	UserID string // "" = every user (admin views)
	// ItemID limits to one item; SeriesLibraryID + SeriesTitle to the episodes of one series.
	ItemID          string
	SeriesLibraryID string
	SeriesTitle     string
	Since           time.Time
	Until           time.Time
	Search          string // matches title, series, user, client and IP
	Mode            string // direct | remux | transcode
	Kind            string // movie | episode | ...
	Client          string
	Status          string // watched | engaged | abandoned
	// PlaysOnly drops sessions too short to count as a play (see historyPlaySQL).
	PlaysOnly bool
	// RestrictLibraries limits results to LibraryIDs (an empty list matches nothing).
	RestrictLibraries bool
	LibraryIDs        []string
	// HiddenItemIDs leaves out titles the viewer may not see now (see HiddenHistoryItems).
	HiddenItemIDs []string
	// Location buckets statistics (days, hours) in the viewer's time zone; nil means UTC.
	Location *time.Location
}

// HistorySort orders ListPlaybackHistory.
type HistorySort struct {
	Field string // date (default) | content | user | duration | progress
	Desc  bool
}

type HistoryModeStat struct {
	Mode      string
	Plays     int
	WatchedMS int64
}

// HistoryTitleStat is one "most watched" entry: a movie (or other item), a whole series, or,
// when the filter is a single series, one of its episodes.
type HistoryTitleStat struct {
	Kind string // series | episode | movie | ...
	// ItemID is the item itself, or for a series its most recently played episode (for artwork).
	ItemID        string
	LibraryID     string
	Title         string // item title, or the series title for a series
	SeriesTitle   string
	Year          int
	SeasonNumber  int
	EpisodeNumber int
	Plays         int
	WatchedMS     int64
}

type HistoryDayStat struct {
	Day       string // YYYY-MM-DD in the viewer's time zone
	Plays     int
	WatchedMS int64
}

type HistoryUserStat struct {
	UserID      string
	Username    string
	DisplayName string
	AvatarPath  string
	AvatarIcon  string
	Plays       int
	WatchedMS   int64
}

type HistoryClientStat struct {
	Client    string
	Plays     int
	WatchedMS int64
}

type HistoryQualityStat struct {
	Label string // 4K | 1080p | 720p | SD | Unknown
	Plays int
}

// HistorySummary holds the headline totals of a filter.
type HistorySummary struct {
	Plays          int
	WatchedMS      int64
	UniqueItems    int
	UniqueUsers    int
	AvgSessionMS   int64 // mean watched time of plays
	CompletedPlays int   // plays that reached "watched"
	HDRPlays       int
	// FirstPlayedAt and LastPlayedAt bound the plays in the filter (zero when there are none).
	FirstPlayedAt time.Time
	LastPlayedAt  time.Time
}

type HistoryStats struct {
	HistorySummary
	PeakConcurrent int
	LocalPlays     int
	RemotePlays    int
	ByMode         []HistoryModeStat
	TopTitles      []HistoryTitleStat
	// Daily has one entry per day of the filtered range, zero-filled.
	Daily    []HistoryDayStat
	ByUser   []HistoryUserStat
	ByClient []HistoryClientStat
	Quality  []HistoryQualityStat
	// Heatmap[weekday][hour] counts plays by start time (weekday 0 = Sunday).
	Heatmap [7][24]int
}

// HistoryOptions lists the values the filter dropdowns offer.
type HistoryOptions struct {
	Clients []string
	Users   []HistoryUserStat
}

// historyPlaySQL is a "play": a session watched for at least historyMinPlayMS, or finished.
var historyPlaySQL = `(h.watched_ms >= ` + strconv.Itoa(historyMinPlayMS) + ` OR h.completed = 1)`

func historyTime(t time.Time) string {
	return t.UTC().Format("2006-01-02T15:04:05.000Z")
}

// IsLocalIP reports whether ip is on the local network (private, loopback, link-local or
// Tailscale), using the same rule as the rest of the server.
func IsLocalIP(ip string) bool {
	a, err := netip.ParseAddr(strings.TrimSpace(ip))
	if err != nil {
		return false
	}
	return security.IsPrivateOrLocalIP(a)
}

// historyModeRank orders playback modes by the work they cost the server.
func historyModeRank(mode string) int {
	switch mode {
	case "transcode":
		return 3
	case "remux":
		return 2
	case "direct":
		return 1
	}
	return 0
}

// historyWatchedCredit is the watched time one heartbeat adds: the wall-clock time since the
// previous report, but none if the player was paused then, never more than the position
// advanced (stalls, slow buffering, backward seeks) and never more than historyMaxGap.
func historyWatchedCredit(gap time.Duration, positionDeltaMS int64, prevPaused bool) int64 {
	if prevPaused || gap <= 0 || positionDeltaMS <= 0 {
		return 0
	}
	if gap > historyMaxGap {
		gap = historyMaxGap
	}
	return min(gap.Milliseconds(), positionDeltaMS)
}

// RecordHistoryHeartbeat creates or advances the history row for a playback session. A
// heartbeat whose session belongs to another user or item is ignored.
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
		rowID, rowUser, rowItem string
		endedStr, prevMode      string
		prevPos, prevWatch      int64
		prevDone, prevPaused    int
	)
	err = tx.QueryRowContext(ctx, `
		SELECT id, user_id, item_id, ended_at, position_ms, watched_ms, completed, mode, paused
		FROM playback_history WHERE session_id = ?
	`, hb.SessionID).Scan(&rowID, &rowUser, &rowItem, &endedStr, &prevPos, &prevWatch, &prevDone, &prevMode, &prevPaused)
	exists := true
	if errors.Is(err, sql.ErrNoRows) {
		exists = false
	} else if err != nil {
		return err
	}
	if exists && (rowUser != hb.UserID || rowItem != hb.Item.ID) {
		return nil
	}

	completed := 0
	if hb.Completed || prevDone == 1 {
		completed = 1
	}
	paused := 0
	if hb.Paused {
		paused = 1
	}
	duration := hb.DurationMS
	if duration <= 0 {
		duration = hb.Item.DurationMS
	}

	if !exists {
		deref := func(p *int) int {
			if p == nil {
				return 0
			}
			return *p
		}
		_, err = tx.ExecContext(ctx, `
			INSERT INTO playback_history
				(id, session_id, user_id, item_id, library_id, kind, title, series_title, mode, client_name,
				 started_at, ended_at, watched_ms, position_ms, duration_ms, completed, paused,
				 client_ip, hw_accel, video_codec, video_width, video_height, video_hdr, audio_codec, audio_channels, bitrate,
				 season_number, episode_number, year)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`, uuid.NewString(), hb.SessionID, hb.UserID, hb.Item.ID, hb.Item.LibraryID, hb.Item.Kind,
			hb.Item.Title, hb.Item.SeriesTitle, hb.Mode, hb.ClientName,
			historyTime(hb.At), historyTime(hb.At), hb.PositionMS, duration, completed, paused,
			hb.ClientIP, hb.HWAccel, hb.VideoCodec, hb.Item.VideoWidth, hb.Item.VideoHeight, hb.VideoHDR, hb.AudioCodec, hb.AudioChannels, hb.Bitrate,
			deref(hb.Item.SeasonNumber), deref(hb.Item.EpisodeNumber), deref(hb.Item.Year))
		if err != nil {
			return err
		}
		return tx.Commit()
	}

	watched := prevWatch
	if last, perr := time.Parse(time.RFC3339Nano, endedStr); perr == nil {
		watched += historyWatchedCredit(hb.At.Sub(last), hb.PositionMS-prevPos, prevPaused == 1)
	}
	// A viewing that switched to a heavier mode (e.g. Direct Play, then a transcode at a lower
	// quality) is recorded under the heaviest one, with that negotiation's acceleration.
	promote := historyModeRank(hb.Mode) > historyModeRank(prevMode)
	// The remaining details only fill in blanks, e.g. a row first written after a server restart
	// before the session was known again.
	_, err = tx.ExecContext(ctx, `
		UPDATE playback_history
		SET ended_at = ?, watched_ms = ?, position_ms = ?, duration_ms = ?, completed = ?, paused = ?,
		    mode = CASE WHEN ? THEN ? ELSE mode END,
		    hw_accel = CASE WHEN ? THEN ? ELSE hw_accel END,
		    client_name = CASE WHEN client_name = '' THEN ? ELSE client_name END,
		    client_ip = CASE WHEN client_ip = '' THEN ? ELSE client_ip END,
		    video_codec = CASE WHEN video_codec = '' THEN ? ELSE video_codec END,
		    video_hdr = CASE WHEN video_hdr = '' THEN ? ELSE video_hdr END,
		    audio_codec = CASE WHEN audio_codec = '' THEN ? ELSE audio_codec END,
		    audio_channels = CASE WHEN audio_channels = 0 THEN ? ELSE audio_channels END,
		    bitrate = CASE WHEN bitrate = 0 THEN ? ELSE bitrate END
		WHERE id = ?
	`, historyTime(hb.At), watched, hb.PositionMS, duration, completed, paused,
		promote, hb.Mode, promote, hb.HWAccel,
		hb.ClientName, hb.ClientIP, hb.VideoCodec, hb.VideoHDR, hb.AudioCodec, hb.AudioChannels, hb.Bitrate,
		rowID)
	if err != nil {
		return err
	}
	return tx.Commit()
}

func likeEscape(s string) string {
	r := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return r.Replace(s)
}

func (f HistoryFilter) where() (string, []any) {
	conds := []string{"1=1"}
	var args []any
	if f.UserID != "" {
		conds = append(conds, "h.user_id = ?")
		args = append(args, f.UserID)
	}
	if f.ItemID != "" {
		conds = append(conds, "h.item_id = ?")
		args = append(args, f.ItemID)
	}
	if f.SeriesTitle != "" {
		conds = append(conds, "h.kind = 'episode' AND h.library_id = ? AND h.series_title = ?")
		args = append(args, f.SeriesLibraryID, f.SeriesTitle)
	}
	if !f.Since.IsZero() {
		conds = append(conds, "h.started_at >= ?")
		args = append(args, historyTime(f.Since))
	}
	if !f.Until.IsZero() {
		conds = append(conds, "h.started_at < ?")
		args = append(args, historyTime(f.Until))
	}
	if q := strings.TrimSpace(f.Search); q != "" {
		like := "%" + likeEscape(q) + "%"
		conds = append(conds, `(h.title LIKE ? ESCAPE '\' OR h.series_title LIKE ? ESCAPE '\' OR u.username LIKE ? ESCAPE '\'
			OR u.display_name LIKE ? ESCAPE '\' OR h.client_name LIKE ? ESCAPE '\' OR h.client_ip LIKE ? ESCAPE '\')`)
		args = append(args, like, like, like, like, like, like)
	}
	if f.Mode != "" {
		conds = append(conds, "h.mode = ?")
		args = append(args, f.Mode)
	}
	if f.Kind != "" {
		conds = append(conds, "h.kind = ?")
		args = append(args, f.Kind)
	}
	if f.Client != "" {
		conds = append(conds, "h.client_name = ?")
		args = append(args, f.Client)
	}
	if f.Status != "" {
		conds = append(conds, "("+historyStatusSQL+") = ?")
		args = append(args, f.Status)
	}
	if f.PlaysOnly {
		conds = append(conds, historyPlaySQL)
	}
	if f.RestrictLibraries {
		if len(f.LibraryIDs) == 0 {
			conds = append(conds, "0=1")
		} else {
			ph := strings.TrimSuffix(strings.Repeat("?,", len(f.LibraryIDs)), ",")
			conds = append(conds, "h.library_id IN ("+ph+")")
			for _, id := range f.LibraryIDs {
				args = append(args, id)
			}
		}
	}
	if len(f.HiddenItemIDs) > 0 {
		// A list of strings always marshals.
		ids, _ := json.Marshal(f.HiddenItemIDs)
		conds = append(conds, "h.item_id NOT IN (SELECT value FROM json_each(?))")
		args = append(args, string(ids))
	}
	return strings.Join(conds, " AND "), args
}

func (f HistoryFilter) location() *time.Location {
	if f.Location == nil {
		return time.UTC
	}
	return f.Location
}

const historyFrom = `playback_history h LEFT JOIN users u ON u.id = h.user_id`

func (o HistorySort) orderBy() string {
	dir := "ASC"
	if o.Desc {
		dir = "DESC"
	}
	switch o.Field {
	case "content":
		return "CASE WHEN h.kind = 'episode' AND h.series_title <> '' THEN h.series_title ELSE h.title END COLLATE NOCASE " + dir + ", h.started_at DESC, h.id"
	case "user":
		return "u.username COLLATE NOCASE " + dir + ", h.started_at DESC, h.id"
	case "duration":
		return "h.watched_ms " + dir + ", h.started_at DESC, h.id"
	case "progress":
		return "(CASE WHEN h.duration_ms > 0 THEN h.position_ms * 1.0 / h.duration_ms ELSE 0 END) " + dir + ", h.started_at DESC, h.id"
	default:
		return "h.started_at " + dir + ", h.id"
	}
}

// ListPlaybackHistory returns one page of history plus the total matching rows.
func (s *Store) ListPlaybackHistory(ctx context.Context, f HistoryFilter, sortBy HistorySort, limit, offset int) ([]PlaybackHistoryEntry, int, error) {
	if limit <= 0 {
		limit = 50
	}
	if offset < 0 {
		offset = 0
	}
	where, args := f.where()

	var total int
	if err := s.reader.QueryRowContext(ctx, `SELECT COUNT(*) FROM `+historyFrom+` WHERE `+where, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	rows, err := s.reader.QueryContext(ctx, `
		SELECT h.id, h.session_id, h.user_id, COALESCE(u.username, ''), COALESCE(u.display_name, ''), COALESCE(u.avatar_path, ''), COALESCE(u.avatar_icon, ''), h.item_id, h.library_id, h.kind, h.title,
		       h.series_title, h.year, h.season_number, h.episode_number, h.mode, h.client_name, h.client_ip, h.hw_accel,
		       h.video_codec, h.video_width, h.video_height, h.video_hdr, h.audio_codec, h.audio_channels, h.bitrate,
		       h.started_at, h.ended_at, h.watched_ms, h.position_ms, h.duration_ms, h.completed, `+historyStatusSQL+`
		FROM `+historyFrom+`
		WHERE `+where+`
		ORDER BY `+sortBy.orderBy()+`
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
		if err := rows.Scan(&e.ID, &e.SessionID, &e.UserID, &e.Username, &e.DisplayName, &e.AvatarPath, &e.AvatarIcon, &e.ItemID, &e.LibraryID, &e.Kind, &e.Title,
			&e.SeriesTitle, &e.Year, &e.SeasonNumber, &e.EpisodeNumber, &e.Mode, &e.ClientName, &e.ClientIP, &e.HWAccel,
			&e.VideoCodec, &e.VideoWidth, &e.VideoHeight, &e.VideoHDR, &e.AudioCodec, &e.AudioChannels, &e.Bitrate,
			&started, &ended, &e.WatchedMS, &e.PositionMS, &e.DurationMS, &completed, &e.Status); err != nil {
			return nil, 0, err
		}
		e.StartedAt, _ = time.Parse(time.RFC3339Nano, started)
		e.EndedAt, _ = time.Parse(time.RFC3339Nano, ended)
		e.Completed = completed == 1
		out = append(out, e)
	}
	return out, total, rows.Err()
}

// PlaybackHistorySummary returns the headline totals of a filter, e.g. for comparing a range with
// the one before it.
func (s *Store) PlaybackHistorySummary(ctx context.Context, f HistoryFilter) (HistorySummary, error) {
	where, args := f.where()
	var st HistorySummary
	play := historyPlaySQL
	playN := `SUM(CASE WHEN ` + play + ` THEN 1 ELSE 0 END)`
	hdr := `(h.video_hdr <> '' AND lower(h.video_hdr) <> 'sdr')`

	var first, last sql.NullString
	if err := s.reader.QueryRowContext(ctx, `
		SELECT COALESCE(`+playN+`, 0), COALESCE(SUM(h.watched_ms), 0),
		       COUNT(DISTINCT CASE WHEN `+play+` THEN h.item_id END),
		       COUNT(DISTINCT CASE WHEN `+play+` THEN h.user_id END),
		       COALESCE(SUM(CASE WHEN `+play+` THEN h.watched_ms END), 0),
		       COALESCE(SUM(CASE WHEN `+play+` AND (`+historyStatusSQL+`) = 'watched' THEN 1 ELSE 0 END), 0),
		       COALESCE(SUM(CASE WHEN `+play+` AND `+hdr+` THEN 1 ELSE 0 END), 0),
		       MIN(CASE WHEN `+play+` THEN h.started_at END),
		       MAX(CASE WHEN `+play+` THEN h.ended_at END)
		FROM `+historyFrom+` WHERE `+where, args...).Scan(
		&st.Plays, &st.WatchedMS, &st.UniqueItems, &st.UniqueUsers, &st.AvgSessionMS, &st.CompletedPlays, &st.HDRPlays,
		&first, &last); err != nil {
		return st, err
	}
	if st.Plays > 0 {
		st.AvgSessionMS /= int64(st.Plays)
	} else {
		st.AvgSessionMS = 0
	}
	if first.Valid {
		st.FirstPlayedAt, _ = time.Parse(time.RFC3339Nano, first.String)
	}
	if last.Valid {
		st.LastPlayedAt, _ = time.Parse(time.RFC3339Nano, last.String)
	}
	return st, nil
}

// PlaybackHistoryStats aggregates history. includeUsers adds the per-user breakdown (admin only).
func (s *Store) PlaybackHistoryStats(ctx context.Context, f HistoryFilter, includeUsers bool) (HistoryStats, error) {
	where, args := f.where()
	var st HistoryStats
	play := historyPlaySQL
	playN := `SUM(CASE WHEN ` + play + ` THEN 1 ELSE 0 END)`

	summary, err := s.PlaybackHistorySummary(ctx, f)
	if err != nil {
		return st, err
	}
	st.HistorySummary = summary

	// scan runs an aggregate query over the filter, handing each row to fn.
	scan := func(q string, qargs []any, fn func(*sql.Rows) error) error {
		rows, err := s.reader.QueryContext(ctx, q, qargs...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			if err := fn(rows); err != nil {
				return err
			}
		}
		return rows.Err()
	}

	if err := scan(`SELECT h.mode, `+playN+`, SUM(h.watched_ms) FROM `+historyFrom+` WHERE `+where+`
		GROUP BY h.mode ORDER BY 2 DESC, h.mode`, args, func(r *sql.Rows) error {
		var m HistoryModeStat
		if err := r.Scan(&m.Mode, &m.Plays, &m.WatchedMS); err != nil {
			return err
		}
		st.ByMode = append(st.ByMode, m)
		return nil
	}); err != nil {
		return st, err
	}

	// Episodes roll up to their series (identified by library and title, as Next Up does) so a
	// binge counts for the show; within a single series they are listed one by one. The bare
	// columns come from each group's most recently started session (SQLite's MAX() rule).
	group := `CASE WHEN h.kind = 'episode' AND h.series_title <> '' THEN 's:' || h.library_id || ':' || h.series_title ELSE 'i:' || h.item_id END`
	kind := `CASE WHEN h.kind = 'episode' AND h.series_title <> '' THEN 'series' ELSE h.kind END`
	if f.SeriesTitle != "" {
		group, kind = `h.item_id`, `h.kind`
	}
	if err := scan(`
		SELECT `+kind+`, h.item_id, h.library_id, h.title, h.series_title, h.year, h.season_number, h.episode_number,
		       MAX(h.started_at), `+playN+`, SUM(h.watched_ms)
		FROM `+historyFrom+` WHERE `+where+`
		GROUP BY `+group+` HAVING `+playN+` > 0
		ORDER BY SUM(h.watched_ms) DESC, `+group+` LIMIT 10`, args, func(r *sql.Rows) error {
		var t HistoryTitleStat
		var lastStarted string
		if err := r.Scan(&t.Kind, &t.ItemID, &t.LibraryID, &t.Title, &t.SeriesTitle, &t.Year, &t.SeasonNumber, &t.EpisodeNumber,
			&lastStarted, &t.Plays, &t.WatchedMS); err != nil {
			return err
		}
		if t.Kind == "series" {
			t.Title, t.Year, t.SeasonNumber, t.EpisodeNumber = t.SeriesTitle, 0, 0, 0
		}
		st.TopTitles = append(st.TopTitles, t)
		return nil
	}); err != nil {
		return st, err
	}

	if err := s.bucketHistory(ctx, f, where, args, play, playN, &st); err != nil {
		return st, err
	}

	if err := scan(`SELECT CASE WHEN h.client_name = '' THEN 'Unknown' ELSE h.client_name END, `+playN+`, SUM(h.watched_ms)
		FROM `+historyFrom+` WHERE `+where+` GROUP BY 1 HAVING `+playN+` > 0 ORDER BY 2 DESC, 1 LIMIT 8`, args, func(r *sql.Rows) error {
		var c HistoryClientStat
		if err := r.Scan(&c.Client, &c.Plays, &c.WatchedMS); err != nil {
			return err
		}
		st.ByClient = append(st.ByClient, c)
		return nil
	}); err != nil {
		return st, err
	}

	if err := scan(`SELECT `+historyQualitySQL+` AS q, `+playN+`
		FROM `+historyFrom+` WHERE `+where+` GROUP BY q HAVING `+playN+` > 0 ORDER BY 2 DESC`, args, func(r *sql.Rows) error {
		var q HistoryQualityStat
		if err := r.Scan(&q.Label, &q.Plays); err != nil {
			return err
		}
		st.Quality = append(st.Quality, q)
		return nil
	}); err != nil {
		return st, err
	}

	// Local vs remote needs the address, which SQL can't classify: group by IP and classify here.
	if err := scan(`SELECT h.client_ip, `+playN+` FROM `+historyFrom+` WHERE `+where+` GROUP BY h.client_ip`, args, func(r *sql.Rows) error {
		var ip string
		var n int
		if err := r.Scan(&ip, &n); err != nil {
			return err
		}
		if IsLocalIP(ip) {
			st.LocalPlays += n
		} else if ip != "" {
			st.RemotePlays += n
		}
		return nil
	}); err != nil {
		return st, err
	}

	// Peak concurrency: a running sum over session starts (+1) and ends (-1) in time order. Ends
	// sort before starts at the same instant so back-to-back sessions don't overlap.
	peakArgs := append(append([]any{}, args...), args...)
	if err := s.reader.QueryRowContext(ctx, `
		SELECT COALESCE(MAX(c), 0) FROM (
			SELECT SUM(d) OVER (ORDER BY t, d ROWS UNBOUNDED PRECEDING) AS c FROM (
				SELECT h.started_at AS t, 1 AS d FROM `+historyFrom+` WHERE `+where+` AND `+play+`
				UNION ALL
				SELECT h.ended_at, -1 FROM `+historyFrom+` WHERE `+where+` AND `+play+`
			)
		)`, peakArgs...).Scan(&st.PeakConcurrent); err != nil {
		return st, err
	}

	if includeUsers {
		if err := scan(`
			SELECT h.user_id, COALESCE(u.username, ''), COALESCE(u.display_name, ''), COALESCE(u.avatar_path, ''), COALESCE(u.avatar_icon, ''), `+playN+`, SUM(h.watched_ms)
			FROM `+historyFrom+` WHERE `+where+` GROUP BY h.user_id
			ORDER BY SUM(h.watched_ms) DESC, h.user_id LIMIT 20`, args, func(r *sql.Rows) error {
			var u HistoryUserStat
			if err := r.Scan(&u.UserID, &u.Username, &u.DisplayName, &u.AvatarPath, &u.AvatarIcon, &u.Plays, &u.WatchedMS); err != nil {
				return err
			}
			st.ByUser = append(st.ByUser, u)
			return nil
		}); err != nil {
			return st, err
		}
	}
	return st, nil
}

// bucketHistory fills the per-day series and the weekday × hour heatmap in the filter's time
// zone. SQL groups by UTC quarter-hour; Go maps each into local time, which (unlike a fixed offset)
// stays right across daylight-saving changes. Quarters, because some zones are 30 or 45 minutes off.
func (s *Store) bucketHistory(ctx context.Context, f HistoryFilter, where string, args []any, play, playN string, st *HistoryStats) error {
	loc := f.location()
	rows, err := s.reader.QueryContext(ctx, `
		SELECT substr(h.started_at, 1, 14) || CASE
			WHEN substr(h.started_at, 15, 2) < '15' THEN '00'
			WHEN substr(h.started_at, 15, 2) < '30' THEN '15'
			WHEN substr(h.started_at, 15, 2) < '45' THEN '30'
			ELSE '45' END, `+playN+`, SUM(h.watched_ms)
		FROM `+historyFrom+` WHERE `+where+` GROUP BY 1 ORDER BY 1`, args...)
	if err != nil {
		return err
	}
	defer rows.Close()

	byDay := map[string]*HistoryDayStat{}
	var firstDay, lastDay time.Time
	for rows.Next() {
		var quarter string
		var plays int
		var watched int64
		if err := rows.Scan(&quarter, &plays, &watched); err != nil {
			return err
		}
		t, perr := time.ParseInLocation("2006-01-02T15:04", quarter, time.UTC)
		if perr != nil {
			continue
		}
		local := t.In(loc)
		key := local.Format("2006-01-02")
		d := byDay[key]
		if d == nil {
			d = &HistoryDayStat{Day: key}
			byDay[key] = d
		}
		d.Plays += plays
		d.WatchedMS += watched
		st.Heatmap[local.Weekday()][local.Hour()] += plays

		day := localDay(local)
		if firstDay.IsZero() || day.Before(firstDay) {
			firstDay = day
		}
		if day.After(lastDay) {
			lastDay = day
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}

	// Zero-fill the range: from the filter's start (or the first session) to its end (or today).
	start, end := firstDay, localDay(time.Now().In(loc))
	if !f.Since.IsZero() {
		start = localDay(f.Since.In(loc))
	}
	if !f.Until.IsZero() {
		end = localDay(f.Until.Add(-time.Millisecond).In(loc))
	}
	if lastDay.After(end) {
		end = lastDay
	}
	if start.IsZero() || start.After(end) {
		return nil
	}
	if earliest := end.AddDate(0, 0, -historyMaxDailyBuckets); start.Before(earliest) {
		start = earliest
	}
	for day := start; !day.After(end); day = day.AddDate(0, 0, 1) {
		key := day.Format("2006-01-02")
		if d := byDay[key]; d != nil {
			st.Daily = append(st.Daily, *d)
		} else {
			st.Daily = append(st.Daily, HistoryDayStat{Day: key})
		}
	}
	return nil
}

// localDay is midnight of t's calendar day, as a UTC date (so stepping by days ignores DST).
func localDay(t time.Time) time.Time {
	return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC)
}

// PlaybackHistoryOptions returns the clients (and, unless f.UserID is set, users) present in
// the history within f's library/user scope, for filter dropdowns.
func (s *Store) PlaybackHistoryOptions(ctx context.Context, f HistoryFilter, includeUsers bool) (HistoryOptions, error) {
	scope := HistoryFilter{UserID: f.UserID, RestrictLibraries: f.RestrictLibraries, LibraryIDs: f.LibraryIDs, HiddenItemIDs: f.HiddenItemIDs}
	where, args := scope.where()
	var out HistoryOptions

	rows, err := s.reader.QueryContext(ctx, `SELECT DISTINCT h.client_name FROM `+historyFrom+`
		WHERE `+where+` AND h.client_name <> '' ORDER BY h.client_name COLLATE NOCASE LIMIT 100`, args...)
	if err != nil {
		return out, err
	}
	for rows.Next() {
		var c string
		if err := rows.Scan(&c); err != nil {
			rows.Close()
			return out, err
		}
		out.Clients = append(out.Clients, c)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return out, err
	}
	if !includeUsers {
		return out, nil
	}
	urows, err := s.reader.QueryContext(ctx, `SELECT DISTINCT h.user_id, COALESCE(u.username, ''), COALESCE(u.display_name, ''), COALESCE(u.avatar_path, ''), COALESCE(u.avatar_icon, '')
		FROM `+historyFrom+` WHERE `+where+` ORDER BY 2 COLLATE NOCASE LIMIT 200`, args...)
	if err != nil {
		return out, err
	}
	defer urows.Close()
	for urows.Next() {
		var u HistoryUserStat
		if err := urows.Scan(&u.UserID, &u.Username, &u.DisplayName, &u.AvatarPath, &u.AvatarIcon); err != nil {
			return out, err
		}
		out.Users = append(out.Users, u)
	}
	return out, urows.Err()
}
