package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/security"
	"github.com/LuneServer/lune/internal/store"
)

func TestAdminNetworkConfigLifecycle(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	authSvc := auth.NewService(db, nil)
	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeLocal},
		Store:     db,
		Auth:      authSvc,
		StartedAt: time.Now(),
	})

	// Bootstrap admin account.
	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{
		"username": "admin",
		"password": "admin-password-123",
	}, nil, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("setup status = %d, body = %s", rec.Code, rec.Body.String())
	}
	adminCookie := rec.Result().Cookies()[0]

	// Create a non-admin member via admin API.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/admin/users", map[string]any{
		"username": "member",
		"password": "member-password-123",
		"role":     "member",
	}, adminCookie, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create member status = %d, body = %s", rec.Code, rec.Body.String())
	}

	// Member login.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/auth/login", map[string]any{
		"username": "member",
		"password": "member-password-123",
	}, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("member login status = %d, body = %s", rec.Code, rec.Body.String())
	}
	memberCookie := rec.Result().Cookies()[0]

	// 1. Unauthenticated -> 401; Member -> 403 on GET and PUT.
	rec = doJSON(t, h, http.MethodGet, "/api/v1/admin/network/config", nil, nil, "")
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauth GET status = %d, want 401", rec.Code)
	}
	rec = doJSON(t, h, http.MethodGet, "/api/v1/admin/network/config", nil, memberCookie, "")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("member GET status = %d, want 403", rec.Code)
	}
	rec = doJSON(t, h, http.MethodPut, "/api/v1/admin/network/config", map[string]any{
		"edge_mode": "proxy",
	}, memberCookie, "")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("member PUT status = %d, want 403", rec.Code)
	}

	// 2. Initial GET as admin reflects local mode.
	rec = doJSON(t, h, http.MethodGet, "/api/v1/admin/network/config", nil, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("admin GET status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var netCfg config.NetworkConfig
	if err := json.Unmarshal(rec.Body.Bytes(), &netCfg); err != nil {
		t.Fatalf("decode network config: %v", err)
	}
	if netCfg.EdgeMode != config.EdgeModeLocal || netCfg.ActiveEdgeMode != config.EdgeModeLocal || netCfg.RestartRequired {
		t.Fatalf("unexpected initial network config: %+v", netCfg)
	}

	// 3. Before switching to proxy, X-Forwarded-Proto: https from a Docker bridge IP is ignored (cookie not Secure).
	loginOverProxy := func() *http.Cookie {
		body, _ := json.Marshal(map[string]any{
			"username": "admin",
			"password": "admin-password-123",
		})
		req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.RemoteAddr = "172.18.0.5:43210"
		req.Header.Set("X-Forwarded-Proto", "https")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("loginOverProxy status = %d, body = %s", w.Code, w.Body.String())
		}
		cookies := w.Result().Cookies()
		if len(cookies) == 0 {
			t.Fatal("expected session cookie")
		}
		return cookies[0]
	}

	if c := loginOverProxy(); c.Secure {
		t.Fatal("expected Secure=false in local mode when X-Forwarded-Proto is spoofed")
	}

	// 4. Live switch local -> proxy (with blank public_url first to verify X-Forwarded-Proto hot-reload).
	rec = doJSON(t, h, http.MethodPut, "/api/v1/admin/network/config", map[string]any{
		"edge_mode": "proxy",
	}, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT proxy status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &netCfg); err != nil {
		t.Fatalf("decode proxy response: %v", err)
	}
	if netCfg.EdgeMode != config.EdgeModeProxy || netCfg.RestartRequired {
		t.Fatalf("expected live switch to proxy with restart_required=false, got %+v", netCfg)
	}

	// Immediately after live switch, X-Forwarded-Proto: https from 172.18.0.5 yields Secure=true.
	if c := loginOverProxy(); !c.Secure {
		t.Fatal("expected Secure=true immediately after switching to proxy mode")
	}

	// Update public_url in proxy mode and verify /api/v1/system/info reflects live edge_mode + public_url.
	rec = doJSON(t, h, http.MethodPut, "/api/v1/admin/network/config", map[string]any{
		"edge_mode":  "proxy",
		"public_url": "https://media.example.com/",
	}, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT proxy public_url status = %d, body = %s", rec.Code, rec.Body.String())
	}

	rec = doJSON(t, h, http.MethodGet, "/api/v1/system/info", nil, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("system/info status = %d", rec.Code)
	}
	var sysInfo struct {
		EdgeMode  string `json:"edge_mode"`
		PublicURL string `json:"public_url"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &sysInfo); err != nil {
		t.Fatalf("decode system/info: %v", err)
	}
	if sysInfo.EdgeMode != "proxy" || sysInfo.PublicURL != "https://media.example.com" {
		t.Fatalf("unexpected live system/info: %+v", sysInfo)
	}

	// 5. Validation errors for ACME / Cloudflare / public_url / CIDRs.
	rec = doJSON(t, h, http.MethodPut, "/api/v1/admin/network/config", map[string]any{
		"edge_mode": "acme",
	}, adminCookie, "")
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("acme without domain status = %d, want 422", rec.Code)
	}

	rec = doJSON(t, h, http.MethodPut, "/api/v1/admin/network/config", map[string]any{
		"edge_mode":         "acme",
		"domain":            "lune.example.com",
		"acme_dns_provider": "cloudflare",
	}, adminCookie, "")
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("cloudflare without token status = %d, want 422", rec.Code)
	}

	rec = doJSON(t, h, http.MethodPut, "/api/v1/admin/network/config", map[string]any{
		"edge_mode": "acme",
		"domain":    "*.example.com",
	}, adminCookie, "")
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("literal wildcard domain status = %d, want 422", rec.Code)
	}

	rec = doJSON(t, h, http.MethodPut, "/api/v1/admin/network/config", map[string]any{
		"edge_mode":     "acme",
		"domain":        "lune.example.com",
		"acme_wildcard": true,
	}, adminCookie, "")
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("acme_wildcard without DNS-01 status = %d, want 422", rec.Code)
	}

	rec = doJSON(t, h, http.MethodPut, "/api/v1/admin/network/config", map[string]any{
		"edge_mode":         "acme",
		"domain":            "example.com",
		"acme_wildcard":     true,
		"acme_dns_provider": "cloudflare",
		"cf_api_token":      "cf-secret-token-xyz",
	}, adminCookie, "")
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("acme_wildcard on apex domain status = %d, want 422", rec.Code)
	}

	rec = doJSON(t, h, http.MethodPut, "/api/v1/admin/network/config", map[string]any{
		"edge_mode":  "proxy",
		"public_url": "ftp://invalid.example.com",
	}, adminCookie, "")
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("invalid public_url status = %d, want 422", rec.Code)
	}

	rec = doJSON(t, h, http.MethodPut, "/api/v1/admin/network/config", map[string]any{
		"edge_mode":       "proxy",
		"trusted_proxies": "not-a-cidr",
	}, adminCookie, "")
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("invalid trusted_proxies status = %d, want 422", rec.Code)
	}

	// 6. Switching to ACME with Cloudflare token + wildcard succeeds, masks token, and signals restart_required=true.
	rec = doJSON(t, h, http.MethodPut, "/api/v1/admin/network/config", map[string]any{
		"edge_mode":         "acme",
		"domain":            "lune.example.com",
		"acme_email":        "ops@example.com",
		"acme_staging":      true,
		"acme_wildcard":     true,
		"acme_dns_provider": "cloudflare",
		"cf_api_token":      "cf-secret-token-xyz",
	}, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT acme status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &netCfg); err != nil {
		t.Fatalf("decode acme response: %v", err)
	}
	if netCfg.EdgeMode != config.EdgeModeACME || netCfg.ActiveEdgeMode != config.EdgeModeLocal || !netCfg.RestartRequired || !netCfg.ACMEWildcard {
		t.Fatalf("expected acme wildcard with active=local and restart_required=true, got %+v", netCfg)
	}
	if netCfg.CFAPIToken != "" || !netCfg.HasCFAPIToken {
		t.Fatalf("expected masked cf_api_token with has_cf_api_token=true, got %+v", netCfg)
	}

	// 7. Subsequent PUT with masked placeholder preserves the saved Cloudflare token.
	rec = doJSON(t, h, http.MethodPut, "/api/v1/admin/network/config", map[string]any{
		"edge_mode":         "acme",
		"domain":            "lune.example.com",
		"acme_email":        "ops2@example.com",
		"acme_staging":      false,
		"acme_dns_provider": "cloudflare",
		"cf_api_token":      maskedCFTokenValue,
	}, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT acme masked token status = %d, body = %s", rec.Code, rec.Body.String())
	}
	rawSetting, err := db.GetSetting(ctx, config.NetworkConfigSettingKey)
	if err != nil {
		t.Fatalf("GetSetting: %v", err)
	}
	var persisted config.NetworkConfig
	if err := json.Unmarshal([]byte(rawSetting), &persisted); err != nil {
		t.Fatalf("unmarshal stored setting: %v", err)
	}
	if persisted.CFAPIToken != "cf-secret-token-xyz" {
		t.Fatalf("expected preserved cf_api_token, got %q", persisted.CFAPIToken)
	}

	// 8. Verify audit event was recorded.
	events, err := db.ListAuditEvents(ctx, 20)
	if err != nil {
		t.Fatalf("ListAuditEvents: %v", err)
	}
	foundAudit := false
	for _, ev := range events {
		if ev.EventType == "admin.network_config_updated" {
			foundAudit = true
			break
		}
	}
	if !foundAudit {
		t.Fatalf("expected admin.network_config_updated audit event, got %+v", events)
	}
}

func TestAdminCrowdSecConfigTestAndEnforcement(t *testing.T) {
	lapi := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Api-Key") != "cs-live-key" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		if r.Method == http.MethodHead && r.URL.Path == "/v1/decisions/stream" {
			w.WriteHeader(http.StatusOK)
			return
		}
		if r.Method == http.MethodGet && r.URL.Path == "/v1/decisions/stream" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"new":[{"id":1,"type":"ban","scope":"Ip","value":"203.0.113.200","duration":"1h"},{"id":2,"type":"ban","scope":"Ip","value":"198.51.100.5","duration":"1h"}]}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer lapi.Close()

	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	cs := security.NewCrowdSecBouncer(ctx, "test", nil)
	defer cs.Close()

	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeLocal},
		Store:     db,
		Auth:      auth.NewService(db, nil),
		CrowdSec:  cs,
		StartedAt: time.Now(),
	})

	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{
		"username": "admin",
		"password": "admin-password-123",
	}, nil, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("setup status = %d, body = %s", rec.Code, rec.Body.String())
	}
	adminCookie := rec.Result().Cookies()[0]

	// Validation: enabling CrowdSec without API key returns 422.
	rec = doJSON(t, h, http.MethodPut, "/api/v1/admin/network/config", map[string]any{
		"edge_mode":        "proxy",
		"crowdsec_enabled": true,
		"crowdsec_url":     lapi.URL,
	}, adminCookie, "")
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("crowdsec without key status = %d, want 422", rec.Code)
	}

	// Test Connection endpoint succeeds with valid key and fails with wrong key.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/admin/network/crowdsec/test", map[string]any{
		"url":     lapi.URL,
		"api_key": "cs-live-key",
	}, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("crowdsec test status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var testRes struct {
		OK      bool   `json:"ok"`
		Message string `json:"message"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &testRes)
	if !testRes.OK {
		t.Fatalf("expected crowdsec test ok=true, got %+v", testRes)
	}

	// Save CrowdSec enabled with an allowlisted IP and verify hot-reload enforcement.
	rec = doJSON(t, h, http.MethodPut, "/api/v1/admin/network/config", map[string]any{
		"edge_mode":        "local",
		"ip_allowlist":     "198.51.100.5",
		"crowdsec_enabled": true,
		"crowdsec_url":     lapi.URL,
		"crowdsec_api_key": "cs-live-key",
	}, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("save crowdsec config status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var savedCfg config.NetworkConfig
	_ = json.Unmarshal(rec.Body.Bytes(), &savedCfg)
	if !savedCfg.CrowdSecEnabled || !savedCfg.HasCrowdSecAPIKey || savedCfg.CrowdSecAPIKey != "" || savedCfg.RestartRequired {
		t.Fatalf("unexpected saved crowdsec config: %+v", savedCfg)
	}

	// Wait for initial LAPI stream sync.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if cs.Status().Connected && cs.Status().BlockedTotal == 2 {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}

	// Status endpoint reflects connected bouncer with 2 blocked IPs.
	rec = doJSON(t, h, http.MethodGet, "/api/v1/admin/network/crowdsec/status", nil, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("crowdsec status HTTP %d: %s", rec.Code, rec.Body.String())
	}
	var status security.CrowdSecStatus
	_ = json.Unmarshal(rec.Body.Bytes(), &status)
	if !status.Enabled || !status.Connected || status.BlockedTotal != 2 {
		t.Fatalf("unexpected crowdsec status: %+v", status)
	}

	// CrowdSec-banned IP 203.0.113.200 is rejected with 403 at EdgeBanMiddleware.
	reqBlocked := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	reqBlocked.RemoteAddr = "203.0.113.200:44444"
	recBlocked := httptest.NewRecorder()
	h.ServeHTTP(recBlocked, reqBlocked)
	if recBlocked.Code != http.StatusForbidden {
		t.Fatalf("CrowdSec-banned IP status = %d, want 403", recBlocked.Code)
	}

	// Allowlisted IP 198.51.100.5 overrides CrowdSec and still receives 200.
	reqAllowed := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	reqAllowed.RemoteAddr = "198.51.100.5:44444"
	recAllowed := httptest.NewRecorder()
	h.ServeHTTP(recAllowed, reqAllowed)
	if recAllowed.Code != http.StatusOK {
		t.Fatalf("allowlisted IP status = %d, want 200", recAllowed.Code)
	}

	// Test Connection with blank api_key uses the saved key.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/admin/network/crowdsec/test", map[string]any{
		"url": lapi.URL,
	}, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("crowdsec test saved key status = %d", rec.Code)
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &testRes)
	if !testRes.OK {
		t.Fatalf("expected crowdsec test with saved key ok=true, got %+v", testRes)
	}

	// Authenticated admin from a public IP still gets full /healthz details.
	reqAdminHealth := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	reqAdminHealth.RemoteAddr = "198.51.100.5:55555"
	reqAdminHealth.AddCookie(adminCookie)
	recAdminHealth := httptest.NewRecorder()
	h.ServeHTTP(recAdminHealth, reqAdminHealth)
	if recAdminHealth.Code != http.StatusOK {
		t.Fatalf("admin /healthz status = %d", recAdminHealth.Code)
	}
	var adminHealth map[string]any
	_ = json.Unmarshal(recAdminHealth.Body.Bytes(), &adminHealth)
	if adminHealth["version"] == nil || adminHealth["edge_mode"] == nil || adminHealth["uptime_seconds"] == nil {
		t.Fatalf("expected admin /healthz to include operational details, got %v", adminHealth)
	}
}
