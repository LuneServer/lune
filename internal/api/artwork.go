package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"github.com/danielgtaylor/huma/v2"

	"github.com/LuneServer/lune/internal/library"
	"github.com/LuneServer/lune/internal/store"
)

type ArtworkStatusResponse struct {
	Body library.ArtworkStatus
}

type UpdateArtworkConfigInput struct {
	Body struct {
		FullResBackdrops *bool `json:"full_res_backdrops,omitempty" doc:"Download full-resolution (original) TMDB backdrops during library scans"`
	}
}

func registerArtworkAdminRoutes(api huma.API, libSvc *library.Service, st *store.Store) {
	if libSvc == nil {
		return
	}

	huma.Register(api, huma.Operation{
		OperationID: "admin-get-artwork",
		Method:      http.MethodGet,
		Path:        "/api/v1/admin/artwork",
		Summary:     "Get server-wide artwork settings, full-resolution backdrop storage estimate, and backfill status (admin only)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, _ *struct{}) (*ArtworkStatusResponse, error) {
		if _, err := requireAdmin(ctx); err != nil {
			return nil, err
		}
		status, err := libSvc.GetArtworkStatus(ctx)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to inspect artwork settings", err)
		}
		return &ArtworkStatusResponse{Body: status}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-update-artwork-config",
		Method:      http.MethodPut,
		Path:        "/api/v1/admin/artwork/config",
		Summary:     "Update server-wide artwork download settings (admin only)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, in *UpdateArtworkConfigInput) (*ArtworkStatusResponse, error) {
		actor, err := requireAdmin(ctx)
		if err != nil {
			return nil, err
		}
		cfg, err := libSvc.GetArtworkConfig(ctx)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load artwork settings", err)
		}
		if in.Body.FullResBackdrops != nil {
			cfg.FullResBackdrops = *in.Body.FullResBackdrops
		}
		status, err := libSvc.UpdateArtworkConfig(ctx, cfg)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to save artwork settings", err)
		}
		if st != nil {
			_ = st.InsertAuditEvent(ctx, store.AuditEvent{
				EventType: "admin.artwork_config_updated",
				ActorID:   actor.ID,
				ClientIP:  clientIPFromContext(ctx),
				Detail:    fmt.Sprintf("full_res_backdrops=%t", cfg.FullResBackdrops),
			})
		}
		return &ArtworkStatusResponse{Body: status}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-start-backdrop-backfill",
		Method:      http.MethodPost,
		Path:        "/api/v1/admin/artwork/backfill",
		Summary:     "Start a background backfill of full-resolution backdrops for existing titles (admin only)",
		Description: "Idempotent: if a backfill is already running, returns its live progress without starting a second job. Returns 422 when TMDB is not configured.",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, _ *struct{}) (*ArtworkStatusResponse, error) {
		actor, err := requireAdmin(ctx)
		if err != nil {
			return nil, err
		}
		wasRunning := libSvc.GetBackdropBackfillStatus().Running
		status, err := libSvc.StartBackdropBackfill(ctx)
		if err != nil {
			if errors.Is(err, library.ErrArtworkTMDBUnavailable) {
				return nil, huma.Error422UnprocessableEntity(err.Error())
			}
			return nil, huma.Error500InternalServerError("failed to start full-resolution backdrop backfill", err)
		}
		if !wasRunning && status.Backfill.Total > 0 && st != nil {
			_ = st.InsertAuditEvent(ctx, store.AuditEvent{
				EventType: "admin.backdrop_backfill_started",
				ActorID:   actor.ID,
				ClientIP:  clientIPFromContext(ctx),
				Detail:    fmt.Sprintf("titles=%d", status.Backfill.Total),
			})
		}
		return &ArtworkStatusResponse{Body: status}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-cancel-backdrop-backfill",
		Method:      http.MethodPost,
		Path:        "/api/v1/admin/artwork/backfill/cancel",
		Summary:     "Cancel an in-progress full-resolution backdrop backfill (admin only)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, _ *struct{}) (*ArtworkStatusResponse, error) {
		actor, err := requireAdmin(ctx)
		if err != nil {
			return nil, err
		}
		wasRunning := libSvc.GetBackdropBackfillStatus().Running
		libSvc.CancelBackdropBackfill()
		if wasRunning && st != nil {
			_ = st.InsertAuditEvent(ctx, store.AuditEvent{
				EventType: "admin.backdrop_backfill_canceled",
				ActorID:   actor.ID,
				ClientIP:  clientIPFromContext(ctx),
				Detail:    "full-resolution backdrop backfill canceled by admin",
			})
		}
		status, err := libSvc.GetArtworkStatus(ctx)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load artwork status", err)
		}
		return &ArtworkStatusResponse{Body: status}, nil
	})
}
