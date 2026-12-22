package api

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/store"
)

type PlaybackHistoryEntryDTO struct {
	ID            string    `json:"id"`
	UserID        string    `json:"user_id"`
	Username      string    `json:"username,omitempty"`
	DisplayName   string    `json:"display_name,omitempty"`
	AvatarURL     string    `json:"avatar_url,omitempty"`
	AvatarIcon    string    `json:"avatar_icon,omitempty"`
	ItemID        string    `json:"item_id"`
	LibraryID     string    `json:"library_id"`
	Kind          string    `json:"kind"`
	Title         string    `json:"title"`
	SeriesTitle   string    `json:"series_title,omitempty"`
	Year          int       `json:"year,omitempty"`
	SeasonNumber  int       `json:"season_number,omitempty"`
	EpisodeNumber int       `json:"episode_number,omitempty"`
	Mode          string    `json:"mode,omitempty" doc:"direct, remux or transcode"`
	ClientName    string    `json:"client_name,omitempty"`
	ClientIP      string    `json:"client_ip,omitempty"`
	Network       string    `json:"network,omitempty" enum:"local,remote" doc:"Whether the client address was on a private network"`
	HWAccel       string    `json:"hw_accel,omitempty"`
	VideoCodec    string    `json:"video_codec,omitempty"`
	VideoWidth    int       `json:"video_width,omitempty"`
	VideoHeight   int       `json:"video_height,omitempty"`
	VideoHDR      string    `json:"video_hdr,omitempty"`
	AudioCodec    string    `json:"audio_codec,omitempty"`
	AudioChannels int       `json:"audio_channels,omitempty"`
	Bitrate       int64     `json:"bitrate,omitempty"`
	StartedAt     time.Time `json:"started_at"`
	EndedAt       time.Time `json:"ended_at"`
	WatchedMS     int64     `json:"watched_ms"`
	PositionMS    int64     `json:"position_ms"`
	DurationMS    int64     `json:"duration_ms"`
	Completed     bool      `json:"completed"`
	Status        string    `json:"status" enum:"watched,engaged,abandoned"`

	Item     *MediaItemSummaryDTO `json:"item,omitempty" doc:"With item_state: the title as it is in the library now; absent when it was removed"`
	Progress *ProgressDTO         `json:"progress,omitempty" doc:"With item_state: where the user has got to in the title since, across all sessions"`
}

// HistoryQuery holds the filters shared by every history and statistics endpoint.
type HistoryQuery struct {
	Days            int    `query:"days" default:"0" minimum:"0" maximum:"3650" doc:"Only sessions started in the last N days; 0 = all time. Ignored when from/to are set"`
	From            string `query:"from" doc:"Start date (YYYY-MM-DD, viewer's time zone), inclusive"`
	To              string `query:"to" doc:"End date (YYYY-MM-DD, viewer's time zone), inclusive"`
	Search          string `query:"q" maxLength:"100" doc:"Matches title, series, user, client and IP"`
	Mode            string `query:"mode" enum:"direct,remux,transcode," doc:"Playback type"`
	Kind            string `query:"kind" maxLength:"32"`
	Client          string `query:"client" maxLength:"100"`
	Status          string `query:"status" enum:"watched,engaged,abandoned,"`
	ItemID          string `query:"item_id" maxLength:"64" doc:"Only sessions of this item"`
	SeriesLibraryID string `query:"series_library_id" maxLength:"64" doc:"With series_title: only episodes of this series"`
	SeriesTitle     string `query:"series_title" maxLength:"500" doc:"With series_library_id: only episodes of this series"`
	TZ              string `query:"tz" maxLength:"64" doc:"Viewer's IANA time zone (e.g. Europe/London) for dates and day/hour buckets; takes precedence over tz_offset"`
	TZOffsetMin     int    `query:"tz_offset" default:"0" minimum:"-840" maximum:"840" doc:"Viewer's UTC offset in minutes, used when tz is absent or unknown"`
}

type PlaybackHistoryInput struct {
	HistoryQuery
	Limit     int    `query:"limit" default:"50" minimum:"1" maximum:"200"`
	Offset    int    `query:"offset" default:"0" minimum:"0"`
	Sort      string `query:"sort" default:"date" enum:"date,content,user,duration,progress"`
	Order     string `query:"order" default:"desc" enum:"asc,desc"`
	PlaysOnly bool   `query:"plays_only" doc:"Hide sessions too short to count as a play (under 30s and unfinished)"`
	AsOf      string `query:"as_of" doc:"RFC 3339 time from the first page's response: later pages ignore sessions started after it, so paging stays stable while new sessions arrive"`
}

type UserPlaybackHistoryInput struct {
	PlaybackHistoryInput
	ItemState bool `query:"item_state" doc:"Also return each entry's title as it is now (item) and the user's current progress on it (progress)"`
}

type AdminPlaybackHistoryInput struct {
	PlaybackHistoryInput
	UserID string `query:"user_id" doc:"Restrict to one user"`
}

type PlaybackHistoryResponse struct {
	Body struct {
		Entries []PlaybackHistoryEntryDTO `json:"entries"`
		Total   int                       `json:"total"`
		AsOf    time.Time                 `json:"as_of" doc:"Pass as as_of when loading further pages"`
	}
}

type PlaybackStatsInput struct {
	HistoryQuery
}

type AdminPlaybackStatsInput struct {
	PlaybackStatsInput
	UserID string `query:"user_id" doc:"Restrict to one user"`
}

type ModeStatDTO struct {
	Mode      string `json:"mode"`
	Plays     int    `json:"plays"`
	WatchedMS int64  `json:"watched_ms"`
}

type TitleStatDTO struct {
	Kind          string `json:"kind" doc:"series, episode, movie, ..."`
	ItemID        string `json:"item_id" doc:"The item, or for a series its most recently played episode"`
	LibraryID     string `json:"library_id"`
	Title         string `json:"title" doc:"Item title, or the series title for a series"`
	SeriesTitle   string `json:"series_title,omitempty"`
	Year          int    `json:"year,omitempty"`
	SeasonNumber  int    `json:"season_number,omitempty"`
	EpisodeNumber int    `json:"episode_number,omitempty"`
	Plays         int    `json:"plays"`
	WatchedMS     int64  `json:"watched_ms"`
}

type DayStatDTO struct {
	Day       string `json:"day" doc:"Date in the viewer's time zone, YYYY-MM-DD"`
	Plays     int    `json:"plays"`
	WatchedMS int64  `json:"watched_ms"`
}

type UserStatDTO struct {
	UserID      string `json:"user_id"`
	Username    string `json:"username"`
	DisplayName string `json:"display_name,omitempty"`
	AvatarURL   string `json:"avatar_url,omitempty"`
	AvatarIcon  string `json:"avatar_icon,omitempty"`
	Plays       int    `json:"plays"`
	WatchedMS   int64  `json:"watched_ms"`
}

type ClientStatDTO struct {
	Client    string `json:"client"`
	Plays     int    `json:"plays"`
	WatchedMS int64  `json:"watched_ms"`
}

type QualityStatDTO struct {
	Label string `json:"label"`
	Plays int    `json:"plays"`
}

// PlaybackSummaryDTO holds headline totals.
type PlaybackSummaryDTO struct {
	Plays          int        `json:"plays"`
	WatchedMS      int64      `json:"watched_ms"`
	UniqueItems    int        `json:"unique_items"`
	UniqueUsers    int        `json:"unique_users"`
	AvgSessionMS   int64      `json:"avg_session_ms"`
	CompletedPlays int        `json:"completed_plays"`
	HDRPlays       int        `json:"hdr_plays"`
	FirstPlayedAt  *time.Time `json:"first_played_at,omitempty"`
	LastPlayedAt   *time.Time `json:"last_played_at,omitempty"`
}

type PlaybackStatsDTO struct {
	PlaybackSummaryDTO
	// Previous covers the same filters over the equally long range just before this one.
	Previous       *PlaybackSummaryDTO `json:"previous,omitempty" doc:"Totals for the preceding range of equal length; absent for all-time ranges"`
	PeakConcurrent int                 `json:"peak_concurrent"`
	LocalPlays     int                 `json:"local_plays"`
	RemotePlays    int                 `json:"remote_plays"`
	ByMode         []ModeStatDTO       `json:"by_mode"`
	TopTitles      []TitleStatDTO      `json:"top_titles"`
	Daily          []DayStatDTO        `json:"daily"`
	ByUser         []UserStatDTO       `json:"by_user,omitempty" doc:"Admin endpoint only"`
	ByClient       []ClientStatDTO     `json:"by_client"`
	Quality        []QualityStatDTO    `json:"quality"`
	Heatmap        [][]int             `json:"heatmap" doc:"7 rows (Sunday first) of 24 hourly play counts, in the viewer's time zone"`
}

type PlaybackStatsResponse struct {
	Body PlaybackStatsDTO
}

type HistoryOptionsResponse struct {
	Body struct {
		Clients []string      `json:"clients"`
		Users   []UserStatDTO `json:"users,omitempty"`
	}
}

// historyLocation resolves the viewer's time zone: the IANA name when known (correct across
// daylight-saving changes), else the fixed UTC offset.
func historyLocation(q HistoryQuery) *time.Location {
	if q.TZ != "" {
		if loc, err := time.LoadLocation(q.TZ); err == nil {
			return loc
		}
	}
	return time.FixedZone("viewer", q.TZOffsetMin*60)
}

// parseHistoryFilter turns query parameters into a store filter. Dates are interpreted in the
// viewer's time zone so "today" matches what they see on screen.
func parseHistoryFilter(q HistoryQuery) (store.HistoryFilter, error) {
	loc := historyLocation(q)
	f := store.HistoryFilter{
		Search: q.Search, Mode: q.Mode, Kind: q.Kind, Client: q.Client, Status: q.Status, Location: loc,
		ItemID: q.ItemID,
	}
	if q.SeriesTitle != "" {
		if q.SeriesLibraryID == "" {
			return f, huma.Error422UnprocessableEntity("series_title needs series_library_id")
		}
		f.SeriesLibraryID, f.SeriesTitle = q.SeriesLibraryID, q.SeriesTitle
	}
	parse := func(name, v string) (time.Time, error) {
		t, err := time.ParseInLocation("2006-01-02", v, loc)
		if err != nil {
			return time.Time{}, huma.Error422UnprocessableEntity(name + " must be a YYYY-MM-DD date")
		}
		return t, nil
	}
	switch {
	case q.From != "" || q.To != "":
		if q.From != "" {
			t, err := parse("from", q.From)
			if err != nil {
				return f, err
			}
			f.Since = t.UTC()
		}
		if q.To != "" {
			t, err := parse("to", q.To)
			if err != nil {
				return f, err
			}
			// The next local midnight: a day is 23 or 25 hours long when the clocks change.
			f.Until = t.AddDate(0, 0, 1).UTC()
		}
	case q.Days > 0:
		f.Since = time.Now().UTC().AddDate(0, 0, -q.Days)
	}
	return f, nil
}

// previousHistoryFilter is f shifted back to the equally long range just before it, or false for
// an open-ended (all-time) range.
func previousHistoryFilter(f store.HistoryFilter) (store.HistoryFilter, bool) {
	if f.Since.IsZero() {
		return f, false
	}
	until := f.Until
	if until.IsZero() {
		until = time.Now().UTC()
	}
	span := until.Sub(f.Since)
	if span <= 0 {
		return f, false
	}
	prev := f
	prev.Until = f.Since
	prev.Since = f.Since.Add(-span)
	// Whole days stay whole when the clocks changed in either range.
	if loc := f.Location; loc != nil && isMidnight(f.Since.In(loc)) && isMidnight(until.In(loc)) {
		days := int(span.Round(24*time.Hour) / (24 * time.Hour))
		prev.Since = f.Since.In(loc).AddDate(0, 0, -days).UTC()
	}
	return prev, true
}

func isMidnight(t time.Time) bool {
	return t.Equal(time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, t.Location()))
}

func toPlaybackSummaryDTO(s store.HistorySummary) PlaybackSummaryDTO {
	out := PlaybackSummaryDTO{
		Plays: s.Plays, WatchedMS: s.WatchedMS, UniqueItems: s.UniqueItems, UniqueUsers: s.UniqueUsers,
		AvgSessionMS: s.AvgSessionMS, CompletedPlays: s.CompletedPlays, HDRPlays: s.HDRPlays,
	}
	if !s.FirstPlayedAt.IsZero() {
		t := s.FirstPlayedAt
		out.FirstPlayedAt = &t
	}
	if !s.LastPlayedAt.IsZero() {
		t := s.LastPlayedAt
		out.LastPlayedAt = &t
	}
	return out
}

func toPlaybackStatsDTO(st store.HistoryStats) PlaybackStatsDTO {
	out := PlaybackStatsDTO{
		PlaybackSummaryDTO: toPlaybackSummaryDTO(st.HistorySummary),
		PeakConcurrent:     st.PeakConcurrent, LocalPlays: st.LocalPlays, RemotePlays: st.RemotePlays,
		ByMode: []ModeStatDTO{}, TopTitles: []TitleStatDTO{}, Daily: []DayStatDTO{},
		ByClient: []ClientStatDTO{}, Quality: []QualityStatDTO{}, Heatmap: make([][]int, 7),
	}
	for _, m := range st.ByMode {
		out.ByMode = append(out.ByMode, ModeStatDTO(m))
	}
	for _, t := range st.TopTitles {
		out.TopTitles = append(out.TopTitles, TitleStatDTO(t))
	}
	for _, d := range st.Daily {
		out.Daily = append(out.Daily, DayStatDTO(d))
	}
	for _, u := range st.ByUser {
		out.ByUser = append(out.ByUser, toUserStatDTO(u))
	}
	for _, c := range st.ByClient {
		out.ByClient = append(out.ByClient, ClientStatDTO(c))
	}
	for _, q := range st.Quality {
		out.Quality = append(out.Quality, QualityStatDTO(q))
	}
	for i := range out.Heatmap {
		out.Heatmap[i] = st.Heatmap[i][:]
	}
	return out
}

func toUserStatDTO(u store.HistoryUserStat) UserStatDTO {
	return UserStatDTO{
		UserID: u.UserID, Username: u.Username, DisplayName: u.DisplayName, Plays: u.Plays, WatchedMS: u.WatchedMS,
		AvatarURL: avatarURLFor(store.User{ID: u.UserID, AvatarPath: u.AvatarPath}), AvatarIcon: u.AvatarIcon,
	}
}

func historyNetwork(ip string) string {
	if strings.TrimSpace(ip) == "" {
		return ""
	}
	if store.IsLocalIP(ip) {
		return "local"
	}
	return "remote"
}

func historyResponse(entries []store.PlaybackHistoryEntry, total int, asOf time.Time) *PlaybackHistoryResponse {
	out := &PlaybackHistoryResponse{}
	out.Body.Total = total
	out.Body.AsOf = asOf
	out.Body.Entries = make([]PlaybackHistoryEntryDTO, 0, len(entries))
	for _, e := range entries {
		out.Body.Entries = append(out.Body.Entries, PlaybackHistoryEntryDTO{
			ID: e.ID, UserID: e.UserID, Username: e.Username, DisplayName: e.DisplayName,
			AvatarURL: avatarURLFor(store.User{ID: e.UserID, AvatarPath: e.AvatarPath}), AvatarIcon: e.AvatarIcon, ItemID: e.ItemID, LibraryID: e.LibraryID, Kind: e.Kind,
			Title: e.Title, SeriesTitle: e.SeriesTitle, Year: e.Year, SeasonNumber: e.SeasonNumber, EpisodeNumber: e.EpisodeNumber,
			Mode: e.Mode, ClientName: e.ClientName, ClientIP: e.ClientIP, Network: historyNetwork(e.ClientIP), HWAccel: e.HWAccel,
			VideoCodec: e.VideoCodec, VideoWidth: e.VideoWidth, VideoHeight: e.VideoHeight, VideoHDR: e.VideoHDR, AudioCodec: e.AudioCodec,
			AudioChannels: e.AudioChannels, Bitrate: e.Bitrate,
			StartedAt: e.StartedAt, EndedAt: e.EndedAt, WatchedMS: e.WatchedMS, PositionMS: e.PositionMS,
			DurationMS: e.DurationMS, Completed: e.Completed, Status: e.Status,
		})
	}
	return out
}

// userHistoryScope limits a filter to the caller's own sessions of titles they may see now. What is
// left out isn't reported anywhere, since even a count would give it away; nothing is deleted, so the
// plays return if access does.
func userHistoryScope(ctx context.Context, st *store.Store, user store.User, f store.HistoryFilter) (store.HistoryFilter, error) {
	ids, unrestricted, err := st.AccessibleLibraryIDs(ctx, user)
	if err != nil {
		return f, err
	}
	f.UserID = user.ID
	f.RestrictLibraries = !unrestricted
	f.LibraryIDs = ids
	f.HiddenItemIDs, err = st.HiddenHistoryItems(ctx, store.HistoryViewer{
		UserID: user.ID, RestrictLibraries: !unrestricted, LibraryIDs: ids, MaxContentRating: user.EffectiveMaxContentRating(),
	})
	return f, err
}

// attachItemState adds what has become of each entry's title since: the title itself, unless it was
// deleted, and how far they have got. A history row alone can't tell either.
func attachItemState(ctx context.Context, st *store.Store, authSvc *auth.Service, user store.User, f store.HistoryFilter, entries []PlaybackHistoryEntryDTO) error {
	var ids []string
	seen := make(map[string]bool)
	for _, e := range entries {
		if !seen[e.ItemID] {
			seen[e.ItemID] = true
			ids = append(ids, e.ItemID)
		}
	}
	items, err := st.GetMediaItemsByIDs(ctx, ids)
	if err != nil {
		return err
	}
	progress, err := st.ListPlaybackProgress(ctx, user.ID, ids)
	if err != nil {
		return err
	}
	visible := make(map[string]*MediaItemSummaryDTO, len(items))
	for _, item := range items {
		// Already left out by userHistoryScope; checked again in case access changed in between.
		if f.RestrictLibraries && !slices.Contains(f.LibraryIDs, item.LibraryID) {
			continue
		}
		if canAccessItemRating(ctx, authSvc, user, item) {
			dto := toMediaSummaryDTO(item)
			visible[item.ID] = &dto
		}
	}
	for i := range entries {
		e := &entries[i]
		if e.Item = visible[e.ItemID]; e.Item == nil {
			continue
		}
		if p, ok := progress[e.ItemID]; ok {
			e.Progress = &ProgressDTO{
				ItemID: p.ItemID, PositionMS: p.PositionMS, DurationMS: p.DurationMS,
				Completed: p.Completed, PlayCount: p.PlayCount, LastPlayedAt: p.LastPlayedAt,
			}
		}
	}
	return nil
}

func registerPlaybackHistoryRoutes(api huma.API, st *store.Store, authSvc *auth.Service) {
	requireUser := func(ctx context.Context) (store.User, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return user, huma.Error401Unauthorized("authentication required")
		}
		return user, nil
	}
	listHistory := func(ctx context.Context, f store.HistoryFilter, in PlaybackHistoryInput) (*PlaybackHistoryResponse, error) {
		asOf := time.Now().UTC()
		if in.AsOf != "" {
			t, err := time.Parse(time.RFC3339Nano, in.AsOf)
			if err != nil {
				return nil, huma.Error422UnprocessableEntity("as_of must be an RFC 3339 time")
			}
			asOf = t.UTC()
		}
		// Sessions started after the first page loaded would shift later pages: leave them out.
		if limit := asOf.Add(time.Millisecond); f.Until.IsZero() || limit.Before(f.Until) {
			f.Until = limit
		}
		f.PlaysOnly = in.PlaysOnly
		entries, total, err := st.ListPlaybackHistory(ctx, f, store.HistorySort{Field: in.Sort, Desc: in.Order != "asc"}, in.Limit, in.Offset)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load playback history", err)
		}
		return historyResponse(entries, total, asOf), nil
	}
	stats := func(ctx context.Context, f store.HistoryFilter, includeUsers bool) (*PlaybackStatsResponse, error) {
		stats, err := st.PlaybackHistoryStats(ctx, f, includeUsers)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load playback stats", err)
		}
		out := &PlaybackStatsResponse{Body: toPlaybackStatsDTO(stats)}
		if prevFilter, ok := previousHistoryFilter(f); ok {
			prev, err := st.PlaybackHistorySummary(ctx, prevFilter)
			if err != nil {
				return nil, huma.Error500InternalServerError("failed to load playback stats", err)
			}
			p := toPlaybackSummaryDTO(prev)
			out.Body.Previous = &p
		}
		return out, nil
	}

	huma.Register(api, huma.Operation{
		OperationID: "list-playback-history",
		Method:      http.MethodGet,
		Path:        "/api/v1/playback/history",
		Summary:     "List the current user's playback history (filterable, searchable, sortable)",
		Tags:        []string{"Playback"},
	}, func(ctx context.Context, in *UserPlaybackHistoryInput) (*PlaybackHistoryResponse, error) {
		user, err := requireUser(ctx)
		if err != nil {
			return nil, err
		}
		f, err := parseHistoryFilter(in.HistoryQuery)
		if err != nil {
			return nil, err
		}
		if f, err = userHistoryScope(ctx, st, user, f); err != nil {
			return nil, huma.Error500InternalServerError("failed to load playback history", err)
		}
		out, err := listHistory(ctx, f, in.PlaybackHistoryInput)
		if err != nil || !in.ItemState {
			return out, err
		}
		if err := attachItemState(ctx, st, authSvc, user, f, out.Body.Entries); err != nil {
			return nil, huma.Error500InternalServerError("failed to load playback history", err)
		}
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "get-playback-stats",
		Method:      http.MethodGet,
		Path:        "/api/v1/playback/stats",
		Summary:     "Personal watch statistics for the filtered window",
		Tags:        []string{"Playback"},
	}, func(ctx context.Context, in *PlaybackStatsInput) (*PlaybackStatsResponse, error) {
		user, err := requireUser(ctx)
		if err != nil {
			return nil, err
		}
		f, err := parseHistoryFilter(in.HistoryQuery)
		if err != nil {
			return nil, err
		}
		if f, err = userHistoryScope(ctx, st, user, f); err != nil {
			return nil, huma.Error500InternalServerError("failed to load playback stats", err)
		}
		return stats(ctx, f, false)
	})

	huma.Register(api, huma.Operation{
		OperationID: "get-playback-history-options",
		Method:      http.MethodGet,
		Path:        "/api/v1/playback/history/options",
		Summary:     "Clients seen in the current user's history, for filter dropdowns",
		Tags:        []string{"Playback"},
	}, func(ctx context.Context, _ *struct{}) (*HistoryOptionsResponse, error) {
		user, err := requireUser(ctx)
		if err != nil {
			return nil, err
		}
		f, err := userHistoryScope(ctx, st, user, store.HistoryFilter{})
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load options", err)
		}
		opts, err := st.PlaybackHistoryOptions(ctx, f, false)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load options", err)
		}
		out := &HistoryOptionsResponse{}
		out.Body.Clients = append([]string{}, opts.Clients...)
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-list-playback-history",
		Method:      http.MethodGet,
		Path:        "/api/v1/admin/playback/history",
		Summary:     "List playback history across all users (admin only)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, in *AdminPlaybackHistoryInput) (*PlaybackHistoryResponse, error) {
		if _, err := requireAdmin(ctx); err != nil {
			return nil, err
		}
		f, err := parseHistoryFilter(in.HistoryQuery)
		if err != nil {
			return nil, err
		}
		f.UserID = in.UserID
		return listHistory(ctx, f, in.PlaybackHistoryInput)
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-get-playback-stats",
		Method:      http.MethodGet,
		Path:        "/api/v1/admin/playback/stats",
		Summary:     "Server-wide watch statistics with per-user breakdown (admin only)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, in *AdminPlaybackStatsInput) (*PlaybackStatsResponse, error) {
		if _, err := requireAdmin(ctx); err != nil {
			return nil, err
		}
		f, err := parseHistoryFilter(in.HistoryQuery)
		if err != nil {
			return nil, err
		}
		f.UserID = in.UserID
		return stats(ctx, f, in.UserID == "")
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-get-playback-history-options",
		Method:      http.MethodGet,
		Path:        "/api/v1/admin/playback/history/options",
		Summary:     "Users and clients seen in the history, for filter dropdowns (admin only)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, _ *struct{}) (*HistoryOptionsResponse, error) {
		if _, err := requireAdmin(ctx); err != nil {
			return nil, err
		}
		opts, err := st.PlaybackHistoryOptions(ctx, store.HistoryFilter{}, true)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load options", err)
		}
		out := &HistoryOptionsResponse{}
		out.Body.Clients = append([]string{}, opts.Clients...)
		for _, u := range opts.Users {
			out.Body.Users = append(out.Body.Users, toUserStatDTO(u))
		}
		return out, nil
	})
}
