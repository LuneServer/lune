package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/netip"
	"sort"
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
	// historyPeakScanLimit bounds the sessions scanned for the peak-concurrency sweep.
	historyPeakScanLimit = 200_000
)

// HistoryHeartbeat is one progress report for a playback session.
type HistoryHeartbeat struct {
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
	At            time.Time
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

// HistoryFilter scopes history and statistics queries.
type HistoryFilter struct {
	UserID string // "" = every user (admin views)
	Since  time.Time
	Until  time.Time
	Search string // matches title, series, user, client and IP
	Mode   string // direct | remux | transcode
	Kind   string // movie | episode | ...
	Client string
	Status string // watched | engaged | abandoned
	// RestrictLibraries limits results to LibraryIDs (an empty list matches nothing).
	RestrictLibraries bool
	LibraryIDs        []string
	// TZOffsetMin shifts bucketed statistics (days, hours) into the viewer's local time.
	TZOffsetMin int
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

type HistoryTitleStat struct {
	Title     string
	Kind      string
	ItemID    string
	Plays     int
	WatchedMS int64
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

type HistoryStats struct {
	Plays          int
	WatchedMS      int64
	UniqueItems    int
	UniqueUsers    int
	AvgSessionMS   int64 // mean watched time of plays
	CompletedPlays int   // plays that reached "watched"
	HDRPlays       int
	PeakConcurrent int
	LocalPlays     int
	RemotePlays    int
	ByMode         []HistoryModeStat
	TopTitles      []HistoryTitleStat
	Daily          []HistoryDayStat
	ByUser         []HistoryUserStat
	ByClient       []HistoryClientStat
	Quality        []HistoryQualityStat
	// Heatmap[weekday][hour] counts plays by start time (weekday 0 = Sunday).
	Heatmap [7][24]int
}

// HistoryOptions lists the values the filter dropdowns offer.
type HistoryOptions struct {
	Clients []string
	Users   []HistoryUserStat
}

func historyTime(t time.Time) string {
	return t.UTC().Format("2006-01-02T15:04:05.000Z")
}

// IsLocalIP reports whether ip is a loopback, private or link-local address.
func IsLocalIP(ip string) bool {
	a, err := netip.ParseAddr(strings.TrimSpace(ip))
	if err != nil {
		return false
	}
	a = a.Unmap()
	return a.IsLoopback() || a.IsPrivate() || a.IsLinkLocalUnicast()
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
		endedStr  string
		prevPos   int64
		prevWatch int64
		prevDone  int
		prevMode  string
		rowID     string
		exists    = true
	)
	err = tx.QueryRowContext(ctx, `
		SELECT id, ended_at, position_ms, watched_ms, completed, mode FROM playback_history WHERE session_id = ?
	`, hb.SessionID).Scan(&rowID, &endedStr, &prevPos, &prevWatch, &prevDone, &prevMode)
	if errors.Is(err, sql.ErrNoRows) {
		exists = false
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
				 started_at, ended_at, watched_ms, position_ms, duration_ms, completed,
				 client_ip, hw_accel, video_codec, video_height, video_hdr, audio_codec, audio_channels, bitrate,
				 season_number, episode_number, year)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`, uuid.NewString(), hb.SessionID, hb.UserID, hb.Item.ID, hb.Item.LibraryID, hb.Item.Kind,
			hb.Item.Title, hb.Item.SeriesTitle, hb.Mode, hb.ClientName,
			historyTime(hb.At), historyTime(hb.At), hb.PositionMS, duration, completed,
			hb.ClientIP, hb.HWAccel, hb.VideoCodec, hb.Item.VideoHeight, hb.VideoHDR, hb.AudioCodec, hb.AudioChannels, hb.Bitrate,
			deref(hb.Item.SeasonNumber), deref(hb.Item.EpisodeNumber), deref(hb.Item.Year))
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
	mode := prevMode
	if mode == "" {
		mode = hb.Mode
	}
	_, err = tx.ExecContext(ctx, `
		UPDATE playback_history
		SET ended_at = ?, watched_ms = ?, position_ms = ?, duration_ms = ?, completed = ?, mode = ?
		WHERE id = ?
	`, historyTime(hb.At), watched, hb.PositionMS, duration, completed, mode, rowID)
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
	return strings.Join(conds, " AND "), args
}

const historyFrom = `playback_history h LEFT JOIN users u ON u.id = h.user_id`

func (o HistorySort) orderBy() string {
	dir := "ASC"
	if o.Desc {
		dir = "DESC"
	}
	switch o.Field {
	case "content":
		return "CASE WHEN h.kind = 'episode' AND h.series_title <> '' THEN h.series_title ELSE h.title END COLLATE NOCASE " + dir + ", h.started_at DESC"
	case "user":
		return "u.username COLLATE NOCASE " + dir + ", h.started_at DESC"
	case "duration":
		return "h.watched_ms " + dir + ", h.started_at DESC"
	case "progress":
		return "(CASE WHEN h.duration_ms > 0 THEN h.position_ms * 1.0 / h.duration_ms ELSE 0 END) " + dir + ", h.started_at DESC"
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
		       h.video_codec, h.video_height, h.video_hdr, h.audio_codec, h.audio_channels, h.bitrate,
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
			&e.VideoCodec, &e.VideoHeight, &e.VideoHDR, &e.AudioCodec, &e.AudioChannels, &e.Bitrate,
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

func tzModifier(min int) string { return fmt.Sprintf("%+d minutes", min) }

// PlaybackHistoryStats aggregates history. includeUsers adds the per-user breakdown (admin only).
func (s *Store) PlaybackHistoryStats(ctx context.Context, f HistoryFilter, includeUsers bool) (HistoryStats, error) {
	where, args := f.where()
	var st HistoryStats

	// A "play" is a session that was watched for at least historyMinPlayMS or finished.
	play := `(h.watched_ms >= ` + strconv.Itoa(historyMinPlayMS) + ` OR h.completed = 1)`
	playN := `SUM(CASE WHEN ` + play + ` THEN 1 ELSE 0 END)`
	hdr := `(h.video_hdr <> '' AND lower(h.video_hdr) <> 'sdr')`
	tz := tzModifier(f.TZOffsetMin)

	if err := s.reader.QueryRowContext(ctx, `
		SELECT COALESCE(`+playN+`, 0), COALESCE(SUM(h.watched_ms), 0),
		       COUNT(DISTINCT CASE WHEN `+play+` THEN h.item_id END),
		       COUNT(DISTINCT CASE WHEN `+play+` THEN h.user_id END),
		       COALESCE(SUM(CASE WHEN `+play+` THEN h.watched_ms END), 0),
		       COALESCE(SUM(CASE WHEN `+play+` AND (`+historyStatusSQL+`) = 'watched' THEN 1 ELSE 0 END), 0),
		       COALESCE(SUM(CASE WHEN `+play+` AND `+hdr+` THEN 1 ELSE 0 END), 0)
		FROM `+historyFrom+` WHERE `+where, args...).Scan(
		&st.Plays, &st.WatchedMS, &st.UniqueItems, &st.UniqueUsers, &st.AvgSessionMS, &st.CompletedPlays, &st.HDRPlays); err != nil {
		return st, err
	}
	if st.Plays > 0 {
		st.AvgSessionMS /= int64(st.Plays)
	} else {
		st.AvgSessionMS = 0
	}

	// scan runs a two-column-or-more aggregate query, handing each row to fn.
	scan := func(q string, fn func(*sql.Rows) error) error {
		rows, err := s.reader.QueryContext(ctx, q, args...)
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
		GROUP BY h.mode ORDER BY 2 DESC, h.mode`, func(r *sql.Rows) error {
		var m HistoryModeStat
		if err := r.Scan(&m.Mode, &m.Plays, &m.WatchedMS); err != nil {
			return err
		}
		st.ByMode = append(st.ByMode, m)
		return nil
	}); err != nil {
		return st, err
	}

	// Episodes roll up to their series so a binge counts for the show, not a single episode.
	if err := scan(`
		SELECT CASE WHEN h.kind = 'episode' AND h.series_title <> '' THEN h.series_title ELSE h.title END AS name,
		       CASE WHEN h.kind = 'episode' AND h.series_title <> '' THEN 'series' ELSE h.kind END AS k,
		       MAX(h.item_id), `+playN+`, SUM(h.watched_ms)
		FROM `+historyFrom+` WHERE `+where+`
		GROUP BY name, k HAVING `+playN+` > 0
		ORDER BY SUM(h.watched_ms) DESC, name LIMIT 10`, func(r *sql.Rows) error {
		var t HistoryTitleStat
		if err := r.Scan(&t.Title, &t.Kind, &t.ItemID, &t.Plays, &t.WatchedMS); err != nil {
			return err
		}
		st.TopTitles = append(st.TopTitles, t)
		return nil
	}); err != nil {
		return st, err
	}

	dayArgs := append([]any{tz}, args...)
	dayRows, err := s.reader.QueryContext(ctx, `
		SELECT substr(datetime(h.started_at, ?), 1, 10), `+playN+`, SUM(h.watched_ms)
		FROM `+historyFrom+` WHERE `+where+` GROUP BY 1 ORDER BY 1`, dayArgs...)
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

	heatRows, err := s.reader.QueryContext(ctx, `
		SELECT CAST(strftime('%w', datetime(h.started_at, ?)) AS INTEGER),
		       CAST(strftime('%H', datetime(h.started_at, ?)) AS INTEGER), COUNT(*)
		FROM `+historyFrom+` WHERE `+where+` AND `+play+` GROUP BY 1, 2`, append([]any{tz, tz}, args...)...)
	if err != nil {
		return st, err
	}
	for heatRows.Next() {
		var wd, hr, n int
		if err := heatRows.Scan(&wd, &hr, &n); err != nil {
			heatRows.Close()
			return st, err
		}
		if wd >= 0 && wd < 7 && hr >= 0 && hr < 24 {
			st.Heatmap[wd][hr] = n
		}
	}
	heatRows.Close()
	if err := heatRows.Err(); err != nil {
		return st, err
	}

	if err := scan(`SELECT CASE WHEN h.client_name = '' THEN 'Unknown' ELSE h.client_name END, `+playN+`, SUM(h.watched_ms)
		FROM `+historyFrom+` WHERE `+where+` GROUP BY 1 HAVING `+playN+` > 0 ORDER BY 2 DESC, 1 LIMIT 8`, func(r *sql.Rows) error {
		var c HistoryClientStat
		if err := r.Scan(&c.Client, &c.Plays, &c.WatchedMS); err != nil {
			return err
		}
		st.ByClient = append(st.ByClient, c)
		return nil
	}); err != nil {
		return st, err
	}

	if err := scan(`SELECT CASE WHEN h.video_height >= 1800 THEN '4K' WHEN h.video_height >= 1000 THEN '1080p'
			WHEN h.video_height >= 700 THEN '720p' WHEN h.video_height > 0 THEN 'SD' ELSE 'Unknown' END AS q, `+playN+`
		FROM `+historyFrom+` WHERE `+where+` GROUP BY q HAVING `+playN+` > 0 ORDER BY 2 DESC`, func(r *sql.Rows) error {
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
	if err := scan(`SELECT h.client_ip, `+playN+` FROM `+historyFrom+` WHERE `+where+` GROUP BY h.client_ip`, func(r *sql.Rows) error {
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

	// Peak concurrency: sweep session start/end events in time order.
	type edge struct {
		at    string
		delta int
	}
	var edges []edge
	if err := scan(`SELECT h.started_at, h.ended_at FROM `+historyFrom+` WHERE `+where+` AND `+play+`
		ORDER BY h.started_at LIMIT `+strconv.Itoa(historyPeakScanLimit), func(r *sql.Rows) error {
		var a, b string
		if err := r.Scan(&a, &b); err != nil {
			return err
		}
		edges = append(edges, edge{a, 1}, edge{b, -1})
		return nil
	}); err != nil {
		return st, err
	}
	// Ends sort before starts at the same instant so back-to-back sessions don't overlap.
	sort.Slice(edges, func(i, j int) bool {
		if edges[i].at != edges[j].at {
			return edges[i].at < edges[j].at
		}
		return edges[i].delta < edges[j].delta
	})
	cur := 0
	for _, e := range edges {
		cur += e.delta
		if cur > st.PeakConcurrent {
			st.PeakConcurrent = cur
		}
	}

	if includeUsers {
		if err := scan(`
			SELECT h.user_id, COALESCE(u.username, ''), COALESCE(u.display_name, ''), COALESCE(u.avatar_path, ''), COALESCE(u.avatar_icon, ''), `+playN+`, SUM(h.watched_ms)
			FROM `+historyFrom+` WHERE `+where+` GROUP BY h.user_id
			ORDER BY SUM(h.watched_ms) DESC, h.user_id LIMIT 20`, func(r *sql.Rows) error {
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

// PlaybackHistoryOptions returns the clients (and, unless f.UserID is set, users) present in
// the history within f's library/user scope, for filter dropdowns.
func (s *Store) PlaybackHistoryOptions(ctx context.Context, f HistoryFilter, includeUsers bool) (HistoryOptions, error) {
	scope := HistoryFilter{UserID: f.UserID, RestrictLibraries: f.RestrictLibraries, LibraryIDs: f.LibraryIDs}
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
