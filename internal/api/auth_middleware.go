package api

import (
	"context"
	"errors"
	"net/http"
	"net/netip"
	"net/url"
	"path"
	"strings"
	"time"

	"github.com/LuneServer/lune/internal/airlock"
	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/security"
	"github.com/LuneServer/lune/internal/store"
)

const sessionCookieName = "lune_session"

type contextKey string

const (
	ctxKeyClientIP      contextKey = "client_ip"
	ctxKeyUserAgent     contextKey = "user_agent"
	ctxKeyIsHTTPS       contextKey = "is_https"
	ctxKeyAirlockDevice contextKey = "airlock_device"
	ctxKeyUser          contextKey = "auth_user"
	ctxKeySession       contextKey = "auth_session"
	ctxKeyAPIKey        contextKey = "auth_api_key"
)

// requestMetaMiddleware resolves authentic client IP, TLS/proxy scheme, and User-Agent into request context.
// When a cryptographically valid X-Lune-Airlock-Stamp from lune-airlock is present, it is stripped and its
// verified client IP, protocol, and device ID are attached (never granting user authentication).
func requestMetaMiddleware(resolver *security.ClientIPResolver, airlockSecret []byte) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			stampHdr := r.Header.Get(airlock.HeaderAirlockStamp)
			r.Header.Del(airlock.HeaderAirlockStamp)

			ctx := r.Context()
			ip := ""
			isHTTPS := false
			if len(airlockSecret) >= 16 && stampHdr != "" {
				if st, ok := airlock.VerifyForwardStamp(airlockSecret, r.Method, r.URL.Path, stampHdr, time.Now().UTC()); ok {
					ip = st.ClientIP
					isHTTPS = st.Proto == "https"
					ctx = context.WithValue(ctx, ctxKeyAirlockDevice, st.DeviceID)
					if addr, err := netip.ParseAddr(strings.TrimSpace(ip)); err == nil {
						ctx = security.WithVerifiedClient(ctx, addr, isHTTPS)
					}
				}
			}
			if ip == "" {
				if addr := resolver.Resolve(r); addr.IsValid() {
					ip = addr.String()
				}
				isHTTPS = resolver.IsHTTPS(r)
			}
			ctx = context.WithValue(ctx, ctxKeyClientIP, ip)
			ctx = context.WithValue(ctx, ctxKeyUserAgent, r.UserAgent())
			ctx = context.WithValue(ctx, ctxKeyIsHTTPS, isHTTPS)
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

// optionalAuthMiddleware resolves either an admin-issued scoped API key (X-Api-Key or
// Authorization: Bearer lune_k_...), a Bearer session token, or an HttpOnly session cookie.
//
// When the admin console is restricted to the local network, an administrator connecting from
// anywhere else is treated as a member for that request. Every admin-only operation is then
// refused wherever it lives (not only under /api/v1/admin/), while they can still watch.
func optionalAuthMiddleware(authSvc *auth.Service, runtimeNet *runtimeNetwork, resolver *security.ClientIPResolver, guard *security.EdgeGuard) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			// presented is an opaque 256-bit scoped token (lune_k_...), not a password.
			if presented, explicit := extractScopedToken(r); explicit {
				if presented != "" {
					user, key, err := authSvc.AuthenticateAPIKey(r.Context(), presented, clientIPFromContext(r.Context()))
					if err == nil {
						if user.Role == "admin" && !adminAllowedFrom(runtimeNet, resolver, guard, r) {
							user.Role = "member"
						}
						sess := store.Session{
							ID:         "apikey:" + key.ID,
							UserID:     user.ID,
							ClientName: key.Name,
							ClientKind: "api_key",
							IPAddress:  clientIPFromContext(r.Context()),
						}
						ctx := context.WithValue(r.Context(), ctxKeyUser, user)
						ctx = context.WithValue(ctx, ctxKeySession, sess)
						ctx = context.WithValue(ctx, ctxKeyAPIKey, key)
						r = r.WithContext(ctx)
					}
				}
				next.ServeHTTP(w, r)
				return
			}

			rawToken, fromCookie := extractToken(r)
			if rawToken != "" {
				user, sess, renewed, err := authSvc.AuthenticateSession(r.Context(), rawToken, clientIPFromContext(r.Context()))
				if err == nil {
					if user.Role == "admin" && !adminAllowedFrom(runtimeNet, resolver, guard, r) {
						user.Role = "member"
					}
					if renewed && fromCookie && !isSessionCookieMutatingRoute(r.Method, r.URL.Path) {
						http.SetCookie(w, &http.Cookie{
							Name:     sessionCookieName,
							Value:    rawToken,
							Path:     "/",
							HttpOnly: true,
							Secure:   useSecureCookie(r.Context(), runtimeNet),
							SameSite: http.SameSiteLaxMode,
							Expires:  sess.ExpiresAt,
						})
					}
					ctx := context.WithValue(r.Context(), ctxKeyUser, user)
					ctx = context.WithValue(ctx, ctxKeySession, sess)
					r = r.WithContext(ctx)
				} else if errors.Is(err, auth.ErrSessionExpired) {
					r = r.WithContext(security.WithExpiredSession(r.Context()))
					if fromCookie && !isPublicSessionIssuingRoute(r.Method, r.URL.Path) {
						http.SetCookie(w, &http.Cookie{
							Name:     sessionCookieName,
							Value:    "",
							Path:     "/",
							HttpOnly: true,
							Secure:   useSecureCookie(r.Context(), runtimeNet),
							SameSite: http.SameSiteLaxMode,
							MaxAge:   -1,
						})
					}
				}
			}
			next.ServeHTTP(w, r)
		})
	}
}

// defaultDenyAuthMiddleware enforces fail-closed authentication and administrator
// authorization across every /api/* route by default.
//
// Any /api/* request NOT in the explicit public allowlist (isPublicAPIRoute) MUST carry
// a validated session or API key (401 otherwise), and any /api/v1/admin/* request MUST
// belong to an administrator (403 otherwise). Handlers keep their own checks as
// defense-in-depth, while this middleware guarantees that a new endpoint can never be
// accidentally exposed without authentication.
func defaultDenyAuthMiddleware() func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			reqPath := r.URL.Path
			cleanPath := path.Clean("/" + reqPath)
			if !strings.HasPrefix(cleanPath, "/api/") && cleanPath != "/api" {
				next.ServeHTTP(w, r)
				return
			}

			if isPublicAPIRoute(r.Method, reqPath) {
				next.ServeHTTP(w, r)
				return
			}

			user, _, ok := currentPrincipal(r.Context())
			if !ok {
				writeJSONError(w, http.StatusUnauthorized, "authentication required")
				return
			}

			if isAdminAPIRoute(r.Method, cleanPath) && user.Role != "admin" {
				writeJSONError(w, http.StatusForbidden, "administrator privileges required")
				return
			}

			next.ServeHTTP(w, r)
		})
	}
}

// isPublicAPIRoute is the single auditable allowlist of /api/* endpoints permitted
// without an authenticated user session. Non-canonical paths (.. or //) never match.
func isPublicAPIRoute(method, reqPath string) bool {
	if strings.Contains(reqPath, "..") || strings.Contains(reqPath, "//") {
		return false
	}
	segs := splitPathSegments(reqPath)
	switch method {
	case http.MethodGet, http.MethodHead:
		return matchSegments(segs, "api", "v1", "system", "info") ||
			matchSegments(segs, "api", "v1", "invites", "*")
	case http.MethodPost:
		return matchSegments(segs, "api", "v1", "setup") ||
			matchSegments(segs, "api", "v1", "auth", "login") ||
			matchSegments(segs, "api", "v1", "auth", "refresh") ||
			matchSegments(segs, "api", "v1", "auth", "device") ||
			matchSegments(segs, "api", "v1", "auth", "device", "token") ||
			matchSegments(segs, "api", "v1", "auth", "pair", "redeem") ||
			matchSegments(segs, "api", "v1", "invites", "*", "accept")
	default:
		return false
	}
}

func isAdminAPIRoute(method, cleanPath string) bool {
	if cleanPath == "/api/v1/admin" || strings.HasPrefix(cleanPath, "/api/v1/admin/") {
		return true
	}
	segs := splitPathSegments(cleanPath)
	switch method {
	case http.MethodGet, http.MethodHead:
		return matchSegments(segs, "api", "v1", "metadata", "search") ||
			matchSegments(segs, "api", "v1", "items", "*", "images") ||
			matchSegments(segs, "api", "v1", "series", "images")
	case http.MethodPost:
		return matchSegments(segs, "api", "v1", "libraries") ||
			matchSegments(segs, "api", "v1", "libraries", "*", "scan") ||
			matchSegments(segs, "api", "v1", "items", "*", "refresh") ||
			matchSegments(segs, "api", "v1", "items", "*", "subtitles", "upload") ||
			matchSegments(segs, "api", "v1", "series", "refresh") ||
			matchSegments(segs, "api", "v1", "collections") ||
			matchSegments(segs, "api", "v1", "collections", "*", "items")
	case http.MethodPatch:
		return matchSegments(segs, "api", "v1", "libraries", "*") ||
			matchSegments(segs, "api", "v1", "items", "*", "metadata") ||
			matchSegments(segs, "api", "v1", "series", "metadata") ||
			matchSegments(segs, "api", "v1", "collections", "*")
	case http.MethodPut:
		return matchSegments(segs, "api", "v1", "items", "*", "images", "*") ||
			matchSegments(segs, "api", "v1", "items", "*", "images", "*", "upload") ||
			matchSegments(segs, "api", "v1", "series", "images", "*") ||
			matchSegments(segs, "api", "v1", "series", "images", "*", "upload") ||
			matchSegments(segs, "api", "v1", "collections", "*", "items", "order")
	case http.MethodDelete:
		return matchSegments(segs, "api", "v1", "libraries", "*") ||
			matchSegments(segs, "api", "v1", "items", "*", "images", "*") ||
			matchSegments(segs, "api", "v1", "items", "*", "subtitles", "*") ||
			matchSegments(segs, "api", "v1", "series", "images", "*") ||
			matchSegments(segs, "api", "v1", "collections", "*") ||
			matchSegments(segs, "api", "v1", "collections", "*", "items", "*")
	default:
		return false
	}
}

// apiKeyScopeMiddleware enforces least-privilege route scopes whenever a request authenticated
// using an admin-issued scoped API key. User session requests pass through untouched.
func apiKeyScopeMiddleware() func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			key, ok := currentAPIKey(r.Context())
			if !ok {
				next.ServeHTTP(w, r)
				return
			}
			if !apiKeyAllowsRequest(key, r.Method, r.URL.Path) {
				writeJSONError(w, http.StatusForbidden, "API key lacks required scope for this endpoint")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

func apiKeyAllowsRequest(key store.APIKey, method, reqPath string) bool {
	// Reject non-canonical paths so middleware allowlists can never diverge from router dispatch.
	if strings.Contains(reqPath, "..") || strings.Contains(reqPath, "//") {
		return false
	}

	// Always allow public health & discovery endpoints for any valid API key.
	if method == http.MethodGet && (reqPath == "/healthz" || reqPath == "/api/v1/system/info") {
		return true
	}

	segs := splitPathSegments(reqPath)

	// library:scan -> POST /api/v1/libraries/{id}/scan, GET /api/v1/libraries, GET /api/v1/libraries/{id}/scan
	if key.HasScope(auth.ScopeLibraryScan) {
		if method == http.MethodPost && matchSegments(segs, "api", "v1", "libraries", "*", "scan") {
			return true
		}
		if method == http.MethodGet && (matchSegments(segs, "api", "v1", "libraries") || matchSegments(segs, "api", "v1", "libraries", "*", "scan")) {
			return true
		}
	}

	// library:read -> read-only catalog & libraries endpoints
	if key.HasScope(auth.ScopeLibraryRead) && method == http.MethodGet {
		if matchSegments(segs, "api", "v1", "libraries") ||
			matchSegments(segs, "api", "v1", "libraries", "*", "scan") ||
			matchSegments(segs, "api", "v1", "libraries", "*", "facets") ||
			matchSegments(segs, "api", "v1", "libraries", "*", "recent") ||
			matchSegments(segs, "api", "v1", "items") ||
			matchSegments(segs, "api", "v1", "items", "*") ||
			matchSegments(segs, "api", "v1", "series") ||
			matchSegments(segs, "api", "v1", "series", "*") ||
			matchSegments(segs, "api", "v1", "collections") ||
			matchSegments(segs, "api", "v1", "collections", "*") {
			return true
		}
	}

	// status:read -> dashboard telemetry (health, active streams, libraries, requests summary)
	if key.HasScope(auth.ScopeStatusRead) && method == http.MethodGet {
		if matchSegments(segs, "api", "v1", "admin", "streams") ||
			matchSegments(segs, "api", "v1", "libraries") ||
			matchSegments(segs, "api", "v1", "libraries", "*", "scan") ||
			matchSegments(segs, "api", "v1", "requests") {
			return true
		}
	}

	// requests:read -> list & discover requests
	if key.HasScope(auth.ScopeRequestsRead) && method == http.MethodGet {
		if matchSegments(segs, "api", "v1", "requests") ||
			matchSegments(segs, "api", "v1", "requests", "discover") {
			return true
		}
	}

	// requests:write -> read + create/approve/decline/delete requests
	if key.HasScope(auth.ScopeRequestsWrite) {
		if method == http.MethodGet && (matchSegments(segs, "api", "v1", "requests") || matchSegments(segs, "api", "v1", "requests", "discover")) {
			return true
		}
		if method == http.MethodPost && (matchSegments(segs, "api", "v1", "requests") ||
			matchSegments(segs, "api", "v1", "admin", "requests", "*", "approve") ||
			matchSegments(segs, "api", "v1", "admin", "requests", "*", "decline")) {
			return true
		}
		if method == http.MethodDelete && matchSegments(segs, "api", "v1", "requests", "*") {
			return true
		}
	}

	// admin:read -> explicit allowlist of safe read-only admin telemetry endpoints.
	// Explicitly excludes database backup downloads, API key/notification configs,
	// host filesystem browsing (media-folders), and user session listings.
	if key.HasScope(auth.ScopeAdminRead) && method == http.MethodGet {
		if matchSegments(segs, "api", "v1", "admin", "streams") ||
			matchSegments(segs, "api", "v1", "admin", "audit") ||
			matchSegments(segs, "api", "v1", "admin", "alerts", "dismissed") ||
			matchSegments(segs, "api", "v1", "admin", "users") ||
			matchSegments(segs, "api", "v1", "admin", "users", "*") ||
			matchSegments(segs, "api", "v1", "admin", "invites") ||
			matchSegments(segs, "api", "v1", "admin", "maintenance") ||
			matchSegments(segs, "api", "v1", "admin", "maintenance", "backups") ||
			matchSegments(segs, "api", "v1", "admin", "ratings") ||
			matchSegments(segs, "api", "v1", "admin", "network", "config") ||
			matchSegments(segs, "api", "v1", "admin", "security", "bans") ||
			matchSegments(segs, "api", "v1", "admin", "together") ||
			matchSegments(segs, "api", "v1", "admin", "collections", "config") ||
			matchSegments(segs, "api", "v1", "admin", "streaming", "config") ||
			matchSegments(segs, "api", "v1", "admin", "requests", "config") ||
			matchSegments(segs, "api", "v1", "libraries") ||
			matchSegments(segs, "api", "v1", "libraries", "*", "scan") ||
			matchSegments(segs, "api", "v1", "requests") {
			return true
		}
	}

	return false
}

func splitPathSegments(p string) []string {
	trimmed := strings.Trim(p, "/")
	if trimmed == "" {
		return nil
	}
	return strings.Split(trimmed, "/")
}

func matchSegments(segs []string, pattern ...string) bool {
	if len(segs) != len(pattern) {
		return false
	}
	for i, pat := range pattern {
		if pat == "*" {
			if segs[i] == "" || segs[i] == "." || segs[i] == ".." {
				return false
			}
			continue
		}
		if segs[i] != pat {
			return false
		}
	}
	return true
}

// totpEnrollmentGateMiddleware blocks API/stream access with 403 for authenticated users
// whose account has totp_required=true until they finish enrolling TOTP 2FA.
func totpEnrollmentGateMiddleware() func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if _, isAPIKey := currentAPIKey(r.Context()); isAPIKey {
				next.ServeHTTP(w, r)
				return
			}
			if user, _, ok := currentPrincipal(r.Context()); ok && user.TOTPRequired && !user.TOTPEnabled {
				p := r.URL.Path
				allowed := p == "/healthz" ||
					p == "/api/v1/system/info" ||
					strings.HasPrefix(p, "/api/v1/auth/") ||
					strings.HasPrefix(p, "/api/v1/users/me/totp/") ||
					(p == "/api/v1/users/me" && r.Method == http.MethodGet) ||
					(!strings.HasPrefix(p, "/api/") && !strings.HasPrefix(p, "/stream/"))
				if !allowed {
					writeJSONError(w, http.StatusForbidden, "two-factor authentication setup is required before accessing this server")
					return
				}
			}
			next.ServeHTTP(w, r)
		})
	}
}

// adminAllowedFrom reports whether administrator privileges may be used for r.
//
// Requests arriving through lune-airlock are governed solely by AirlockBlockAdmin (never treated
// as direct LAN traffic regardless of stamped client IP, protecting against hairpin NAT and a
// compromised Airlock stamping a LAN IP). Requests without Airlock are governed by AdminLANOnly.
func adminAllowedFrom(runtimeNet *runtimeNetwork, resolver *security.ClientIPResolver, guard *security.EdgeGuard, r *http.Request) bool {
	if runtimeNet == nil {
		return true
	}
	if airlockDeviceFromContext(r.Context()) != "" {
		return !runtimeNet.AirlockBlockAdmin()
	}
	if !runtimeNet.AdminLANOnly() {
		return true
	}
	addr := resolver.Resolve(r)
	return security.IsPrivateOrLocalIP(addr) || (guard != nil && guard.IsAllowlisted(addr))
}

// adminLANOnlyMiddleware restricts /api/v1/admin/* endpoints when AdminLANOnly is enabled
// (non-Airlock traffic) or when AirlockBlockAdmin is enabled (Airlock traffic). Admin-only
// routes elsewhere are covered by optionalAuthMiddleware dropping the admin role.
func adminLANOnlyMiddleware(runtimeNet *runtimeNetwork, resolver *security.ClientIPResolver, guard *security.EdgeGuard) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if strings.HasPrefix(r.URL.Path, "/api/v1/admin/") && !adminAllowedFrom(runtimeNet, resolver, guard, r) {
				if airlockDeviceFromContext(r.Context()) != "" {
					writeJSONError(w, http.StatusForbidden, "admin routes are disabled through Airlock")
				} else {
					writeJSONError(w, http.StatusForbidden, "admin console is restricted to local network or allowlisted IPs")
				}
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// csrfMiddleware enforces Fetch Metadata and Origin checks on state-changing requests
// authenticated via the lune_session cookie (without an Authorization: Bearer header).
func csrfMiddleware(runtimeNet *runtimeNetwork) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.Method {
			case http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
			default:
				next.ServeHTTP(w, r)
				return
			}

			// Bearer-token or X-Api-Key authenticated API requests are not vulnerable to cookie CSRF.
			if h := r.Header.Get("Authorization"); strings.HasPrefix(h, "Bearer ") && strings.TrimSpace(strings.TrimPrefix(h, "Bearer ")) != "" {
				next.ServeHTTP(w, r)
				return
			}
			if strings.TrimSpace(r.Header.Get("X-Api-Key")) != "" {
				next.ServeHTTP(w, r)
				return
			}

			// Only enforce when authenticating via the session cookie.
			if c, err := r.Cookie(sessionCookieName); err != nil || c.Value == "" {
				next.ServeHTTP(w, r)
				return
			}

			if sfs := strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site"))); sfs == "cross-site" || sfs == "same-site" {
				writeJSONError(w, http.StatusForbidden, "cross-origin state-changing request rejected")
				return
			}

			if origin := strings.TrimSpace(r.Header.Get("Origin")); origin != "" {
				u, err := url.Parse(origin)
				if err != nil || u.Host == "" {
					writeJSONError(w, http.StatusForbidden, "invalid origin header")
					return
				}
				allowed := strings.EqualFold(u.Host, r.Host)
				if !allowed && runtimeNet != nil {
					if pub := strings.TrimSpace(runtimeNet.PublicURL()); pub != "" {
						if pubURL, err := url.Parse(pub); err == nil && pubURL.Host != "" && strings.EqualFold(u.Host, pubURL.Host) {
							allowed = true
						}
					}
				}
				if !allowed {
					writeJSONError(w, http.StatusForbidden, "cross-origin state-changing request rejected")
					return
				}
			}

			next.ServeHTTP(w, r)
		})
	}
}

func extractScopedToken(r *http.Request) (string, bool) {
	if raw := strings.TrimSpace(r.Header.Get("X-Api-Key")); raw != "" {
		return raw, true
	}
	if h := r.Header.Get("Authorization"); strings.HasPrefix(h, "Bearer ") {
		if tok := strings.TrimSpace(strings.TrimPrefix(h, "Bearer ")); strings.HasPrefix(tok, auth.APIKeyPrefix) {
			return tok, true
		}
	}
	return "", false
}

func isPublicSessionIssuingRoute(method, reqPath string) bool {
	if method != http.MethodPost {
		return false
	}
	segs := splitPathSegments(reqPath)
	return matchSegments(segs, "api", "v1", "auth", "login") ||
		matchSegments(segs, "api", "v1", "auth", "pair", "redeem") ||
		matchSegments(segs, "api", "v1", "setup") ||
		matchSegments(segs, "api", "v1", "invites", "*", "accept")
}

func isSessionCookieMutatingRoute(method, reqPath string) bool {
	if isPublicSessionIssuingRoute(method, reqPath) {
		return true
	}
	if method != http.MethodPost {
		return false
	}
	segs := splitPathSegments(reqPath)
	return matchSegments(segs, "api", "v1", "auth", "logout") ||
		matchSegments(segs, "api", "v1", "profiles", "switch")
}

func extractToken(r *http.Request) (string, bool) {
	if h := r.Header.Get("Authorization"); strings.HasPrefix(h, "Bearer ") {
		if tok := strings.TrimSpace(strings.TrimPrefix(h, "Bearer ")); tok != "" {
			return tok, false
		}
	}
	if c, err := r.Cookie(sessionCookieName); err == nil && c.Value != "" {
		return c.Value, true
	}
	return "", false
}

func clientIPFromContext(ctx context.Context) string {
	v, _ := ctx.Value(ctxKeyClientIP).(string)
	return v
}

func userAgentFromContext(ctx context.Context) string {
	v, _ := ctx.Value(ctxKeyUserAgent).(string)
	return v
}

func airlockDeviceFromContext(ctx context.Context) string {
	v, _ := ctx.Value(ctxKeyAirlockDevice).(string)
	return v
}

func useSecureCookie(ctx context.Context, runtimeNet *runtimeNetwork) bool {
	if runtimeNet != nil {
		if runtimeNet.EffectiveMode() == config.EdgeModeACME {
			return true
		}
		if strings.HasPrefix(strings.ToLower(runtimeNet.PublicURL()), "https://") {
			return true
		}
	}
	v, _ := ctx.Value(ctxKeyIsHTTPS).(bool)
	return v
}

func currentPrincipal(ctx context.Context) (store.User, store.Session, bool) {
	u, okU := ctx.Value(ctxKeyUser).(store.User)
	s, okS := ctx.Value(ctxKeySession).(store.Session)
	return u, s, okU && okS
}

func currentAPIKey(ctx context.Context) (store.APIKey, bool) {
	k, ok := ctx.Value(ctxKeyAPIKey).(store.APIKey)
	return k, ok
}
