package api

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base32"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/store"
)

// hardeningEnv is a handler over a fresh database for the security hardening tests.
type hardeningEnv struct {
	t  *testing.T
	h  http.Handler
	db *store.Store
}

func newHardeningEnv(t *testing.T, cfg config.Config) *hardeningEnv {
	t.Helper()
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if cfg.EdgeMode == "" {
		cfg.EdgeMode = config.EdgeModeLocal
	}
	cfg.DataDir = dataDir
	h := NewHandler(Dependencies{
		Config:    cfg,
		Store:     db,
		Auth:      auth.NewService(db, nil),
		StartedAt: time.Now(),
	})
	return &hardeningEnv{t: t, h: h, db: db}
}

// call sends a request from remote (host:port) with an optional cookie or bearer token.
func (e *hardeningEnv) call(method, path string, body any, remote string, cookie *http.Cookie, bearer string) *httptest.ResponseRecorder {
	e.t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			e.t.Fatalf("encode body: %v", err)
		}
	}
	req := httptest.NewRequest(method, path, &buf)
	req.RemoteAddr = remote
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if cookie != nil {
		req.AddCookie(cookie)
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, req)
	return rec
}

// setupAdmin creates the first administrator from loopback and returns its web cookie.
func (e *hardeningEnv) setupAdmin(username, password string) *http.Cookie {
	e.t.Helper()
	rec := e.call(http.MethodPost, "/api/v1/setup", map[string]any{"username": username, "password": password}, "127.0.0.1:5000", nil, "")
	if rec.Code != http.StatusCreated {
		e.t.Fatalf("setup status=%d body=%s", rec.Code, rec.Body.String())
	}
	c := findCookie(rec, sessionCookieName)
	if c == nil {
		e.t.Fatal("setup did not set a session cookie")
	}
	return c
}

type appTokens struct {
	AccessToken  string  `json:"access_token"`
	RefreshToken string  `json:"refresh_token"`
	User         UserDTO `json:"user"`
}

// appLogin signs in as an app client from remote and returns its tokens and status.
func (e *hardeningEnv) appLogin(username, password, totp, remote string) (appTokens, int) {
	e.t.Helper()
	body := map[string]any{"username": username, "password": password, "client_kind": "app"}
	if totp != "" {
		body["totp_code"] = totp
	}
	rec := e.call(http.MethodPost, "/api/v1/auth/login", body, remote, nil, "")
	var out appTokens
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return out, rec.Code
}

func (e *hardeningEnv) createMember(adminCookie *http.Cookie, username, password string) {
	e.t.Helper()
	rec := e.call(http.MethodPost, "/api/v1/admin/users", map[string]any{"username": username, "password": password, "role": "member"}, "127.0.0.1:5000", adminCookie, "")
	if rec.Code != http.StatusCreated && rec.Code != http.StatusOK {
		e.t.Fatalf("create member status=%d body=%s", rec.Code, rec.Body.String())
	}
}

func TestSetupCodeRequiredFromOutsideLocalNetwork(t *testing.T) {
	e := newHardeningEnv(t, config.Config{SetupToken: "ABCD-EFGH-JKLM"})

	info := func(remote string) map[string]any {
		rec := e.call(http.MethodGet, "/api/v1/system/info", nil, remote, nil, "")
		var out map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return out
	}
	if got := info("203.0.113.5:1000")["setup_token_required"]; got != true {
		t.Fatalf("setup_token_required from public IP = %v, want true", got)
	}
	if got := info("192.168.1.20:1000")["setup_token_required"]; got != false {
		t.Fatalf("setup_token_required from LAN = %v, want false", got)
	}

	body := func(token string) map[string]any {
		b := map[string]any{"username": "owner", "password": "owner-password-1"}
		if token != "" {
			b["setup_token"] = token
		}
		return b
	}
	rec := e.call(http.MethodPost, "/api/v1/setup", body(""), "203.0.113.5:1000", nil, "")
	if rec.Code != http.StatusUnauthorized || rec.Header().Get("X-Lune-Setup-Token-Required") != "true" {
		t.Fatalf("remote setup without code: status=%d headers=%v", rec.Code, rec.Header())
	}
	if rec := e.call(http.MethodPost, "/api/v1/setup", body("WRNG-CODE-XXXX"), "203.0.113.5:1000", nil, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("remote setup with wrong code: status=%d", rec.Code)
	}
	// Codes are matched ignoring case, spaces and dashes.
	if rec := e.call(http.MethodPost, "/api/v1/setup", body("abcd efgh jklm"), "203.0.113.5:1000", nil, ""); rec.Code != http.StatusCreated {
		t.Fatalf("remote setup with code: status=%d body=%s", rec.Code, rec.Body.String())
	}
	if rec := e.call(http.MethodPost, "/api/v1/setup", body("ABCD-EFGH-JKLM"), "203.0.113.5:1000", nil, ""); rec.Code != http.StatusConflict {
		t.Fatalf("second setup: status=%d, want 409", rec.Code)
	}
}

func TestSetupCodeRequiredBehindProxyEvenFromLAN(t *testing.T) {
	e := newHardeningEnv(t, config.Config{EdgeMode: config.EdgeModeProxy, SetupToken: "ABCD-EFGH-JKLM"})
	// Behind a proxy the peer address cannot vouch for the client, so LAN is not enough.
	rec := e.call(http.MethodPost, "/api/v1/setup", map[string]any{"username": "owner", "password": "owner-password-1"}, "192.168.1.20:1000", nil, "")
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("proxy-mode setup without code: status=%d", rec.Code)
	}
}

func TestEdgeRateLimitTierNeedsValidSession(t *testing.T) {
	e := newHardeningEnv(t, config.Config{})
	e.setupAdmin("owner", "owner-password-1")
	tokens, code := e.appLogin("owner", "owner-password-1", "", "198.51.100.10:1000")
	if code != http.StatusOK {
		t.Fatalf("login status=%d", code)
	}

	// A made-up token gets the anonymous allowance (burst 30), not the authenticated one.
	limited := false
	for i := 0; i < 40; i++ {
		if rec := e.call(http.MethodGet, "/api/v1/system/info", nil, "203.0.113.50:1000", nil, "forged-token"); rec.Code == http.StatusTooManyRequests {
			limited = true
			break
		}
	}
	if !limited {
		t.Fatal("40 requests with a forged bearer token were never rate limited")
	}

	// A real session gets the larger authenticated allowance.
	for i := 0; i < 40; i++ {
		if rec := e.call(http.MethodGet, "/api/v1/auth/me", nil, "203.0.113.51:1000", nil, tokens.AccessToken); rec.Code != http.StatusOK {
			t.Fatalf("authenticated request %d: status=%d", i, rec.Code)
		}
	}
}

func TestAdminLANOnlyDropsAdminRoleOutsideLAN(t *testing.T) {
	e := newHardeningEnv(t, config.Config{AdminLANOnly: true})
	e.setupAdmin("owner", "owner-password-1")

	remote, code := e.appLogin("owner", "owner-password-1", "", "203.0.113.60:1000")
	if code != http.StatusOK {
		t.Fatalf("remote login status=%d", code)
	}
	var me struct {
		User UserDTO `json:"user"`
	}
	rec := e.call(http.MethodGet, "/api/v1/auth/me", nil, "203.0.113.60:1000", nil, remote.AccessToken)
	_ = json.Unmarshal(rec.Body.Bytes(), &me)
	if me.User.Role != "member" {
		t.Fatalf("remote admin role = %q, want member", me.User.Role)
	}
	// Admin-only routes outside /api/v1/admin/ are refused too.
	rec = e.call(http.MethodPost, "/api/v1/libraries", map[string]any{"name": "Root", "kind": "movies", "root_path": "/"}, "203.0.113.60:1000", nil, remote.AccessToken)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("remote library create status=%d, want 403", rec.Code)
	}
	if rec := e.call(http.MethodGet, "/api/v1/admin/users", nil, "203.0.113.60:1000", nil, remote.AccessToken); rec.Code != http.StatusForbidden {
		t.Fatalf("remote admin users status=%d, want 403", rec.Code)
	}

	local, code := e.appLogin("owner", "owner-password-1", "", "192.168.1.60:1000")
	if code != http.StatusOK {
		t.Fatalf("LAN login status=%d", code)
	}
	rec = e.call(http.MethodGet, "/api/v1/auth/me", nil, "192.168.1.60:1000", nil, local.AccessToken)
	_ = json.Unmarshal(rec.Body.Bytes(), &me)
	if me.User.Role != "admin" {
		t.Fatalf("LAN admin role = %q, want admin", me.User.Role)
	}
}

func TestServerImportsNeedAdministratorOrApprovedServer(t *testing.T) {
	// A Jellyfin stand-in that rejects every sign-in.
	var hits atomic.Int32
	jellyfin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer jellyfin.Close()

	e := newHardeningEnv(t, config.Config{})
	adminCookie := e.setupAdmin("owner", "owner-password-1")
	e.createMember(adminCookie, "member", "member-password-1")
	member, code := e.appLogin("member", "member-password-1", "", "192.168.1.70:1000")
	if code != http.StatusOK {
		t.Fatalf("member login status=%d", code)
	}
	const memberAddr = "192.168.1.70:1000"
	test := func(serverURL string) *httptest.ResponseRecorder {
		body := map[string]any{"source": "jellyfin", "server_url": serverURL, "username": "member", "password": "guess"}
		return e.call(http.MethodPost, "/api/v1/users/me/import/test", body, memberAddr, nil, member.AccessToken)
	}

	// Nothing is approved yet: members are refused before any request leaves the server.
	if rec := test(jellyfin.URL); rec.Code != http.StatusForbidden {
		t.Fatalf("member import from unapproved server status=%d, want 403", rec.Code)
	}
	importBody := map[string]any{"source": "plex", "server_url": "http://192.168.1.1:80", "token": "x", "dry_run": true}
	if rec := e.call(http.MethodPost, "/api/v1/users/me/import/watch-state", importBody, memberAddr, nil, member.AccessToken); rec.Code != http.StatusForbidden {
		t.Fatalf("member server import status=%d, want 403", rec.Code)
	}

	// Approving servers is admin-only and validated.
	approve := map[string]any{"servers": []map[string]any{{"source": "jellyfin", "url": strings.ToUpper(jellyfin.URL) + "/", "label": "Jellyfin"}}}
	if rec := e.call(http.MethodPut, "/api/v1/admin/import/servers", approve, memberAddr, nil, member.AccessToken); rec.Code != http.StatusForbidden {
		t.Fatalf("member approving a server status=%d, want 403", rec.Code)
	}
	bad := map[string]any{"servers": []map[string]any{{"source": "jellyfin", "url": jellyfin.URL + "/?redirect=elsewhere"}}}
	if rec := e.call(http.MethodPut, "/api/v1/admin/import/servers", bad, "127.0.0.1:5000", adminCookie, ""); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("approving a URL with a query status=%d, want 422", rec.Code)
	}
	if rec := e.call(http.MethodPut, "/api/v1/admin/import/servers", approve, "127.0.0.1:5000", adminCookie, ""); rec.Code != http.StatusOK {
		t.Fatalf("approve server status=%d body=%s", rec.Code, rec.Body.String())
	}
	var mine struct {
		AnyServer bool              `json:"any_server"`
		Servers   []ImportServerDTO `json:"servers"`
	}
	_ = json.Unmarshal(e.call(http.MethodGet, "/api/v1/users/me/import/servers", nil, memberAddr, nil, member.AccessToken).Body.Bytes(), &mine)
	if mine.AnyServer || len(mine.Servers) != 1 || mine.Servers[0].URL != jellyfin.URL {
		t.Fatalf("member's import servers = %+v, want the one approved server stored as %s", mine, jellyfin.URL)
	}

	// Only the exact approved address works: no other path, query, credentials or source.
	for _, u := range []string{jellyfin.URL + "/other", jellyfin.URL + "?x=1", strings.Replace(jellyfin.URL, "http://", "http://user:pw@", 1), "http://192.168.1.1:80"} {
		if rec := test(u); rec.Code != http.StatusForbidden {
			t.Fatalf("member import from %q status=%d, want 403", u, rec.Code)
		}
	}
	plexBody := map[string]any{"source": "plex", "server_url": jellyfin.URL, "token": "x"}
	if rec := e.call(http.MethodPost, "/api/v1/users/me/import/test", plexBody, memberAddr, nil, member.AccessToken); rec.Code != http.StatusForbidden {
		t.Fatalf("approved URL under another source status=%d, want 403", rec.Code)
	}
	if hits.Load() != 0 {
		t.Fatalf("refused imports still reached the media server %d times", hits.Load())
	}

	// The approved server (spelled differently) is reachable, and repeated wrong passwords
	// are cut off so Lune cannot be used to guess them.
	for i := 0; i < 5; i++ {
		if rec := test(jellyfin.URL + "/"); rec.Code != http.StatusUnprocessableEntity {
			t.Fatalf("wrong password #%d status=%d body=%s, want 422", i+1, rec.Code, rec.Body.String())
		}
	}
	if rec := test(jellyfin.URL); rec.Code != http.StatusTooManyRequests || rec.Header().Get("Retry-After") == "" {
		t.Fatalf("sixth wrong password status=%d, want 429 with Retry-After", rec.Code)
	}
	if hits.Load() != 5 {
		t.Fatalf("media server saw %d sign-ins, want 5", hits.Load())
	}

	// Administrators may still use any address (an invalid URL fails validation, not 403).
	badURL := map[string]any{"source": "plex", "server_url": "not a url", "token": "x"}
	if rec := e.call(http.MethodPost, "/api/v1/users/me/import/test", badURL, "127.0.0.1:5000", adminCookie, ""); rec.Code == http.StatusForbidden {
		t.Fatalf("admin server import test was forbidden: %s", rec.Body.String())
	}
	_ = json.Unmarshal(e.call(http.MethodGet, "/api/v1/users/me/import/servers", nil, "127.0.0.1:5000", adminCookie, "").Body.Bytes(), &mine)
	if !mine.AnyServer {
		t.Fatal("admin's import servers should report any_server")
	}
}

func TestDeviceLookupAndDeny(t *testing.T) {
	e := newHardeningEnv(t, config.Config{})
	adminCookie := e.setupAdmin("owner", "owner-password-1")

	start := func() (deviceCode, userCode string) {
		rec := e.call(http.MethodPost, "/api/v1/auth/device", map[string]any{"client_name": "Living Room TV"}, "192.168.1.30:1000", nil, "")
		var out struct {
			DeviceCode string `json:"device_code"`
			UserCode   string `json:"user_code"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		if out.UserCode == "" {
			t.Fatalf("device start status=%d body=%s", rec.Code, rec.Body.String())
		}
		return out.DeviceCode, out.UserCode
	}
	deviceCode, userCode := start()

	rec := e.call(http.MethodPost, "/api/v1/auth/device/lookup", map[string]any{"user_code": strings.ToLower(userCode)}, "192.168.1.31:1000", adminCookie, "")
	var dev struct {
		UserCode    string `json:"user_code"`
		ClientName  string `json:"client_name"`
		ClientIP    string `json:"client_ip"`
		SameNetwork bool   `json:"same_network"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &dev)
	if rec.Code != http.StatusOK || dev.ClientName != "Living Room TV" || dev.ClientIP != "192.168.1.30" || !dev.SameNetwork || dev.UserCode != userCode {
		t.Fatalf("lookup status=%d device=%+v", rec.Code, dev)
	}
	if rec := e.call(http.MethodPost, "/api/v1/auth/device/lookup", map[string]any{"user_code": "ZZZZ-ZZZZ"}, "192.168.1.31:1000", adminCookie, ""); rec.Code != http.StatusNotFound {
		t.Fatalf("lookup of unknown code status=%d, want 404", rec.Code)
	}
	if rec := e.call(http.MethodPost, "/api/v1/auth/device/lookup", map[string]any{"user_code": userCode}, "192.168.1.31:1000", nil, ""); rec.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous lookup status=%d, want 401", rec.Code)
	}

	if rec := e.call(http.MethodPost, "/api/v1/auth/device/deny", map[string]any{"user_code": userCode}, "192.168.1.31:1000", adminCookie, ""); rec.Code != http.StatusOK {
		t.Fatalf("deny status=%d body=%s", rec.Code, rec.Body.String())
	}
	if rec := e.call(http.MethodPost, "/api/v1/auth/device/token", map[string]any{"device_code": deviceCode}, "192.168.1.30:1000", nil, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("poll after deny status=%d, want 403", rec.Code)
	}
	if rec := e.call(http.MethodPost, "/api/v1/auth/device/approve", map[string]any{"user_code": userCode}, "192.168.1.31:1000", adminCookie, ""); rec.Code != http.StatusNotFound {
		t.Fatalf("approve after deny status=%d, want 404", rec.Code)
	}

	var info map[string]any
	_ = json.Unmarshal(e.call(http.MethodGet, "/api/v1/system/info", nil, "192.168.1.31:1000", nil, "").Body.Bytes(), &info)
	if info["device_approval_lookup"] != true {
		t.Fatalf("system info device_approval_lookup = %v", info["device_approval_lookup"])
	}
}

func TestReusedRefreshTokenRevokesSession(t *testing.T) {
	e := newHardeningEnv(t, config.Config{})
	e.setupAdmin("owner", "owner-password-1")
	first, code := e.appLogin("owner", "owner-password-1", "", "192.168.1.40:1000")
	if code != http.StatusOK {
		t.Fatalf("login status=%d", code)
	}
	refresh := func(token string) (appTokens, int) {
		rec := e.call(http.MethodPost, "/api/v1/auth/refresh", map[string]any{"refresh_token": token}, "192.168.1.40:1000", nil, "")
		var out appTokens
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return out, rec.Code
	}
	second, code := refresh(first.RefreshToken)
	if code != http.StatusOK {
		t.Fatalf("refresh status=%d", code)
	}
	// Replaying the rotated-away token is refused and ends the whole session...
	if _, code := refresh(first.RefreshToken); code != http.StatusUnauthorized {
		t.Fatalf("replayed refresh status=%d, want 401", code)
	}
	// ...so the tokens issued by the legitimate rotation stop working too.
	if _, code := refresh(second.RefreshToken); code != http.StatusUnauthorized {
		t.Fatalf("refresh after reuse status=%d, want 401", code)
	}
	if rec := e.call(http.MethodGet, "/api/v1/auth/me", nil, "192.168.1.40:1000", nil, second.AccessToken); rec.Code != http.StatusUnauthorized {
		t.Fatalf("access token after reuse status=%d, want 401", rec.Code)
	}
}

// totpCodeNow computes the current RFC 6238 code for a Base32 secret.
func totpCodeNow(t *testing.T, secret string) string {
	t.Helper()
	key, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(strings.ToUpper(secret))
	if err != nil {
		t.Fatalf("decode TOTP secret: %v", err)
	}
	var msg [8]byte
	binary.BigEndian.PutUint64(msg[:], uint64(time.Now().Unix()/30))
	mac := hmac.New(sha1.New, key)
	_, _ = mac.Write(msg[:])
	sum := mac.Sum(nil)
	off := sum[len(sum)-1] & 0x0f
	v := (uint32(sum[off])&0x7f)<<24 | uint32(sum[off+1])<<16 | uint32(sum[off+2])<<8 | uint32(sum[off+3])
	return fmt.Sprintf("%06d", v%1_000_000)
}

// Starting set-up again always makes a new secret, even for the same session, and says that the
// earlier one is dead so the page can tell people to remove it from their app.
func TestTOTPSetupAgainReplacesTheSecretAndSaysSo(t *testing.T) {
	e := newHardeningEnv(t, config.Config{})
	cookie := e.setupAdmin("owner", "owner-password-1")
	type setup struct {
		Secret           string `json:"secret"`
		ReplacesPrevious bool   `json:"replaces_previous"`
	}
	begin := func() (s setup) {
		rec := e.call(http.MethodPost, "/api/v1/users/me/totp/setup", nil, "127.0.0.1:5000", cookie, "")
		if err := json.Unmarshal(rec.Body.Bytes(), &s); err != nil || s.Secret == "" {
			t.Fatalf("totp setup status=%d body=%s", rec.Code, rec.Body.String())
		}
		return s
	}
	first, second := begin(), begin()
	if first.ReplacesPrevious || !second.ReplacesPrevious || first.Secret == second.Secret {
		t.Fatalf("first replaces=%t, second replaces=%t, same secret=%t; want false, true, false",
			first.ReplacesPrevious, second.ReplacesPrevious, first.Secret == second.Secret)
	}
	enable := func(secret string) int {
		return e.call(http.MethodPost, "/api/v1/users/me/totp/enable",
			map[string]any{"password": "owner-password-1", "code": totpCodeNow(t, secret)}, "127.0.0.1:5000", cookie, "").Code
	}
	if code := enable(first.Secret); code == http.StatusOK {
		t.Fatal("the replaced secret still turned two-factor on")
	}
	if code := enable(second.Secret); code != http.StatusOK {
		t.Fatalf("enable with the newest secret status=%d", code)
	}
}

func TestTOTPCodeCannotBeReplayed(t *testing.T) {
	e := newHardeningEnv(t, config.Config{})
	cookie := e.setupAdmin("owner", "owner-password-1")
	rec := e.call(http.MethodPost, "/api/v1/users/me/totp/setup", nil, "127.0.0.1:5000", cookie, "")
	var setup struct {
		Secret string `json:"secret"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &setup)
	if setup.Secret == "" {
		t.Fatalf("totp setup status=%d body=%s", rec.Code, rec.Body.String())
	}
	code := totpCodeNow(t, setup.Secret)
	if rec := e.call(http.MethodPost, "/api/v1/users/me/totp/enable", map[string]any{"password": "owner-password-1", "code": code}, "127.0.0.1:5000", cookie, ""); rec.Code != http.StatusOK {
		t.Fatalf("totp enable status=%d body=%s", rec.Code, rec.Body.String())
	}
	if _, status := e.appLogin("owner", "owner-password-1", code, "192.168.1.41:1000"); status != http.StatusOK {
		t.Fatalf("first login with code status=%d", status)
	}
	if _, status := e.appLogin("owner", "owner-password-1", code, "192.168.1.42:1000"); status != http.StatusUnauthorized {
		t.Fatalf("replayed code login status=%d, want 401", status)
	}
}

func TestAccountLockoutSparesKnownAddress(t *testing.T) {
	e := newHardeningEnv(t, config.Config{})
	e.setupAdmin("owner", "owner-password-1")
	const home = "198.51.100.200:1000"
	if _, code := e.appLogin("owner", "owner-password-1", "", home); code != http.StatusOK {
		t.Fatalf("login from home status=%d", code)
	}
	// 20 failures from four other addresses lock the account everywhere...
	for ip := 1; ip <= 4; ip++ {
		for i := 0; i < 5; i++ {
			_, _ = e.appLogin("owner", "wrong-password", "", fmt.Sprintf("203.0.113.%d:1000", ip))
		}
	}
	if _, code := e.appLogin("owner", "owner-password-1", "", "203.0.113.99:1000"); code != http.StatusTooManyRequests {
		t.Fatalf("login from a new address during lockout status=%d, want 429", code)
	}
	// ...except from an address the account has signed in from before.
	if _, code := e.appLogin("owner", "owner-password-1", "", home); code != http.StatusOK {
		t.Fatalf("login from known address during lockout status=%d, want 200", code)
	}
}

func TestInviteGuessingDoesNotBlockOtherAddresses(t *testing.T) {
	e := newHardeningEnv(t, config.Config{})
	adminCookie := e.setupAdmin("owner", "owner-password-1")
	rec := e.call(http.MethodPost, "/api/v1/admin/invites", map[string]any{}, "127.0.0.1:5000", adminCookie, "")
	var inv struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &inv)
	if inv.Token == "" {
		t.Fatalf("create invite status=%d body=%s", rec.Code, rec.Body.String())
	}
	for ip := 1; ip <= 5; ip++ {
		for i := 0; i < 5; i++ {
			e.call(http.MethodGet, "/api/v1/invites/not-a-real-token", nil, fmt.Sprintf("203.0.113.%d:1000", ip), nil, "")
		}
	}
	if rec := e.call(http.MethodGet, "/api/v1/invites/"+inv.Token, nil, "198.51.100.150:1000", nil, ""); rec.Code != http.StatusOK {
		t.Fatalf("valid invite from another address after guessing elsewhere status=%d, want 200", rec.Code)
	}
}

func TestOwnerPINLockoutCoversEveryTarget(t *testing.T) {
	e := newHardeningEnv(t, config.Config{})
	ownerCookie := e.setupAdmin("owner", "owner-password-1")
	if rec := e.call(http.MethodPut, "/api/v1/users/me/pin", map[string]any{"pin": "2468"}, "127.0.0.1:5000", ownerCookie, ""); rec.Code != http.StatusOK {
		t.Fatalf("owner set PIN status=%d body=%s", rec.Code, rec.Body.String())
	}
	createProfile := func(body map[string]any) string {
		rec := e.call(http.MethodPost, "/api/v1/profiles", body, "127.0.0.1:5000", ownerCookie, "")
		var p ProfileSummaryDTO
		_ = json.Unmarshal(rec.Body.Bytes(), &p)
		if p.ID == "" {
			t.Fatalf("create profile status=%d body=%s", rec.Code, rec.Body.String())
		}
		return p.ID
	}
	kidID := createProfile(map[string]any{"display_name": "Kid", "is_kids": true})
	targets := []string{
		createProfile(map[string]any{"display_name": "Teen A", "max_content_rating": "PG-13"}),
		createProfile(map[string]any{"display_name": "Teen B", "max_content_rating": "PG-13"}),
		createProfile(map[string]any{"display_name": "Teen C", "max_content_rating": "PG-13"}),
	}
	rec := e.call(http.MethodPost, "/api/v1/profiles/switch", map[string]any{"profile_id": kidID}, "127.0.0.1:5000", ownerCookie, "")
	kidCookie := findCookie(rec, sessionCookieName)
	if rec.Code != http.StatusOK || kidCookie == nil {
		t.Fatalf("owner -> kid status=%d", rec.Code)
	}

	// Five wrong owner-PIN guesses, spread over different target profiles and devices, lock the
	// owner's PIN for every target.
	for i := 0; i < 5; i++ {
		remote := fmt.Sprintf("192.168.1.%d:1000", 100+i)
		e.call(http.MethodPost, "/api/v1/profiles/switch", map[string]any{"profile_id": targets[i%len(targets)], "pin": fmt.Sprintf("000%d", i)}, remote, kidCookie, "")
	}
	rec = e.call(http.MethodPost, "/api/v1/profiles/switch", map[string]any{"profile_id": targets[2], "pin": "2468"}, "192.168.1.120:1000", kidCookie, "")
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("correct owner PIN during lockout status=%d, want 429", rec.Code)
	}
}

func TestExpiredAndRevokedSessionsDoNotBanIPAndClearCookie(t *testing.T) {
	e := newHardeningEnv(t, config.Config{})
	e.setupAdmin("owner", "owner-password-1")

	webLogin := func(remote string) (*http.Cookie, string) {
		rec := e.call(http.MethodPost, "/api/v1/auth/login", map[string]any{
			"username": "owner", "password": "owner-password-1", "client_kind": "web",
		}, remote, nil, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("web login status=%d body=%s", rec.Code, rec.Body.String())
		}
		var body struct {
			SessionID string `json:"session_id"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &body)
		c := findCookie(rec, sessionCookieName)
		if c == nil || body.SessionID == "" {
			t.Fatalf("web login missing cookie or session_id")
		}
		return c, body.SessionID
	}

	// 1. Expired web session: 25 API calls must stay 401 (never ban) and clear the dead cookie.
	expCookie, expSessID := webLogin("192.168.0.198:1000")
	past := time.Now().UTC().Add(-time.Hour)
	if err := e.db.ExtendSession(context.Background(), expSessID, "192.168.0.198", past); err != nil {
		t.Fatalf("backdate session: %v", err)
	}
	for i := 0; i < 25; i++ {
		rec := e.call(http.MethodGet, "/api/v1/libraries", nil, "192.168.0.198:1000", expCookie, "")
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("expired session request %d: status=%d, want 401 (must not auto-ban)", i, rec.Code)
		}
		cleared := findCookie(rec, sessionCookieName)
		if cleared == nil || cleared.MaxAge >= 0 || cleared.Value != "" {
			t.Fatalf("expired session request %d: expected lune_session cookie to be cleared, got %+v", i, cleared)
		}
	}

	// Re-logging in while presenting the expired cookie must still issue the new valid cookie cleanly.
	loginRec := e.call(http.MethodPost, "/api/v1/auth/login", map[string]any{
		"username": "owner", "password": "owner-password-1", "client_kind": "web",
	}, "192.168.0.198:1000", expCookie, "")
	if loginRec.Code != http.StatusOK {
		t.Fatalf("re-login with expired cookie status=%d body=%s", loginRec.Code, loginRec.Body.String())
	}
	var setCookies []*http.Cookie
	for _, c := range loginRec.Result().Cookies() {
		if c.Name == sessionCookieName {
			setCookies = append(setCookies, c)
		}
	}
	if len(setCookies) != 1 || setCookies[0].Value == "" || setCookies[0].MaxAge < 0 {
		t.Fatalf("expected exactly one fresh lune_session cookie on login, got %+v", setCookies)
	}

	// 2. Revoked web session: 25 API calls must also stay 401 (never ban) and clear the dead cookie.
	revCookie, revSessID := webLogin("192.168.0.197:1000")
	if err := e.db.RevokeSession(context.Background(), revSessID); err != nil {
		t.Fatalf("RevokeSession: %v", err)
	}
	for i := 0; i < 25; i++ {
		rec := e.call(http.MethodGet, "/api/v1/libraries", nil, "192.168.0.197:1000", revCookie, "")
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("revoked session request %d: status=%d, want 401", i, rec.Code)
		}
		cleared := findCookie(rec, sessionCookieName)
		if cleared == nil || cleared.MaxAge >= 0 {
			t.Fatalf("revoked session request %d: expected cookie clear, got %+v", i, cleared)
		}
	}

	// 3. Forged cookie: must NOT set any cookie header and MUST still auto-ban after 15 strikes.
	forgedCookie := &http.Cookie{Name: sessionCookieName, Value: "not-a-real-session-token"}
	forgedBanned := false
	for i := 0; i < 20; i++ {
		rec := e.call(http.MethodGet, "/api/v1/libraries", nil, "203.0.113.81:1000", forgedCookie, "")
		if findCookie(rec, sessionCookieName) != nil {
			t.Fatalf("forged cookie request %d unexpectedly emitted Set-Cookie", i)
		}
		if rec.Code == http.StatusTooManyRequests {
			forgedBanned = true
			break
		}
	}
	if !forgedBanned {
		t.Fatal("expected forged lune_session cookie to accrue strikes and trigger auto-ban")
	}

	// 4. Missing credentials: must still auto-ban after 15 strikes.
	missingBanned := false
	for i := 0; i < 20; i++ {
		rec := e.call(http.MethodGet, "/api/v1/libraries", nil, "203.0.113.82:1000", nil, "")
		if rec.Code == http.StatusTooManyRequests {
			missingBanned = true
			break
		}
	}
	if !missingBanned {
		t.Fatal("expected missing credentials to accrue strikes and trigger auto-ban")
	}
}

func TestSlidingWebSessionRenewal(t *testing.T) {
	e := newHardeningEnv(t, config.Config{})
	e.setupAdmin("owner", "owner-password-1")

	loginRec := e.call(http.MethodPost, "/api/v1/auth/login", map[string]any{
		"username": "owner", "password": "owner-password-1", "client_kind": "web",
	}, "192.168.0.150:1000", nil, "")
	if loginRec.Code != http.StatusOK {
		t.Fatalf("login status=%d", loginRec.Code)
	}
	var loginBody struct {
		SessionID string `json:"session_id"`
	}
	_ = json.Unmarshal(loginRec.Body.Bytes(), &loginBody)
	cookie := findCookie(loginRec, sessionCookieName)
	if cookie == nil {
		t.Fatal("missing session cookie")
	}

	// Fresh 14-day session (>7d remaining) must not reissue Set-Cookie on normal requests.
	freshRec := e.call(http.MethodGet, "/api/v1/auth/me", nil, "192.168.0.150:1000", cookie, "")
	if freshRec.Code != http.StatusOK {
		t.Fatalf("fresh /auth/me status=%d", freshRec.Code)
	}
	if findCookie(freshRec, sessionCookieName) != nil {
		t.Fatal("fresh web session (>7d remaining) should not reissue Set-Cookie")
	}

	// Move expiry to 3 days from now (below the 7-day renewal window): next request extends to ~14d and reissues cookie.
	nearExp := time.Now().UTC().Add(3 * 24 * time.Hour)
	if err := e.db.ExtendSession(context.Background(), loginBody.SessionID, "192.168.0.150", nearExp); err != nil {
		t.Fatalf("ExtendSession: %v", err)
	}
	renewedRec := e.call(http.MethodGet, "/api/v1/auth/me", nil, "192.168.0.150:1000", cookie, "")
	if renewedRec.Code != http.StatusOK {
		t.Fatalf("renewed /auth/me status=%d", renewedRec.Code)
	}
	reissued := findCookie(renewedRec, sessionCookieName)
	if reissued == nil || reissued.Value != cookie.Value {
		t.Fatalf("expected reissued lune_session cookie, got %+v", reissued)
	}
	if time.Until(reissued.Expires) < 13*24*time.Hour {
		t.Fatalf("expected reissued cookie Expires ~14d out, got %v", reissued.Expires)
	}
	sess, err := e.db.GetSessionByID(context.Background(), loginBody.SessionID)
	if err != nil {
		t.Fatalf("GetSessionByID: %v", err)
	}
	if time.Until(sess.ExpiresAt) < 13*24*time.Hour {
		t.Fatalf("expected DB session expires_at ~14d out, got %v", sess.ExpiresAt)
	}

	// Immediately following request must not reissue again (throttled until <7d remaining).
	againRec := e.call(http.MethodGet, "/api/v1/auth/me", nil, "192.168.0.150:1000", reissued, "")
	if againRec.Code != http.StatusOK {
		t.Fatalf("second /auth/me status=%d", againRec.Code)
	}
	if findCookie(againRec, sessionCookieName) != nil {
		t.Fatal("recently renewed web session should not reissue Set-Cookie again")
	}

	// Native app sessions must keep their short 1h access TTL (never slid to 14d).
	appToks, code := e.appLogin("owner", "owner-password-1", "", "192.168.0.151:1000")
	if code != http.StatusOK {
		t.Fatalf("app login status=%d", code)
	}
	appMe := e.call(http.MethodGet, "/api/v1/auth/me", nil, "192.168.0.151:1000", nil, appToks.AccessToken)
	if appMe.Code != http.StatusOK {
		t.Fatalf("app /auth/me status=%d", appMe.Code)
	}
	if findCookie(appMe, sessionCookieName) != nil {
		t.Fatal("app bearer request must not emit lune_session cookie")
	}
	var appMeBody struct {
		Session SessionDTO `json:"session"`
	}
	_ = json.Unmarshal(appMe.Body.Bytes(), &appMeBody)
	if time.Until(appMeBody.Session.ExpiresAt) > 2*time.Hour {
		t.Fatalf("app access token unexpectedly extended to %v", appMeBody.Session.ExpiresAt)
	}
}

func TestEdgeGuardSingleBanLogInFullHandler(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	var logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, &slog.HandlerOptions{Level: slog.LevelWarn}))
	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeLocal, DataDir: dataDir},
		Store:     db,
		Auth:      auth.NewService(db, nil),
		Logger:    logger,
		StartedAt: time.Now(),
	})

	for i := 0; i < 16; i++ {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/libraries", nil)
		req.RemoteAddr = "203.0.113.85:1000"
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
	}

	logs := logBuf.String()
	if got := strings.Count(logs, `"security.ip_banned"`); got != 1 {
		t.Fatalf("expected exactly 1 security.ip_banned log line, got %d:\n%s", got, logs)
	}
	if !strings.Contains(logs, `"duration":"15m0s"`) || !strings.Contains(logs, `"permanent":false`) {
		t.Fatalf("expected authoritative log with duration and permanent fields, got:\n%s", logs)
	}
}

func TestPairRedeemSkipsCookieClearAndRenewalAndRevokedExtendFails(t *testing.T) {
	e := newHardeningEnv(t, config.Config{})
	e.setupAdmin("owner", "owner-password-1")

	loginRec := e.call(http.MethodPost, "/api/v1/auth/login", map[string]any{
		"username": "owner", "password": "owner-password-1", "client_kind": "web",
	}, "192.168.0.160:1000", nil, "")
	if loginRec.Code != http.StatusOK {
		t.Fatalf("login status=%d", loginRec.Code)
	}
	var loginBody struct {
		SessionID string `json:"session_id"`
	}
	_ = json.Unmarshal(loginRec.Body.Bytes(), &loginBody)
	cookie := findCookie(loginRec, sessionCookieName)
	if cookie == nil {
		t.Fatal("missing session cookie")
	}

	// Near-expiry cookie (<7d remaining) sent to POST /api/v1/auth/pair/redeem must not emit a
	// renewal Set-Cookie that could collide with the newly issued session cookie.
	nearExp := time.Now().UTC().Add(3 * 24 * time.Hour)
	if err := e.db.ExtendSession(context.Background(), loginBody.SessionID, "192.168.0.160", nearExp); err != nil {
		t.Fatalf("ExtendSession nearExp: %v", err)
	}
	redeemNear := e.call(http.MethodPost, "/api/v1/auth/pair/redeem", map[string]any{"code": "ABCD-1234", "client_kind": "web"}, "192.168.0.160:1000", cookie, "")
	if findCookie(redeemNear, sessionCookieName) != nil {
		t.Fatalf("POST /api/v1/auth/pair/redeem with near-expiry cookie unexpectedly set lune_session cookie")
	}

	// Expired cookie sent to POST /api/v1/auth/pair/redeem must not emit a Max-Age=-1 cookie clear.
	past := time.Now().UTC().Add(-time.Hour)
	if err := e.db.ExtendSession(context.Background(), loginBody.SessionID, "192.168.0.160", past); err != nil {
		t.Fatalf("ExtendSession past: %v", err)
	}
	redeemExp := e.call(http.MethodPost, "/api/v1/auth/pair/redeem", map[string]any{"code": "ABCD-1234", "client_kind": "web"}, "192.168.0.160:1000", cookie, "")
	if findCookie(redeemExp, sessionCookieName) != nil {
		t.Fatalf("POST /api/v1/auth/pair/redeem with expired cookie unexpectedly emitted Set-Cookie")
	}

	// Extending a revoked session must return store.ErrNotFound.
	if err := e.db.RevokeSession(context.Background(), loginBody.SessionID); err != nil {
		t.Fatalf("RevokeSession: %v", err)
	}
	if err := e.db.ExtendSession(context.Background(), loginBody.SessionID, "192.168.0.160", time.Now().UTC().Add(14*24*time.Hour)); err != store.ErrNotFound {
		t.Fatalf("ExtendSession on revoked session = %v, want store.ErrNotFound", err)
	}
}
