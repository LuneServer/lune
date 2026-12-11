package api

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"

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
}

// HistoryQuery holds the filters shared by every history and statistics endpoint.
type HistoryQuery struct {
	Days        int    `query:"days" default:"0" minimum:"0" maximum:"3650" doc:"Only sessions started in the last N days; 0 = all time. Ignored when from/to are set"`
	From        string `query:"from" doc:"Start date (YYYY-MM-DD, viewer's time zone), inclusive"`
	To          string `query:"to" doc:"End date (YYYY-MM-DD, viewer's time zone), inclusive"`
	Search      string `query:"q" maxLength:"100" doc:"Matches title, series, user, client and IP"`
	Mode        string `query:"mode" enum:"direct,remux,transcode," doc:"Playback type"`
	Kind        string `query:"kind" maxLength:"32"`
	Client      string `query:"client" maxLength:"100"`
	Status      string `query:"status" enum:"watched,engaged,abandoned,"`
	TZOffsetMin int    `query:"tz_offset" default:"0" minimum:"-840" maximum:"840" doc:"Viewer's UTC offset in minutes, for day/hour bucketing"`
}

type PlaybackHistoryInput struct {
	HistoryQuery
	Limit  int    `query:"limit" default:"50" minimum:"1" maximum:"200"`
	Offset int    `query:"offset" default:"0" minimum:"0"`
	Sort   string `query:"sort" default:"date" enum:"date,content,user,duration,progress"`
	Order  string `query:"order" default:"desc" enum:"asc,desc"`
}

type AdminPlaybackHistoryInput struct {
	PlaybackHistoryInput
	UserID string `query:"user_id" doc:"Restrict to one user"`
}

type PlaybackHistoryResponse struct {
	Body struct {
		Entries []PlaybackHistoryEntryDTO `json:"entries"`
		Total   int                       `json:"total"`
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
	Title     string `json:"title"`
	Kind      string `json:"kind"`
	ItemID    string `json:"item_id"`
	Plays     int    `json:"plays"`
	WatchedMS int64  `json:"watched_ms"`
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

type PlaybackStatsDTO struct {
	Plays          int              `json:"plays"`
	WatchedMS      int64            `json:"watched_ms"`
	UniqueItems    int              `json:"unique_items"`
	UniqueUsers    int              `json:"unique_users"`
	AvgSessionMS   int64            `json:"avg_session_ms"`
	CompletedPlays int              `json:"completed_plays"`
	HDRPlays       int              `json:"hdr_plays"`
	PeakConcurrent int              `json:"peak_concurrent"`
	LocalPlays     int              `json:"local_plays"`
	RemotePlays    int              `json:"remote_plays"`
	ByMode         []ModeStatDTO    `json:"by_mode"`
	TopTitles      []TitleStatDTO   `json:"top_titles"`
	Daily          []DayStatDTO     `json:"daily"`
	ByUser         []UserStatDTO    `json:"by_user,omitempty" doc:"Admin endpoint only"`
	ByClient       []ClientStatDTO  `json:"by_client"`
	Quality        []QualityStatDTO `json:"quality"`
	Heatmap        [][]int          `json:"heatmap" doc:"7 rows (Sunday first) of 24 hourly play counts, in the viewer's time zone"`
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

// parseHistoryFilter turns query parameters into a store filter. Dates are interpreted in the
// viewer's time zone (tz_offset) so "today" matches what they see on screen.
func parseHistoryFilter(q HistoryQuery) (store.HistoryFilter, error) {
	f := store.HistoryFilter{
		Search: q.Search, Mode: q.Mode, Kind: q.Kind, Client: q.Client, Status: q.Status, TZOffsetMin: q.TZOffsetMin,
	}
	loc := time.FixedZone("viewer", q.TZOffsetMin*60)
	parse := func(name, v string) (time.Time, error) {
		t, err := time.ParseInLocation("2006-01-02", v, loc)
		if err != nil {
			return time.Time{}, huma.Error422UnprocessableEntity(name + " must be a YYYY-MM-DD date")
		}
		return t.UTC(), nil
	}
	switch {
	case q.From != "" || q.To != "":
		if q.From != "" {
			t, err := parse("from", q.From)
			if err != nil {
				return f, err
			}
			f.Since = t
		}
		if q.To != "" {
			t, err := parse("to", q.To)
			if err != nil {
				return f, err
			}
			f.Until = t.AddDate(0, 0, 1)
		}
	case q.Days > 0:
		f.Since = time.Now().UTC().AddDate(0, 0, -q.Days)
	}
	return f, nil
}

func toPlaybackStatsDTO(st store.HistoryStats) PlaybackStatsDTO {
	out := PlaybackStatsDTO{
		Plays: st.Plays, WatchedMS: st.WatchedMS, UniqueItems: st.UniqueItems, UniqueUsers: st.UniqueUsers,
		AvgSessionMS: st.AvgSessionMS, CompletedPlays: st.CompletedPlays, HDRPlays: st.HDRPlays,
		PeakConcurrent: st.PeakConcurrent, LocalPlays: st.LocalPlays, RemotePlays: st.RemotePlays,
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

func historyResponse(entries []store.PlaybackHistoryEntry, total int) *PlaybackHistoryResponse {
	out := &PlaybackHistoryResponse{}
	out.Body.Total = total
	out.Body.Entries = make([]PlaybackHistoryEntryDTO, 0, len(entries))
	for _, e := range entries {
		out.Body.Entries = append(out.Body.Entries, PlaybackHistoryEntryDTO{
			ID: e.ID, UserID: e.UserID, Username: e.Username, DisplayName: e.DisplayName,
			AvatarURL: avatarURLFor(store.User{ID: e.UserID, AvatarPath: e.AvatarPath}), AvatarIcon: e.AvatarIcon, ItemID: e.ItemID, Kind: e.Kind,
			Title: e.Title, SeriesTitle: e.SeriesTitle, Year: e.Year, SeasonNumber: e.SeasonNumber, EpisodeNumber: e.EpisodeNumber,
			Mode: e.Mode, ClientName: e.ClientName, ClientIP: e.ClientIP, Network: historyNetwork(e.ClientIP), HWAccel: e.HWAccel,
			VideoCodec: e.VideoCodec, VideoHeight: e.VideoHeight, VideoHDR: e.VideoHDR, AudioCodec: e.AudioCodec,
			AudioChannels: e.AudioChannels, Bitrate: e.Bitrate,
			StartedAt: e.StartedAt, EndedAt: e.EndedAt, WatchedMS: e.WatchedMS, PositionMS: e.PositionMS,
			DurationMS: e.DurationMS, Completed: e.Completed, Status: e.Status,
		})
	}
	return out
}

// userHistoryScope limits a filter to the caller's own sessions in libraries they can still access.
func userHistoryScope(ctx context.Context, st *store.Store, user store.User, f store.HistoryFilter) (store.HistoryFilter, error) {
	ids, unrestricted, err := st.AccessibleLibraryIDs(ctx, user)
	if err != nil {
		return f, err
	}
	f.UserID = user.ID
	f.RestrictLibraries = !unrestricted
	f.LibraryIDs = ids
	return f, nil
}

func registerPlaybackHistoryRoutes(api huma.API, st *store.Store) {
	requireAdmin := func(ctx context.Context) (store.User, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return user, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return user, huma.Error403Forbidden("administrator privileges required")
		}
		return user, nil
	}
	requireUser := func(ctx context.Context) (store.User, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return user, huma.Error401Unauthorized("authentication required")
		}
		return user, nil
	}
	listHistory := func(ctx context.Context, f store.HistoryFilter, in PlaybackHistoryInput) (*PlaybackHistoryResponse, error) {
		entries, total, err := st.ListPlaybackHistory(ctx, f, store.HistorySort{Field: in.Sort, Desc: in.Order != "asc"}, in.Limit, in.Offset)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load playback history", err)
		}
		return historyResponse(entries, total), nil
	}

	huma.Register(api, huma.Operation{
		OperationID: "list-playback-history",
		Method:      http.MethodGet,
		Path:        "/api/v1/playback/history",
		Summary:     "List the current user's playback history (filterable, searchable, sortable)",
		Tags:        []string{"Playback"},
	}, func(ctx context.Context, in *PlaybackHistoryInput) (*PlaybackHistoryResponse, error) {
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
		return listHistory(ctx, f, *in)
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
		stats, err := st.PlaybackHistoryStats(ctx, f, false)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load playback stats", err)
		}
		return &PlaybackStatsResponse{Body: toPlaybackStatsDTO(stats)}, nil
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
		stats, err := st.PlaybackHistoryStats(ctx, f, in.UserID == "")
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load playback stats", err)
		}
		return &PlaybackStatsResponse{Body: toPlaybackStatsDTO(stats)}, nil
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
