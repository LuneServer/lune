package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strconv"

	"github.com/danielgtaylor/huma/v2"

	"github.com/LuneServer/lune/internal/importer"
	"github.com/LuneServer/lune/internal/security"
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
	// Members importing from an approved server sign in to it with their own credentials; limit
	// failed sign-ins so Lune cannot be used to guess passwords on that server.
	limiter := security.NewAuthRateLimiter()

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
		req := input.Body
		importCtx, serverURL, limitKey, err := authorizeServerImport(ctx, st, limiter, user, req.Source, req.ServerURL)
		if err != nil {
			return nil, err
		}
		req.ServerURL = serverURL
		res, err := importerSvc.TestConnection(importCtx, req)
		if err != nil {
			recordImportFailure(limiter, limitKey, err)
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
		req := input.Body
		importCtx, serverURL, limitKey, err := authorizeServerImport(ctx, st, limiter, user, req.Source, req.ServerURL)
		if err != nil {
			return nil, err
		}
		req.ServerURL = serverURL
		res, err := importerSvc.ImportWatchState(importCtx, user, req)
		if err != nil {
			recordImportFailure(limiter, limitKey, err)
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

// canImportFromAnyServer reports whether user may make Lune connect to any Plex, Jellyfin or
// Emby URL: top-level administrators only. The request comes from the server, so for anyone else
// it could reach devices on the server's network that they cannot reach themselves.
func canImportFromAnyServer(user store.User) bool {
	return user.Role == "admin" && !user.IsManaged() && !user.IsKids
}

// canImportFromApprovedServer reports whether user may import from a server an administrator
// approved (GET/PUT /api/v1/admin/import/servers): top-level, non-Kids members.
func canImportFromApprovedServer(user store.User) bool {
	return !user.IsManaged() && !user.IsKids
}

// authorizeServerImport decides whether user may import from source at serverURL. JSON needs no
// server. Administrators may use any URL. Members may use only an approved server, matched
// exactly (scheme, host, port and path), and the request then goes to the approved URL as stored,
// never the member's spelling of it. It returns the context and URL to import with, and the rate
// limit key for failed sign-ins ("" when not limited).
func authorizeServerImport(ctx context.Context, st *store.Store, limiter *security.AuthRateLimiter, user store.User, source, serverURL string) (context.Context, string, string, error) {
	if source == importer.SourceJSON {
		return ctx, serverURL, "", nil
	}
	if canImportFromAnyServer(user) {
		return importerContext(ctx, user), serverURL, "", nil
	}
	if !canImportFromApprovedServer(user) {
		return nil, "", "", huma.Error403Forbidden("this profile can only import a JSON export")
	}
	approved, ok := approvedImportServer(ctx, st, source, serverURL)
	if !ok {
		return nil, "", "", huma.Error403Forbidden("that server isn't on your administrator's list of approved import servers; choose an approved server, import a JSON export, or ask an administrator to import for you")
	}
	key := "import:" + user.ID
	if allowed, wait := limiter.Check(key, ""); !allowed {
		secs := int(wait.Seconds())
		if secs < 1 {
			secs = 1
		}
		return nil, "", "", huma.ErrorWithHeaders(
			huma.Error429TooManyRequests("too many failed sign-ins to the media server; try again later"),
			http.Header{"Retry-After": []string{strconv.Itoa(secs)}},
		)
	}
	// The administrator chose this address, so it may be on the server's own host.
	return importer.WithLoopbackAllowed(ctx), approved.URL, key, nil
}

// recordImportFailure counts a rejected sign-in to the media server against a member.
func recordImportFailure(limiter *security.AuthRateLimiter, key string, err error) {
	if key != "" && errors.Is(err, importer.ErrUpstreamAuth) {
		limiter.RecordFailure(key, "")
	}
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
