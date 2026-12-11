package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/library"
	"github.com/LuneServer/lune/internal/notifications"
	"github.com/LuneServer/lune/internal/store"
)

func doAPIKeyRequest(t *testing.T, h http.Handler, method, target, headerName, headerVal string, body any, cookie *http.Cookie) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatalf("encode body: %v", err)
		}
	}
	req := httptest.NewRequest(method, target, &buf)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if headerName != "" {
		req.Header.Set(headerName, headerVal)
	}
	if cookie != nil {
		req.AddCookie(cookie)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestScopedAPIKeysAndTargetedScanWithWebhookNotification(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	mediaRoot := t.TempDir()
	duneDir := filepath.Join(mediaRoot, "Dune (2021)")
	arrivalDir := filepath.Join(mediaRoot, "Arrival (2016)")
	_ = os.MkdirAll(duneDir, 0o755)
	_ = os.MkdirAll(arrivalDir, 0o755)
	_ = os.WriteFile(filepath.Join(duneDir, "Dune (2021).mkv"), []byte("dune"), 0o644)
	_ = os.WriteFile(filepath.Join(arrivalDir, "Arrival (2016).mkv"), []byte("arrival"), 0o644)

	authSvc := auth.NewService(db, nil)
	libSvc := library.NewService(db, stubProber{}, nil)
	notifSvc := notifications.NewService(ctx, db, notifications.Options{})
	notifSvc.SetRetryBackoff(10 * time.Millisecond)

	h := NewHandler(Dependencies{
		Config:        config.Config{EdgeMode: config.EdgeModeDev},
		Store:         db,
		Auth:          authSvc,
		Library:       libSvc,
		Notifications: notifSvc,
		StartedAt:     time.Now(),
	})

	// 1. Setup admin.
	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{
		"username": "admin",
		"password": "admin-password-123",
	}, nil, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("setup status = %d: %s", rec.Code, rec.Body.String())
	}
	adminCookie := rec.Result().Cookies()[0]

	// 2. Create library.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/libraries", map[string]any{
		"name":      "Movies",
		"kind":      "movies",
		"root_path": mediaRoot,
	}, adminCookie, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create library status = %d: %s", rec.Code, rec.Body.String())
	}
	var libResp LibraryDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &libResp)

	// 3. Configure a signed webhook notification channel for media.added.
	webhookReceived := make(chan struct {
		event string
		sig   string
		ts    string
		body  []byte
	}, 4)
	hookSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		webhookReceived <- struct {
			event string
			sig   string
			ts    string
			body  []byte
		}{
			event: r.Header.Get("X-Lune-Event"),
			sig:   r.Header.Get("X-Lune-Signature-256"),
			ts:    r.Header.Get("X-Lune-Timestamp"),
			body:  b,
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer hookSrv.Close()

	webhookSecret := "whsec_test_integration_secret"
	rec = doJSON(t, h, http.MethodPost, "/api/v1/admin/notifications", map[string]any{
		"name":     "Radarr Hook",
		"provider": "webhook",
		"enabled":  true,
		"events":   []string{"media.added"},
		"config": map[string]any{
			"url":    hookSrv.URL + "/events",
			"secret": webhookSecret,
		},
	}, adminCookie, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create notification channel = %d: %s", rec.Code, rec.Body.String())
	}
	var createdCh notifications.Channel
	_ = json.Unmarshal(rec.Body.Bytes(), &createdCh)
	if createdCh.Config.Secret != "" || !createdCh.Config.HasSecret {
		t.Fatalf("expected secret masked in create response: %+v", createdCh.Config)
	}

	// Test notification channel synchronously.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/admin/notifications/"+createdCh.ID+"/test", nil, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("test notification status = %d: %s", rec.Code, rec.Body.String())
	}
	select {
	case got := <-webhookReceived:
		if got.event != "test" {
			t.Fatalf("expected test webhook event, got %q", got.event)
		}
		ts, _ := strconv.ParseInt(got.ts, 10, 64)
		if got.sig != notifications.SignWebhookPayload(webhookSecret, ts, got.body) {
			t.Fatalf("webhook test signature mismatch")
		}
	case <-time.After(3 * time.Second):
		t.Fatalf("timed out waiting for test webhook")
	}

	// 4. Create a scoped API key with ONLY library:scan.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/admin/api-keys", map[string]any{
		"name":   "Radarr Scanner",
		"scopes": []string{auth.ScopeLibraryScan},
	}, adminCookie, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create api key status = %d: %s", rec.Code, rec.Body.String())
	}
	var keyResp struct {
		APIKey APIKeyDTO `json:"api_key"`
		Key    string    `json:"key"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &keyResp)
	if keyResp.Key == "" || keyResp.APIKey.Status != "active" {
		t.Fatalf("unexpected api key response: %+v", keyResp)
	}

	// 5. Verify scope enforcement: library:scan key MUST NOT access admin users, API keys, or delete libraries.
	for _, tc := range []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/api/v1/admin/users"},
		{http.MethodGet, "/api/v1/admin/api-keys"},
		{http.MethodPost, "/api/v1/admin/api-keys"},
		{http.MethodDelete, "/api/v1/libraries/" + libResp.ID},
		{http.MethodGet, "/api/v1/admin/streams"},
	} {
		rec = doAPIKeyRequest(t, h, tc.method, tc.path, "X-Api-Key", keyResp.Key, nil, nil)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("%s %s with library:scan key = %d, want 403 (body=%s)", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}

	// Invalid X-Api-Key must NOT silently fall back to an accompanying admin session cookie.
	rec = doAPIKeyRequest(t, h, http.MethodGet, "/api/v1/admin/users", "X-Api-Key", "lune_k_invalid_key", nil, adminCookie)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("invalid X-Api-Key with admin cookie = %d, want 401", rec.Code)
	}

	// 6. Trigger targeted path scan using X-Api-Key for ONLY Dune (2021).
	scanURL := "/api/v1/libraries/" + libResp.ID + "/scan?sync=true&path=" + url.QueryEscape("Dune (2021)")
	rec = doAPIKeyRequest(t, h, http.MethodPost, scanURL, "X-Api-Key", keyResp.Key, nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("targeted scan via X-Api-Key status = %d: %s", rec.Code, rec.Body.String())
	}
	var scanStatus library.ScanStatus
	_ = json.Unmarshal(rec.Body.Bytes(), &scanStatus)
	if scanStatus.Added != 1 || scanStatus.TargetPath != duneDir {
		t.Fatalf("unexpected targeted scan status: %+v", scanStatus)
	}

	// 7. Verify media.added webhook fired asynchronously for Dune (2021).
	select {
	case got := <-webhookReceived:
		if got.event != "media.added" {
			t.Fatalf("expected media.added webhook event, got %q", got.event)
		}
		ts, _ := strconv.ParseInt(got.ts, 10, 64)
		if got.sig != notifications.SignWebhookPayload(webhookSecret, ts, got.body) {
			t.Fatalf("media.added webhook signature mismatch")
		}
		var payload map[string]any
		_ = json.Unmarshal(got.body, &payload)
		if payload["event"] != "media.added" {
			t.Fatalf("unexpected webhook payload: %v", payload)
		}
	case <-time.After(3 * time.Second):
		t.Fatalf("timed out waiting for media.added webhook")
	}

	// 8. Verify Authorization: Bearer lune_k_... also works for scan status.
	rec = doAPIKeyRequest(t, h, http.MethodGet, "/api/v1/libraries/"+libResp.ID+"/scan", "Authorization", "Bearer "+keyResp.Key, nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET scan status via Bearer api key = %d: %s", rec.Code, rec.Body.String())
	}

	// 9. Verify path traversal via targeted scan returns 422.
	badScanURL := "/api/v1/libraries/" + libResp.ID + "/scan?sync=true&path=" + url.QueryEscape("../outside")
	rec = doAPIKeyRequest(t, h, http.MethodPost, badScanURL, "X-Api-Key", keyResp.Key, nil, nil)
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("path traversal scan status = %d, want 422", rec.Code)
	}

	// 10. Revoke API key and verify immediate rejection.
	rec = doJSON(t, h, http.MethodDelete, "/api/v1/admin/api-keys/"+keyResp.APIKey.ID, nil, adminCookie, "")
	if rec.Code != http.StatusNoContent {
		t.Fatalf("revoke api key status = %d", rec.Code)
	}
	rec = doAPIKeyRequest(t, h, http.MethodGet, "/api/v1/libraries", "X-Api-Key", keyResp.Key, nil, nil)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("revoked api key status = %d, want 401", rec.Code)
	}
}

func TestStatusReadAPIKeyScope(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeDev},
		Store:     db,
		Auth:      auth.NewService(db, nil),
		StartedAt: time.Now(),
	})

	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{
		"username": "admin",
		"password": "admin-password-123",
	}, nil, "")
	adminCookie := rec.Result().Cookies()[0]

	rec = doJSON(t, h, http.MethodPost, "/api/v1/admin/api-keys", map[string]any{
		"name":   "Homepage Dashboard",
		"scopes": []string{auth.ScopeStatusRead},
	}, adminCookie, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status key = %d: %s", rec.Code, rec.Body.String())
	}
	var keyResp struct {
		Key string `json:"key"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &keyResp)

	// Allowed: healthz, admin/streams, libraries, requests
	for _, p := range []string{"/healthz", "/api/v1/admin/streams", "/api/v1/libraries", "/api/v1/requests"} {
		rec = doAPIKeyRequest(t, h, http.MethodGet, p, "X-Api-Key", keyResp.Key, nil, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET %s with status:read key = %d, want 200", p, rec.Code)
		}
	}

	// Denied: admin audit, admin users, post requests
	for _, tc := range []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/api/v1/admin/audit"},
		{http.MethodGet, "/api/v1/admin/users"},
		{http.MethodPost, "/api/v1/libraries/abc/scan"},
	} {
		rec = doAPIKeyRequest(t, h, tc.method, tc.path, "X-Api-Key", keyResp.Key, nil, nil)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("%s %s with status:read key = %d, want 403", tc.method, tc.path, rec.Code)
		}
	}
}

func TestAdminReadAPIKeyBlocksSensitiveEndpoints(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeDev},
		Store:     db,
		Auth:      auth.NewService(db, nil),
		StartedAt: time.Now(),
	})

	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{
		"username": "admin",
		"password": "admin-password-123",
	}, nil, "")
	adminCookie := rec.Result().Cookies()[0]

	rec = doJSON(t, h, http.MethodPost, "/api/v1/admin/api-keys", map[string]any{
		"name":   "Read-Only Ops",
		"scopes": []string{auth.ScopeAdminRead},
	}, adminCookie, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create admin:read key = %d: %s", rec.Code, rec.Body.String())
	}
	var keyResp struct {
		Key string `json:"key"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &keyResp)

	// Allowed read-only telemetry endpoints
	for _, p := range []string{"/api/v1/admin/audit", "/api/v1/admin/users", "/api/v1/admin/streams", "/api/v1/admin/maintenance"} {
		rec = doAPIKeyRequest(t, h, http.MethodGet, p, "X-Api-Key", keyResp.Key, nil, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET %s with admin:read key = %d, want 200", p, rec.Code)
		}
	}

	// Sensitive admin GET endpoints MUST remain forbidden to admin:read keys
	for _, p := range []string{
		"/api/v1/admin/maintenance/backups/lune-backup.db/download",
		"/api/v1/admin/api-keys",
		"/api/v1/admin/notifications",
		"/api/v1/admin/media-folders",
		"/api/v1/admin/users/some-id/sessions",
		"/api/v1/admin/../admin/api-keys",
	} {
		rec = doAPIKeyRequest(t, h, http.MethodGet, p, "X-Api-Key", keyResp.Key, nil, nil)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("GET %s with admin:read key = %d, want 403", p, rec.Code)
		}
	}
}
