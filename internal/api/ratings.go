package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/danielgtaylor/huma/v2"

	"github.com/LuneServer/lune/internal/ratings"
	"github.com/LuneServer/lune/internal/store"
)

// ExternalRatingsDTO holds cached third-party ratings attached to movies, series, and playback cards.
type ExternalRatingsDTO struct {
	IMDb              *float64 `json:"imdb,omitempty"`
	IMDbVotes         *int     `json:"imdb_votes,omitempty"`
	RTCritic          *int     `json:"rt_critic,omitempty"`
	RTCriticCertified bool     `json:"rt_critic_certified,omitempty"`
	RTAudience        *int     `json:"rt_audience,omitempty"`
	Metacritic        *int     `json:"metacritic,omitempty"`
}

func toExternalRatingsDTO(r store.ExternalRating) *ExternalRatingsDTO {
	if r.IMDbRating == nil && r.RTCritic == nil && r.RTAudience == nil && r.Metacritic == nil {
		return nil
	}
	return &ExternalRatingsDTO{
		IMDb:              r.IMDbRating,
		IMDbVotes:         r.IMDbVotes,
		RTCritic:          r.RTCritic,
		RTCriticCertified: r.RTCriticCertified,
		RTAudience:        r.RTAudience,
		Metacritic:        r.Metacritic,
	}
}

func loadExternalRatingsForKeys(ctx context.Context, st *store.Store, keys []string) map[string]*ExternalRatingsDTO {
	if st == nil || len(keys) == 0 {
		return nil
	}
	raw, err := st.GetExternalRatingsMap(ctx, keys)
	if err != nil || len(raw) == 0 {
		return nil
	}
	out := make(map[string]*ExternalRatingsDTO, len(raw))
	for k, v := range raw {
		if dto := toExternalRatingsDTO(v); dto != nil {
			out[k] = dto
		}
	}
	return out
}

// itemExternalRatingKey is the item's own rating key. An episode's catalog IDs identify its
// series, so only its own IMDb ID counts: without one it has no rating.
func itemExternalRatingKey(item store.MediaItem) string {
	if item.Kind == "episode" {
		return store.ExternalRatingKey(item.EpisodeIMDBID, "", item.Kind)
	}
	return store.ExternalRatingKey(item.IMDBID, item.TMDBID, item.Kind)
}

func seriesExternalRatingKey(ss store.SeriesSummary) string {
	return store.ExternalRatingKey(ss.IMDBID, ss.TMDBID, "show")
}

// attachItemRatings fills each DTO's external ratings; dtos[i] must describe items[i].
func attachItemRatings(ctx context.Context, st *store.Store, items []store.MediaItem, dtos []MediaItemSummaryDTO) {
	keys := make([]string, len(items))
	for i, it := range items {
		keys[i] = itemExternalRatingKey(it)
	}
	found := loadExternalRatingsForKeys(ctx, st, keys)
	for i, key := range keys {
		dtos[i].ExternalRatings = found[key]
	}
}

// attachSeriesRatings is attachItemRatings for series cards.
func attachSeriesRatings(ctx context.Context, st *store.Store, list []store.SeriesSummary, dtos []SeriesSummaryDTO) {
	keys := make([]string, len(list))
	for i, ss := range list {
		keys[i] = seriesExternalRatingKey(ss)
	}
	found := loadExternalRatingsForKeys(ctx, st, keys)
	for i, key := range keys {
		dtos[i].ExternalRatings = found[key]
	}
}

// userRatingSource is the source the user's rating filter and sort use.
func userRatingSource(ctx context.Context, ratingsSvc *ratings.Service, user store.User) string {
	available := []string{"tmdb"}
	if ratingsSvc != nil {
		available = ratingsSvc.AvailableSources(ctx)
	}
	return store.PrimaryRatingSource(store.ParseUserPreferences(user.PreferencesJSON).RatingSources, available)
}

func lookupExternalRating(ctx context.Context, st *store.Store, imdbID, tmdbID, kind string) *ExternalRatingsDTO {
	key := store.ExternalRatingKey(imdbID, tmdbID, kind)
	if key == "" {
		return nil
	}
	m := loadExternalRatingsForKeys(ctx, st, []string{key})
	if m == nil {
		return nil
	}
	return m[key]
}

type RatingsStatusResponse struct {
	Body ratings.RatingsStatus
}

type UpdateRatingsConfigInput struct {
	Body ratings.UpdateRatingsConfig
}

type TestMDBListInput struct {
	Body struct {
		APIKey string `json:"api_key,omitempty"`
	}
}

type TestMDBListResponse struct {
	Body ratings.MDBListTestResult
}

type SyncRatingsInput struct {
	Force bool `query:"force" default:"false" doc:"Force re-download of IMDb dataset and re-fetch of MDBList ratings"`
}

func registerRatingsAdminRoutes(api huma.API, ratingsSvc *ratings.Service, db *store.Store) {
	if ratingsSvc == nil {
		return
	}

	huma.Register(api, huma.Operation{
		OperationID: "admin-get-ratings",
		Method:      http.MethodGet,
		Path:        "/api/v1/admin/ratings",
		Summary:     "Get external ratings configuration, coverage stats, and last sync report",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, _ *struct{}) (*RatingsStatusResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("admin privileges required")
		}
		return &RatingsStatusResponse{Body: ratingsSvc.Status(ctx)}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-update-ratings-config",
		Method:      http.MethodPut,
		Path:        "/api/v1/admin/ratings/config",
		Summary:     "Update external ratings settings (IMDb dataset toggle and optional MDBList API key)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, in *UpdateRatingsConfigInput) (*RatingsStatusResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("admin privileges required")
		}
		before := ratingsSvc.Config(ctx)
		st, err := ratingsSvc.UpdateConfig(ctx, in.Body)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to save ratings settings", err)
		}
		if db != nil {
			_ = db.InsertAuditEvent(ctx, store.AuditEvent{
				EventType: "admin.ratings_config_updated",
				ActorID:   user.ID,
				ClientIP:  clientIPFromContext(ctx),
				Detail:    fmt.Sprintf("imdb_enabled=%t has_mdblist_key=%t", st.Config.IMDbEnabled, st.Config.HasMDBListAPIKey),
			})
		}
		// Fetch scores a settings change just made available, without waiting for housekeeping.
		newKey := strings.TrimSpace(in.Body.MDBListAPIKey) != "" && !in.Body.ClearMDBListAPIKey && !st.Config.MDBListFromEnv
		if newKey || st.Config.IMDbEnabled && !before.IMDbEnabled {
			go func(ctx context.Context) {
				_, _ = ratingsSvc.SyncWhenFree(ctx)
			}(context.WithoutCancel(ctx))
		}
		return &RatingsStatusResponse{Body: st}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-test-mdblist",
		Method:      http.MethodPost,
		Path:        "/api/v1/admin/ratings/test-mdblist",
		Summary:     "Verify an MDBList API key (provided in body or currently saved)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, in *TestMDBListInput) (*TestMDBListResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("admin privileges required")
		}
		res, err := ratingsSvc.TestMDBListKey(ctx, in.Body.APIKey)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to test MDBList API key", err)
		}
		return &TestMDBListResponse{Body: res}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-sync-ratings",
		Method:      http.MethodPost,
		Path:        "/api/v1/admin/ratings/sync",
		Summary:     "Sync external ratings immediately from enabled providers",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, in *SyncRatingsInput) (*RatingsStatusResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("admin privileges required")
		}
		rep, err := ratingsSvc.Sync(ctx, in.Force)
		if err != nil {
			if errors.Is(err, ratings.ErrAlreadyRunning) {
				return nil, huma.Error409Conflict("ratings sync already in progress")
			}
			return nil, huma.Error500InternalServerError("ratings sync failed", err)
		}
		if db != nil {
			_ = db.InsertAuditEvent(ctx, store.AuditEvent{
				EventType: "admin.ratings_synced",
				ActorID:   user.ID,
				ClientIP:  clientIPFromContext(ctx),
				Detail:    fmt.Sprintf("force=%t imdb_matched=%d mdblist_fetched=%d", in.Force, rep.IMDbMatched, rep.MDBListFetched),
			})
		}
		return &RatingsStatusResponse{Body: ratingsSvc.Status(ctx)}, nil
	})
}
