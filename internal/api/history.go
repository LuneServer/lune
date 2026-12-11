package api

import (
	"context"
	"net/http"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"github.com/LuneServer/lune/internal/store"
)

type PlaybackHistoryEntryDTO struct {
	ID          string    `json:"id"`
	UserID      string    `json:"user_id"`
	Username    string    `json:"username,omitempty"`
	ItemID      string    `json:"item_id"`
	Kind        string    `json:"kind"`
	Title       string    `json:"title"`
	SeriesTitle string    `json:"series_title,omitempty"`
	Mode        string    `json:"mode,omitempty" doc:"direct, remux or transcode"`
	ClientName  string    `json:"client_name,omitempty"`
	StartedAt   time.Time `json:"started_at"`
	EndedAt     time.Time `json:"ended_at"`
	WatchedMS   int64     `json:"watched_ms"`
	PositionMS  int64     `json:"position_ms"`
	DurationMS  int64     `json:"duration_ms"`
	Completed   bool      `json:"completed"`
}

type PlaybackHistoryInput struct {
	Limit  int `query:"limit" default:"50" minimum:"1" maximum:"200"`
	Offset int `query:"offset" default:"0" minimum:"0"`
	Days   int `query:"days" default:"0" minimum:"0" maximum:"3650" doc:"Only sessions started in the last N days; 0 = all time"`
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
	Days int `query:"days" default:"30" minimum:"0" maximum:"3650" doc:"Window in days; 0 = all time"`
}

type AdminPlaybackStatsInput struct {
	PlaybackStatsInput
	UserID string `query:"user_id" doc:"Restrict to one user"`
}

type PlaybackStatsDTO struct {
	Days        int   `json:"days"`
	Plays       int   `json:"plays"`
	WatchedMS   int64 `json:"watched_ms"`
	UniqueItems int   `json:"unique_items"`
	ByMode      []struct {
		Mode      string `json:"mode"`
		Plays     int    `json:"plays"`
		WatchedMS int64  `json:"watched_ms"`
	} `json:"by_mode"`
	TopTitles []struct {
		Title     string `json:"title"`
		Kind      string `json:"kind"`
		ItemID    string `json:"item_id"`
		Plays     int    `json:"plays"`
		WatchedMS int64  `json:"watched_ms"`
	} `json:"top_titles"`
	Daily []struct {
		Day       string `json:"day" doc:"UTC date, YYYY-MM-DD"`
		Plays     int    `json:"plays"`
		WatchedMS int64  `json:"watched_ms"`
	} `json:"daily"`
	ByUser []struct {
		UserID      string `json:"user_id"`
		Username    string `json:"username"`
		DisplayName string `json:"display_name,omitempty"`
		Plays       int    `json:"plays"`
		WatchedMS   int64  `json:"watched_ms"`
	} `json:"by_user,omitempty" doc:"Admin endpoint only"`
}

type PlaybackStatsResponse struct {
	Body PlaybackStatsDTO
}

func historySince(days int) time.Time {
	if days <= 0 {
		return time.Time{}
	}
	return time.Now().UTC().AddDate(0, 0, -days)
}

func toPlaybackStatsDTO(days int, st store.HistoryStats) PlaybackStatsDTO {
	out := PlaybackStatsDTO{Days: days, Plays: st.Plays, WatchedMS: st.WatchedMS, UniqueItems: st.UniqueItems}
	for _, m := range st.ByMode {
		out.ByMode = append(out.ByMode, struct {
			Mode      string `json:"mode"`
			Plays     int    `json:"plays"`
			WatchedMS int64  `json:"watched_ms"`
		}{m.Mode, m.Plays, m.WatchedMS})
	}
	for _, t := range st.TopTitles {
		out.TopTitles = append(out.TopTitles, struct {
			Title     string `json:"title"`
			Kind      string `json:"kind"`
			ItemID    string `json:"item_id"`
			Plays     int    `json:"plays"`
			WatchedMS int64  `json:"watched_ms"`
		}{t.Title, t.Kind, t.ItemID, t.Plays, t.WatchedMS})
	}
	for _, d := range st.Daily {
		out.Daily = append(out.Daily, struct {
			Day       string `json:"day" doc:"UTC date, YYYY-MM-DD"`
			Plays     int    `json:"plays"`
			WatchedMS int64  `json:"watched_ms"`
		}{d.Day, d.Plays, d.WatchedMS})
	}
	for _, u := range st.ByUser {
		out.ByUser = append(out.ByUser, struct {
			UserID      string `json:"user_id"`
			Username    string `json:"username"`
			DisplayName string `json:"display_name,omitempty"`
			Plays       int    `json:"plays"`
			WatchedMS   int64  `json:"watched_ms"`
		}{u.UserID, u.Username, u.DisplayName, u.Plays, u.WatchedMS})
	}
	return out
}

func historyResponse(entries []store.PlaybackHistoryEntry, total int) *PlaybackHistoryResponse {
	out := &PlaybackHistoryResponse{}
	out.Body.Total = total
	out.Body.Entries = make([]PlaybackHistoryEntryDTO, 0, len(entries))
	for _, e := range entries {
		out.Body.Entries = append(out.Body.Entries, PlaybackHistoryEntryDTO{
			ID: e.ID, UserID: e.UserID, Username: e.Username, ItemID: e.ItemID, Kind: e.Kind,
			Title: e.Title, SeriesTitle: e.SeriesTitle, Mode: e.Mode, ClientName: e.ClientName,
			StartedAt: e.StartedAt, EndedAt: e.EndedAt, WatchedMS: e.WatchedMS, PositionMS: e.PositionMS,
			DurationMS: e.DurationMS, Completed: e.Completed,
		})
	}
	return out
}

// userHistoryFilter scopes history to the caller's own sessions in libraries they can still access.
func userHistoryFilter(ctx context.Context, st *store.Store, user store.User, days int) (store.HistoryFilter, error) {
	ids, unrestricted, err := st.AccessibleLibraryIDs(ctx, user)
	if err != nil {
		return store.HistoryFilter{}, err
	}
	return store.HistoryFilter{
		UserID:            user.ID,
		Since:             historySince(days),
		RestrictLibraries: !unrestricted,
		LibraryIDs:        ids,
	}, nil
}

func registerPlaybackHistoryRoutes(api huma.API, st *store.Store) {
	huma.Register(api, huma.Operation{
		OperationID: "list-playback-history",
		Method:      http.MethodGet,
		Path:        "/api/v1/playback/history",
		Summary:     "List the current user's playback history, newest first",
		Tags:        []string{"Playback"},
	}, func(ctx context.Context, in *PlaybackHistoryInput) (*PlaybackHistoryResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		f, err := userHistoryFilter(ctx, st, user, in.Days)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load playback history", err)
		}
		entries, total, err := st.ListPlaybackHistory(ctx, f, in.Limit, in.Offset)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load playback history", err)
		}
		return historyResponse(entries, total), nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "get-playback-stats",
		Method:      http.MethodGet,
		Path:        "/api/v1/playback/stats",
		Summary:     "Personal watch statistics: time watched, top titles, mode breakdown and daily activity",
		Tags:        []string{"Playback"},
	}, func(ctx context.Context, in *PlaybackStatsInput) (*PlaybackStatsResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		f, err := userHistoryFilter(ctx, st, user, in.Days)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load playback stats", err)
		}
		stats, err := st.PlaybackHistoryStats(ctx, f, false)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load playback stats", err)
		}
		return &PlaybackStatsResponse{Body: toPlaybackStatsDTO(in.Days, stats)}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-list-playback-history",
		Method:      http.MethodGet,
		Path:        "/api/v1/admin/playback/history",
		Summary:     "List playback history across all users (admin only)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, in *AdminPlaybackHistoryInput) (*PlaybackHistoryResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		entries, total, err := st.ListPlaybackHistory(ctx, store.HistoryFilter{UserID: in.UserID, Since: historySince(in.Days)}, in.Limit, in.Offset)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load playback history", err)
		}
		return historyResponse(entries, total), nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-get-playback-stats",
		Method:      http.MethodGet,
		Path:        "/api/v1/admin/playback/stats",
		Summary:     "Server-wide watch statistics with per-user breakdown (admin only)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, in *AdminPlaybackStatsInput) (*PlaybackStatsResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		stats, err := st.PlaybackHistoryStats(ctx, store.HistoryFilter{UserID: in.UserID, Since: historySince(in.Days)}, in.UserID == "")
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load playback stats", err)
		}
		return &PlaybackStatsResponse{Body: toPlaybackStatsDTO(in.Days, stats)}, nil
	})
}
