package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/store"
	"github.com/LuneServer/lune/internal/tsnode"
)

func TestAdminTailscaleNodeConfigAndStatus(t *testing.T) {
	ctx := context.Background()
	tmpDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(tmpDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	authSvc := auth.NewService(db, nil)
	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeLocal, DataDir: tmpDir},
		Store:     db,
		Auth:      authSvc,
		StartedAt: time.Now(),
	})

	// Setup admin.
	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{
		"username": "admin",
		"password": "admin-password-123",
	}, nil, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("setup status = %d, body = %s", rec.Code, rec.Body.String())
	}
	adminCookie := rec.Result().Cookies()[0]

	// 1. Unauthenticated tailscale status -> 401.
	rec = doJSON(t, h, http.MethodGet, "/api/v1/admin/network/tailscale/status", nil, nil, "")
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauth tailscale status = %d, want 401", rec.Code)
	}

	// 2. Admin tailscale status starts Stopped when disabled.
	rec = doJSON(t, h, http.MethodGet, "/api/v1/admin/network/tailscale/status", nil, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("admin tailscale status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var st tsnode.NodeStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &st); err != nil {
		t.Fatalf("decode status: %v", err)
	}
	if st.Enabled || st.Running || st.BackendState != tsnode.StateStopped {
		t.Fatalf("unexpected initial status: %+v", st)
	}

	// 3. Invalid hostname or control_url rejected with 422.
	rec = doJSON(t, h, http.MethodPut, "/api/v1/admin/network/config", map[string]any{
		"edge_mode":      "tailscale",
		"tsnet_enabled":  false,
		"tsnet_hostname": "bad_host.name",
	}, adminCookie, "")
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("invalid hostname status = %d, want 422", rec.Code)
	}
	rec = doJSON(t, h, http.MethodPut, "/api/v1/admin/network/config", map[string]any{
		"edge_mode":         "tailscale",
		"tsnet_enabled":     false,
		"tsnet_control_url": "ftp://invalid.example.com",
	}, adminCookie, "")
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("invalid control_url status = %d, want 422", rec.Code)
	}

	// 4. Saving tsnet_enabled=true in local mode forces tsnet_enabled=false.
	rec = doJSON(t, h, http.MethodPut, "/api/v1/admin/network/config", map[string]any{
		"edge_mode":      "local",
		"tsnet_enabled":  true,
		"tsnet_hostname": "lune-home",
		"tsnet_auth_key": "tskey-auth-secret-12345",
	}, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("save local with tsnet status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var saved config.NetworkConfig
	if err := json.Unmarshal(rec.Body.Bytes(), &saved); err != nil {
		t.Fatalf("decode saved config: %v", err)
	}
	if saved.TSNetEnabled {
		t.Fatal("expected tsnet_enabled=false when edge_mode == local")
	}
	if saved.TSNetAuthKey != "" || !saved.HasTSNetAuthKey {
		t.Fatalf("expected tsnet_auth_key masked on response, got key=%q has=%v", saved.TSNetAuthKey, saved.HasTSNetAuthKey)
	}
	if saved.TSNetHostname != "lune-home" {
		t.Fatalf("hostname = %q, want lune-home", saved.TSNetHostname)
	}

	// 5. Subsequent PUT with blank tsnet_auth_key preserves the stored key, and tsnet can also be enabled alongside proxy/Airlock for private admin access (over LAN).
	lanReq := httptest.NewRequest(http.MethodPut, "/api/v1/admin/network/config", strings.NewReader(`{"edge_mode":"proxy","public_url":"https://lune.example.com","airlock_enabled":true,"airlock_block_admin":true,"tsnet_enabled":true,"tsnet_hostname":"lune-home"}`))
	lanReq.Header.Set("Content-Type", "application/json")
	lanReq.AddCookie(adminCookie)
	lanReq.RemoteAddr = "127.0.0.1:43210"
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, lanReq)
	if rec.Code != http.StatusOK {
		t.Fatalf("save proxy+airlock+tsnet status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var saved2 config.NetworkConfig
	_ = json.Unmarshal(rec.Body.Bytes(), &saved2)
	if !saved2.TSNetEnabled || !saved2.AirlockEnabled {
		t.Fatalf("expected tsnet_enabled=true alongside proxy+airlock, got %+v", saved2)
	}
	if !saved2.HasTSNetAuthKey {
		t.Fatal("expected stored tsnet_auth_key to be preserved when omitted")
	}
}
