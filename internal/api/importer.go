package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"github.com/danielgtaylor/huma/v2"

	"github.com/LuneServer/lune/internal/importer"
	"github.com/LuneServer/lune/internal/store"
)

type TestImportConnectionInput struct {
	Body importer.TestConnectionRequest
}

type TestImportConnectionResponse struct {
	Body importer.TestConnectionResult
}

type ImportWatchStateInput struct {
	Body importer.ImportRequest
}

type AdminImportWatchStateInput struct {
	ID   string `path:"id"`
	Body importer.ImportRequest
}

type ImportWatchStateResponse struct {
	Body importer.ImportResult
}

type ExportWatchStateResponse struct {
	Body importer.WatchStateExport
}

func registerImporterRoutes(api huma.API, importerSvc *importer.Service, st *store.Store) {
	if importerSvc == nil {
		return
	}

	huma.Register(api, huma.Operation{
		OperationID: "test-import-connection",
		Method:      http.MethodPost,
		Path:        "/api/v1/users/me/import/test",
		Summary:     "Test connection to a Plex, Jellyfin, or Emby server for watch-state import",
		Tags:        []string{"Importer"},
	}, func(ctx context.Context, input *TestImportConnectionInput) (*TestImportConnectionResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if !canImportFromServer(user) {
			return nil, huma.Error403Forbidden("importing from a Plex, Jellyfin or Emby server needs an administrator; import a JSON export instead, or ask an administrator to import for you")
		}
		res, err := importerSvc.TestConnection(importerContext(ctx, user), input.Body)
		if err != nil {
			return nil, mapImporterError(err)
		}
		return &TestImportConnectionResponse{Body: res}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "import-own-watch-state",
		Method:      http.MethodPost,
		Path:        "/api/v1/users/me/import/watch-state",
		Summary:     "Import watch state for the current user from Plex, Jellyfin, Emby, or JSON",
		Tags:        []string{"Importer"},
	}, func(ctx context.Context, input *ImportWatchStateInput) (*ImportWatchStateResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if input.Body.Source != importer.SourceJSON && !canImportFromServer(user) {
			return nil, huma.Error403Forbidden("importing from a Plex, Jellyfin or Emby server needs an administrator; import a JSON export instead, or ask an administrator to import for you")
		}
		res, err := importerSvc.ImportWatchState(importerContext(ctx, user), user, input.Body)
		if err != nil {
			return nil, mapImporterError(err)
		}
		if !res.DryRun && st != nil {
			_ = st.InsertAuditEvent(ctx, store.AuditEvent{
				EventType: "importer.watch_state",
				ActorID:   user.ID,
				ClientIP:  clientIPFromContext(ctx),
				Detail: fmt.Sprintf("target=%s source=%s matched=%d applied=%d skipped=%d unmatched=%d",
					user.ID, res.Source, res.Matched, res.Applied, res.Skipped, res.Unmatched),
			})
		}
		return &ImportWatchStateResponse{Body: res}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-import-user-watch-state",
		Method:      http.MethodPost,
		Path:        "/api/v1/admin/users/{id}/import/watch-state",
		Summary:     "Import watch state for a target user (admin only)",
		Tags:        []string{"Admin", "Importer"},
	}, func(ctx context.Context, input *AdminImportWatchStateInput) (*ImportWatchStateResponse, error) {
		actor, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if actor.Role != "admin" {
			return nil, huma.Error403Forbidden("admin privileges required")
		}
		targetUser, err := st.GetUserByID(ctx, input.ID)
		if err != nil {
			if errors.Is(err, store.ErrNotFound) {
				return nil, huma.Error404NotFound("user not found")
			}
			return nil, huma.Error500InternalServerError("failed to look up target user", err)
		}
		res, err := importerSvc.ImportWatchState(importerContext(ctx, actor), targetUser, input.Body)
		if err != nil {
			return nil, mapImporterError(err)
		}
		if !res.DryRun && st != nil {
			_ = st.InsertAuditEvent(ctx, store.AuditEvent{
				EventType: "importer.watch_state",
				ActorID:   actor.ID,
				ClientIP:  clientIPFromContext(ctx),
				Detail: fmt.Sprintf("target=%s source=%s matched=%d applied=%d skipped=%d unmatched=%d",
					targetUser.ID, res.Source, res.Matched, res.Applied, res.Skipped, res.Unmatched),
			})
		}
		return &ImportWatchStateResponse{Body: res}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "export-own-watch-state",
		Method:      http.MethodGet,
		Path:        "/api/v1/users/me/watch-state/export",
		Summary:     "Export the current user's watch progress, favorites, and watchlist as portable JSON",
		Tags:        []string{"Importer"},
	}, func(ctx context.Context, _ *struct{}) (*ExportWatchStateResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		export, err := importerSvc.ExportWatchState(ctx, user)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to export watch state", err)
		}
		return &ExportWatchStateResponse{Body: export}, nil
	})
}

// canImportFromServer reports whether user may make the server contact a Plex/Jellyfin/Emby
// URL. Managed and Kids profiles may only import JSON.
// canImportFromServer reports whether user may make Lune connect to a Plex, Jellyfin or Emby
// URL. Only administrators may: the request comes from the server, so for anyone else it would
// reach devices on the server's network that they cannot reach themselves. Members can import
// a JSON export, or an administrator can import from a server on their behalf.
func canImportFromServer(user store.User) bool {
	return user.Role == "admin" && !user.IsManaged() && !user.IsKids
}

// importerContext lets admin requests reach loopback addresses (a media server on the same
// host); everyone else is limited to non-loopback addresses.
func importerContext(ctx context.Context, actor store.User) context.Context {
	if actor.Role == "admin" {
		return importer.WithLoopbackAllowed(ctx)
	}
	return ctx
}

func mapImporterError(err error) error {
	switch {
	case errors.Is(err, importer.ErrInvalidInput):
		return huma.Error422UnprocessableEntity(err.Error())
	case errors.Is(err, importer.ErrUpstreamAuth):
		return huma.Error422UnprocessableEntity(err.Error())
	case errors.Is(err, importer.ErrUpstream):
		return huma.Error502BadGateway(err.Error())
	default:
		return huma.Error500InternalServerError("watch-state import failed", err)
	}
}
