package api

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humachi"
	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/events"
	"github.com/LuneServer/lune/internal/importer"
	"github.com/LuneServer/lune/internal/library"
	"github.com/LuneServer/lune/internal/maintenance"
	"github.com/LuneServer/lune/internal/notifications"
	"github.com/LuneServer/lune/internal/ratings"
	"github.com/LuneServer/lune/internal/requests"
	"github.com/LuneServer/lune/internal/security"
	"github.com/LuneServer/lune/internal/store"
	"github.com/LuneServer/lune/internal/stream"
	"github.com/LuneServer/lune/internal/together"
	"github.com/LuneServer/lune/internal/version"
	"github.com/LuneServer/lune/internal/web"
)

// Dependencies wires runtime services into the HTTP API layer.
type Dependencies struct {
	Config        config.Config
	Store         *store.Store
	Auth          *auth.Service
	Library       *library.Service
	Stream        *stream.Service
	Requests      *requests.Service
	Maintenance   *maintenance.Service
	Importer      *importer.Service
	Ratings       *ratings.Service
	Notifications *notifications.Service
	Events        *events.Hub
	Together      *together.Manager
	IPResolver    *security.ClientIPResolver
	EdgeGuard     *security.EdgeGuard
	CrowdSec      *security.CrowdSecBouncer
	AirlockCtrl   AirlockController
	AirlockSecret []byte
	Logger        *slog.Logger
	StartedAt     time.Time
}

type HealthOutput struct {
	Body struct {
		Status        string `json:"status" example:"ok"`
		Version       string `json:"version,omitempty" example:"0.1.0-dev"`
		EdgeMode      string `json:"edge_mode,omitempty" example:"dev"`
		DatabaseOK    bool   `json:"database_ok"`
		UptimeSeconds *int64 `json:"uptime_seconds,omitempty"`
	}
}

type SystemInfoOutput struct {
	Body struct {
		Brand                  string   `json:"brand" example:"Lune"`
		Tagline                string   `json:"tagline" example:"Your universe. Your media."`
		Version                string   `json:"version" example:"0.1.0-dev"`
		EdgeMode               string   `json:"edge_mode" example:"local"`
		PublicURL              string   `json:"public_url,omitempty"`
		SetupRequired          bool     `json:"setup_required"`
		RequestsEnabled        bool     `json:"requests_enabled"`
		CollectionsEnabled     bool     `json:"collections_enabled"`
		AvailableRatingSources []string `json:"available_rating_sources"`
		AuthMethods            []string `json:"auth_methods"`
		WatchTogetherEnabled   bool     `json:"watch_together_enabled"`
		// SetupTokenRequired is true while setup_required when this client must also send the
		// one-time setup code printed in the server log.
		SetupTokenRequired bool `json:"setup_token_required"`
		// DeviceApprovalLookup is true when POST /api/v1/auth/device/lookup and /deny exist, so
		// clients can show which device asked before approving a pairing code.
		DeviceApprovalLookup bool `json:"device_approval_lookup"`
	}
}

// initSetupToken arms the one-time first-run setup code while the server has no users. Remote
// first-run setup must present it, so whoever reaches a fresh server first cannot claim it.
func initSetupToken(deps Dependencies) {
	if deps.Store == nil || deps.Auth == nil {
		return
	}
	if hasUsers, err := deps.Store.HasUsers(context.Background()); err != nil || hasUsers {
		return
	}
	logger := deps.Logger
	if logger == nil {
		logger = slog.Default()
	}
	if deps.Config.SetupToken != "" {
		deps.Auth.SetSetupToken(deps.Config.SetupToken)
		logger.Warn("first-run setup: setup code taken from LUNE_SETUP_TOKEN; needed to create the first administrator from outside the local network")
		return
	}
	token, err := auth.GenerateSetupToken()
	if err != nil {
		logger.Error("first-run setup: could not generate a setup code", "error", err)
		return
	}
	deps.Auth.SetSetupToken(token)
	logger.Warn("first-run setup: enter this setup code to create the first administrator from outside the local network",
		"setup_code", token)
}

// NewHandler constructs the chi router with Huma OpenAPI 3.1 endpoints.
func NewHandler(deps Dependencies) http.Handler {
	if deps.Auth == nil {
		deps.Auth = auth.NewService(deps.Store, nil)
	}
	if deps.Config.DataDir != "" {
		deps.Auth.SetDataDir(deps.Config.DataDir)
	}
	// Pair tickets are keyed by the same HMAC Airlock records on devices (airlock.HashPairCode).
	deps.Auth.SetPairCodeKey(deps.AirlockSecret)
	if deps.Library == nil {
		deps.Library = library.NewService(deps.Store, nil, nil)
	}
	if deps.Config.DataDir != "" {
		deps.Library.SetSubtitlesDir(filepath.Join(deps.Config.DataDir, "subtitles"))
	}
	if deps.Stream == nil {
		deps.Stream, _ = stream.NewService(context.Background(), deps.Store, deps.Config.DataDir, nil)
	}
	if deps.Requests == nil && deps.Store != nil {
		deps.Requests = requests.NewService(deps.Store, deps.Config, nil, nil)
	}
	if deps.Maintenance == nil && deps.Store != nil {
		deps.Maintenance = maintenance.NewService(context.Background(), deps.Store, maintenance.Options{
			DataDir:             deps.Config.DataDir,
			IsScanRunning:       deps.Library.HasRunningScan,
			ActiveTranscodeDirs: deps.Stream.ActiveTranscodeDirs,
			Logger:              deps.Logger,
		})
	}
	if deps.Importer == nil && deps.Store != nil {
		deps.Importer = importer.NewService(deps.Store, deps.Logger)
	}
	if deps.Ratings == nil && deps.Store != nil {
		deps.Ratings = ratings.NewService(deps.Store, ratings.Options{
			DataDir:       deps.Config.DataDir,
			EnvMDBListKey: deps.Config.MDBListAPIKey,
			Logger:        deps.Logger,
		})
	}
	if deps.Notifications == nil && deps.Store != nil {
		deps.Notifications = notifications.NewService(context.Background(), deps.Store, notifications.Options{
			Logger: deps.Logger,
		})
	}
	if deps.Events == nil {
		deps.Events = events.NewHub(context.Background())
	}
	if deps.Together == nil {
		deps.Together = NewTogetherManager(context.Background(), deps.Store, deps.Events)
	}
	ipResolver := deps.IPResolver
	if ipResolver == nil {
		ipResolver = security.NewClientIPResolver(deps.Config.TrustedProxies)
	}
	edgeGuard := deps.EdgeGuard
	if edgeGuard == nil {
		edgeGuard = security.NewEdgeGuard()
	}
	edgeGuard.UpdateLists(deps.Config.IPAllowlist, deps.Config.IPBlocklist)
	crowdsec := deps.CrowdSec
	if crowdsec == nil {
		crowdsec = security.NewCrowdSecBouncer(context.Background(), version.Version, deps.Logger)
	}
	edgeGuard.SetExternalBlocker(crowdsec)
	runtimeNet := newRuntimeNetwork(deps.Config, ipResolver, edgeGuard, crowdsec)
	crowdsec.Configure(security.CrowdSecConfig{
		Enabled: deps.Config.CrowdSecEnabled && !runtimeNet.AirlockEnabled(),
		URL:     deps.Config.CrowdSecURL,
		APIKey:  deps.Config.CrowdSecAPIKey,
	})
	deps.Library.SetScanCompletedHook(func(libraryID string, status library.ScanStatus) {
		if status.Added > 0 || status.Updated > 0 || status.Removed > 0 {
			deps.Events.Publish(events.Event{
				Type:      events.TypeLibraryUpdated,
				LibraryID: libraryID,
				Added:     status.Added,
				Updated:   status.Updated,
				Removed:   status.Removed,
			})
		}
		if status.Errors > 0 || status.LastError != "" {
			lib, err := deps.Library.GetLibrary(context.Background(), libraryID)
			if err != nil {
				lib = store.Library{ID: libraryID, Name: libraryID}
			}
			samples := make([]notifications.ScanErrorSample, 0, len(status.ErrorSamples))
			for _, s := range status.ErrorSamples {
				samples = append(samples, notifications.ScanErrorSample{Path: s.Path, Message: s.Message})
			}
			ev := notifications.BuildScanErrorEvent(lib, status.Errors, status.LastError, samples, runtimeNet.PublicURL())
			if deps.Notifications != nil {
				deps.Notifications.Notify(ev)
			}
			pushAdminNotifications(context.Background(), deps.Store, deps.Events, "", store.UserNotification{
				Kind:       notifications.EventScanError,
				Title:      ev.Title,
				Body:       ev.Message,
				Severity:   ev.Severity,
				ActionPath: "/console/libraries",
			})
		}
	})
	deps.Library.SetMediaAddedHook(func(lib store.Library, items []store.MediaItem, totalAdded int) {
		if deps.Notifications != nil && totalAdded > 0 {
			deps.Notifications.Notify(notifications.BuildMediaAddedEvent(lib, items, totalAdded, runtimeNet.PublicURL()))
		}
	})
	deps.Library.SetRequestsAvailableHook(func(reqs []store.MediaRequestWithUser) {
		// Someone who asked twice for a title that failed to send has two requests for it.
		type asked struct {
			userID, mediaType string
			tmdbID            int
		}
		told := make(map[asked]bool, len(reqs))
		for _, req := range reqs {
			key := asked{req.UserID, req.MediaType, req.TMDBID}
			if told[key] {
				continue
			}
			told[key] = true
			if deps.Notifications != nil {
				deps.Notifications.Notify(notifications.BuildRequestAvailableEvent(req, runtimeNet.PublicURL()))
			}
			title, body := notifications.RequesterMessage(notifications.EventRequestAvailable, req)
			pushUserNotification(context.Background(), deps.Store, deps.Events, store.UserNotification{
				UserID:     req.UserID,
				Kind:       notifications.EventRequestAvailable,
				Title:      title,
				Body:       body,
				Severity:   "success",
				ActionPath: requestActionPath(context.Background(), deps.Store, req),
			})
		}
	})
	if deps.Requests != nil {
		deps.Requests.SetEventHook(func(eventType string, req store.MediaRequestWithUser, actor store.User, autoApproved bool) {
			reviewer := actor.DisplayName
			if reviewer == "" {
				reviewer = actor.Username
			}
			switch eventType {
			case notifications.EventRequestSubmitted:
				ev := notifications.BuildRequestSubmittedEvent(req, runtimeNet.PublicURL())
				if deps.Notifications != nil {
					deps.Notifications.Notify(ev)
				}
				pushAdminNotifications(context.Background(), deps.Store, deps.Events, req.UserID, store.UserNotification{
					Kind:       notifications.EventRequestSubmitted,
					Title:      ev.Title,
					Body:       ev.Message,
					Severity:   "info",
					ActionPath: "/console/requests",
				})
			case notifications.EventRequestApproved:
				ev := notifications.BuildRequestApprovedEvent(req, reviewer, autoApproved, runtimeNet.PublicURL())
				if deps.Notifications != nil {
					deps.Notifications.Notify(ev)
				}
				failed := req.Status == store.RequestStatusFailed
				// An admin who asked for a title that failed is told below, with the details.
				if req.UserID != actor.ID && !(failed && isAdminUser(context.Background(), deps.Store, req.UserID)) {
					title, body := notifications.RequesterMessage(eventType, req)
					pushUserNotification(context.Background(), deps.Store, deps.Events, store.UserNotification{
						UserID:     req.UserID,
						Kind:       notifications.EventRequestApproved,
						Title:      title,
						Body:       body,
						Severity:   ev.Severity,
						ActionPath: "/requests",
					})
				}
				if failed {
					title, body := notifications.RequestFailedMessage(req)
					pushAdminNotifications(context.Background(), deps.Store, deps.Events, "", store.UserNotification{
						Kind:       notifications.EventRequestApproved,
						Title:      title,
						Body:       body,
						Severity:   "warning",
						ActionPath: "/console/requests",
					})
				}
			case notifications.EventRequestDeclined:
				ev := notifications.BuildRequestDeclinedEvent(req, reviewer, runtimeNet.PublicURL())
				if deps.Notifications != nil {
					deps.Notifications.Notify(ev)
				}
				if req.UserID != actor.ID {
					title, body := notifications.RequesterMessage(eventType, req)
					pushUserNotification(context.Background(), deps.Store, deps.Events, store.UserNotification{
						UserID:     req.UserID,
						Kind:       notifications.EventRequestDeclined,
						Title:      title,
						Body:       body,
						Severity:   "warning",
						ActionPath: "/requests",
					})
				}
			}
		})
	}
	if deps.Store != nil {
		if persisted, err := deps.Store.ListActiveIPBans(context.Background()); err == nil && len(persisted) > 0 {
			loaded := make([]security.IPBan, 0, len(persisted))
			for _, b := range persisted {
				loaded = append(loaded, security.IPBan{
					IP:        b.IP,
					Reason:    b.Reason,
					BannedAt:  b.BannedAt,
					ExpiresAt: b.ExpiresAt,
					Permanent: b.Permanent,
				})
			}
			edgeGuard.LoadBans(loaded)
		}
	}
	edgeGuard.SetOnBan(func(ip, reason string, dur time.Duration, permanent bool) {
		if deps.Logger != nil {
			deps.Logger.Warn("security.ip_banned", "ip", ip, "reason", reason, "duration", dur.String(), "permanent", permanent)
		}
		if deps.Store != nil {
			now := time.Now().UTC()
			var exp *time.Time
			if !permanent && dur > 0 {
				t := now.Add(dur)
				exp = &t
			}
			_ = deps.Store.UpsertIPBan(context.Background(), store.StoredIPBan{
				IP:        ip,
				Reason:    reason,
				BannedAt:  now,
				ExpiresAt: exp,
				Permanent: permanent,
			})
			detail := reason
			if permanent {
				detail += " (permanent)"
			} else if dur > 0 {
				detail += fmt.Sprintf(" (for %s)", dur.Round(time.Second))
			}
			_ = deps.Store.InsertAuditEvent(context.Background(), store.AuditEvent{
				EventType: "security.ip_banned",
				ClientIP:  ip,
				Detail:    detail,
			})
		}
		banEv := notifications.BuildSecurityIPBannedEvent(ip, reason, dur, permanent, runtimeNet.PublicURL())
		if deps.Notifications != nil {
			deps.Notifications.Notify(banEv)
		}
		pushAdminNotifications(context.Background(), deps.Store, deps.Events, "", store.UserNotification{
			Kind:       notifications.EventSecurityIPBanned,
			Title:      banEv.Title,
			Body:       banEv.Message,
			Severity:   "warning",
			ActionPath: "/console/network",
		})
	})
	edgeGuard.SetOnUnban(func(ip string) {
		if deps.Store != nil {
			_ = deps.Store.DeleteIPBan(context.Background(), ip)
		}
	})
	deps.Auth.SetOnLockout(func(ip, reason string) {
		edgeGuard.RecordAbuse(ip, reason, 5)
	})
	initSetupToken(deps)

	r := chi.NewRouter()
	r.Use(middleware.RequestID)
	r.Use(middleware.Recoverer)
	r.Use(security.BodyLimitMiddleware)
	// Resolve verified client IP & HTTPS state (including lune-airlock signed stamps over Unix socket)
	// before security headers, IP ban enforcement, and EdgeGuard rate limiting.
	r.Use(requestMetaMiddleware(ipResolver, deps.AirlockSecret))
	r.Use(security.HeadersMiddleware(ipResolver))
	// Banned IPs are turned away before their session is looked up. The rate limiter runs after
	// it, so only requests with a valid session get the authenticated allowance.
	r.Use(security.EdgeBanMiddleware(edgeGuard, ipResolver))
	r.Use(optionalAuthMiddleware(deps.Auth, runtimeNet, ipResolver, edgeGuard))
	r.Use(security.EdgeGuardMiddleware(edgeGuard, ipResolver, deps.Logger, func(req *http.Request) bool {
		_, _, ok := currentPrincipal(req.Context())
		return ok
	}))
	r.Use(security.CompressMiddleware)
	r.Use(adminLANOnlyMiddleware(runtimeNet, ipResolver, edgeGuard))
	r.Use(defaultDenyAuthMiddleware())
	r.Use(apiKeyScopeMiddleware())
	r.Use(csrfMiddleware(runtimeNet))
	r.Use(totpEnrollmentGateMiddleware())

	humaCfg := huma.DefaultConfig("Lune Server API", version.Version)
	humaCfg.Info.Description = "Self-hosted media platform API for Lune web and native clients."
	if os.Getenv("LUNE_ENABLE_API_DOCS") != "true" {
		humaCfg.OpenAPIPath = ""
		humaCfg.DocsPath = ""
		humaCfg.SchemasPath = ""
	}
	api := humachi.New(r, humaCfg)

	huma.Register(api, huma.Operation{
		OperationID: "get-health",
		Method:      http.MethodGet,
		Path:        "/healthz",
		Summary:     "Server health check",
		Tags:        []string{"System"},
	}, func(ctx context.Context, _ *struct{}) (*HealthOutput, error) {
		dbErr := deps.Store.Ping(ctx)
		out := &HealthOutput{}
		out.Body.Status = "ok"
		if dbErr != nil {
			out.Body.Status = "degraded"
		}
		out.Body.DatabaseOK = dbErr == nil

		// Expose operational details (version, edge mode, uptime) only to authenticated
		// admins or loopback/LAN callers so public internet probes cannot fingerprint the node.
		showDetails := false
		if actor, _, ok := currentPrincipal(ctx); ok && actor.Role == "admin" {
			showDetails = true
		} else if addr, err := netip.ParseAddr(clientIPFromContext(ctx)); err == nil && security.IsPrivateOrLocalIP(addr) {
			showDetails = true
		}
		if showDetails {
			out.Body.Version = version.Version
			out.Body.EdgeMode = string(runtimeNet.EffectiveMode())
			uptime := int64(time.Since(deps.StartedAt).Seconds())
			out.Body.UptimeSeconds = &uptime
		}
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "get-system-info",
		Method:      http.MethodGet,
		Path:        "/api/v1/system/info",
		Summary:     "Public server discovery metadata",
		Tags:        []string{"System"},
	}, func(ctx context.Context, _ *struct{}) (*SystemInfoOutput, error) {
		hasUsers, err := deps.Store.HasUsers(ctx)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to inspect server state", err)
		}
		out := &SystemInfoOutput{}
		out.Body.Brand = "Lune"
		out.Body.Tagline = "Your universe. Your media."
		out.Body.Version = version.Version
		out.Body.EdgeMode = string(runtimeNet.EffectiveMode())
		out.Body.PublicURL = runtimeNet.PublicURL()
		out.Body.SetupRequired = !hasUsers
		out.Body.SetupTokenRequired = !hasUsers && setupTokenRequired(ctx, runtimeNet)
		out.Body.DeviceApprovalLookup = true
		out.Body.RequestsEnabled = deps.Requests != nil && deps.Requests.IsEnabled(ctx)
		out.Body.CollectionsEnabled = deps.Store != nil && deps.Store.IsCollectionsEnabled(ctx)
		if deps.Ratings != nil {
			out.Body.AvailableRatingSources = deps.Ratings.AvailableSources(ctx)
		} else {
			out.Body.AvailableRatingSources = []string{"tmdb"}
		}
		out.Body.AuthMethods = []string{"password", "device_code"}
		out.Body.WatchTogetherEnabled = deps.Together.Config().Enabled
		return out, nil
	})

	registerAuthRoutes(api, runtimeNet, deps.Auth)
	registerEventRoutes(r, deps.Events, deps.Auth)
	registerUserRoutes(r, api, deps.Store, deps.Auth, deps.Events)
	registerUserAdminRoutes(api, deps.Auth, deps.AirlockCtrl, deps.Logger)
	registerInviteRoutes(api, runtimeNet, deps.Auth, deps.AirlockCtrl, deps.AirlockSecret, deps.Logger)
	registerNetworkAdminRoutes(api, deps.Config, deps.Store, runtimeNet, deps.AirlockCtrl)
	registerAirlockRoutes(r, api, runtimeNet, deps.Store, deps.Auth, deps.Notifications, deps.Events, deps.AirlockCtrl, deps.AirlockSecret)
	registerMaintenanceAdminRoutes(r, api, deps.Maintenance, deps.Store)
	registerRatingsAdminRoutes(api, deps.Ratings, deps.Store)
	registerNotificationAdminRoutes(api, deps.Notifications, runtimeNet)
	registerUserNotificationRoutes(api, deps.Store, deps.Events)
	registerAPIKeyAdminRoutes(api, deps.Auth)
	registerLibraryRoutes(r, api, deps.Store, deps.Library, deps.Auth, deps.Stream, deps.Ratings, deps.Events, deps.Config.DataDir)
	registerMediaFolderRoutes(api, deps.Library, deps.Config.MediaDir)
	registerSeriesRoutes(api, deps.Store, deps.Library, deps.Auth, deps.Ratings, deps.Events)
	registerCollectionRoutes(r, api, deps.Store, deps.Library, deps.Auth)
	registerRequestRoutes(api, deps.Requests, deps.Ratings)
	registerImporterRoutes(api, deps.Importer, deps.Store)
	registerImportServerRoutes(api, deps.Store)
	if deps.Stream != nil {
		registerPlaybackRoutes(r, api, deps.Store, deps.Stream, deps.Events, deps.AirlockSecret)
		registerPlaybackHistoryRoutes(api, deps.Store, deps.Auth)
	}
	registerSubtitleAndTrackRoutes(r, api, deps.Library, deps.Stream, deps.Events)
	registerTogetherRoutes(r, api, deps.Store, deps.Together, edgeGuard)
	if deps.Config.WebDir != "" {
		r.NotFound(web.NewSPAHandler(deps.Config.WebDir).ServeHTTP)
	}

	return r
}
