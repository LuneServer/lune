package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/library"
	"github.com/LuneServer/lune/internal/store"
	"github.com/LuneServer/lune/internal/stream"
)

// TestRemoteQualityDetectionThroughMiddleware drives the real handler stack with different peer
// addresses and X-Forwarded-For headers to check that playback sessions are flagged LAN or remote
// from the same client IP the rest of the server resolves (trusted proxies honoured, spoofed XFF
// from untrusted peers ignored).
func TestRemoteQualityDetectionThroughMiddleware(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	mediaRoot := t.TempDir()
	if err := os.WriteFile(filepath.Join(mediaRoot, "Arrival (2016).mp4"), []byte("fake"), 0o644); err != nil {
		t.Fatalf("WriteFile: %v", err)
	}
	streamSvc, err := stream.NewService(ctx, db, dataDir, nil)
	if err != nil {
		t.Fatalf("stream.NewService: %v", err)
	}
	defer streamSvc.Shutdown()
	h := NewHandler(Dependencies{
		Config: config.Config{
			EdgeMode:       config.EdgeModeDev,
			DataDir:        dataDir,
			TrustedProxies: []netip.Prefix{netip.MustParsePrefix("10.9.0.0/16")},
		},
		Store:     db,
		Auth:      auth.NewService(db, nil),
		Library:   library.NewService(db, stubProber{}, nil),
		Stream:    streamSvc,
		StartedAt: time.Now(),
	})

	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{"username": "dan", "password": "orbit-secret-99"}, nil, "")
	cookie := rec.Result().Cookies()[0]
	rec = doJSON(t, h, http.MethodPost, "/api/v1/libraries", map[string]any{"name": "Movies", "kind": "movies", "root_path": mediaRoot}, cookie, "")
	var lib LibraryDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &lib)
	doJSON(t, h, http.MethodPost, "/api/v1/libraries/"+lib.ID+"/scan?sync=true", nil, cookie, "")
	rec = doJSON(t, h, http.MethodGet, "/api/v1/items", nil, cookie, "")
	var items struct {
		Items []MediaItemSummaryDTO `json:"items"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &items)
	if len(items.Items) != 1 {
		t.Fatalf("expected 1 item, got %d", len(items.Items))
	}
	itemID := items.Items[0].ID

	send := func(method, path string, body any, peer, xff string) *httptest.ResponseRecorder {
		t.Helper()
		var buf bytes.Buffer
		if body != nil {
			_ = json.NewEncoder(&buf).Encode(body)
		}
		req := httptest.NewRequest(method, path, &buf)
		req.RemoteAddr = peer
		if xff != "" {
			req.Header.Set("X-Forwarded-For", xff)
		}
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		req.AddCookie(cookie)
		out := httptest.NewRecorder()
		h.ServeHTTP(out, req)
		return out
	}

	cases := []struct {
		name, peer, xff string
		remote          bool
	}{
		{"LAN peer", "192.168.1.40:5000", "", false},
		{"loopback", "127.0.0.1:5000", "", false},
		{"public peer", "203.0.113.9:5000", "", true},
		{"tailscale peer", "100.88.1.2:5000", "", true},
		{"untrusted peer spoofing a LAN XFF", "203.0.113.9:5000", "192.168.1.40", true},
		{"trusted proxy forwarding a public client", "10.9.0.2:5000", "203.0.113.9", true},
		{"trusted proxy forwarding a LAN client", "10.9.0.2:5000", "192.168.1.40", false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			probe := send(http.MethodGet, "/api/v1/playback/probe", nil, c.peer, c.xff)
			if probe.Code != http.StatusOK {
				t.Fatalf("probe status = %d", probe.Code)
			}
			wantNet, wantLen := "lan", 0
			if c.remote {
				wantNet, wantLen = "remote", probeBytes
			}
			if got := probe.Header().Get("X-Lune-Network"); got != wantNet {
				t.Fatalf("X-Lune-Network = %q, want %q", got, wantNet)
			}
			if got := probe.Header().Get("Cache-Control"); got != "no-store, no-transform" {
				t.Fatalf("probe Cache-Control = %q, want no-store, no-transform", got)
			}
			if probe.Body.Len() != wantLen {
				t.Fatalf("probe body = %d bytes, want %d", probe.Body.Len(), wantLen)
			}
			if got := probe.Header().Get("Content-Encoding"); got != "" {
				t.Fatalf("probe must not be compressed, got Content-Encoding %q", got)
			}

			rec := send(http.MethodPost, "/api/v1/items/"+itemID+"/playback", map[string]any{"client_name": "Lune Web " + c.name}, c.peer, c.xff)
			if rec.Code != http.StatusOK {
				t.Fatalf("negotiate status = %d, body = %s", rec.Code, rec.Body.String())
			}
			var plan stream.PlaybackPlan
			_ = json.Unmarshal(rec.Body.Bytes(), &plan)
			if plan.Remote != c.remote {
				t.Fatalf("plan.remote = %v, want %v", plan.Remote, c.remote)
			}
			// Defaults (no cap, budget off) leave playback untouched.
			if plan.Mode != "direct" || plan.LimitBitrate != 0 || plan.LimitedBy != "" {
				t.Fatalf("default plan mode %q limit %d by %q; want direct, unlimited", plan.Mode, plan.LimitBitrate, plan.LimitedBy)
			}

			streams := send(http.MethodGet, "/api/v1/admin/streams", nil, "127.0.0.1:5000", "")
			var resp struct {
				Streams []stream.ActiveStream `json:"streams"`
			}
			_ = json.Unmarshal(streams.Body.Bytes(), &resp)
			found := false
			for _, st := range resp.Streams {
				if st.SessionID == plan.SessionID {
					found = true
					if st.Remote != c.remote {
						t.Fatalf("active stream remote = %v, want %v", st.Remote, c.remote)
					}
				}
			}
			if !found {
				t.Fatalf("session %s missing from admin streams", plan.SessionID)
			}
		})
	}

	// Unauthenticated probes are refused.
	anon := httptest.NewRecorder()
	anonReq := httptest.NewRequest(http.MethodGet, "/api/v1/playback/probe", nil)
	anonReq.RemoteAddr = "203.0.113.9:5000"
	h.ServeHTTP(anon, anonReq)
	if anon.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous probe status = %d, want 401", anon.Code)
	}
}

func TestAdminRemoteQualitySettingsRoundTrip(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()
	streamSvc, err := stream.NewService(ctx, db, dataDir, nil)
	if err != nil {
		t.Fatalf("stream.NewService: %v", err)
	}
	defer streamSvc.Shutdown()
	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeDev, DataDir: dataDir},
		Store:     db,
		Auth:      auth.NewService(db, nil),
		Library:   library.NewService(db, stubProber{}, nil),
		Stream:    streamSvc,
		StartedAt: time.Now(),
	})
	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{"username": "dan", "password": "orbit-secret-99"}, nil, "")
	cookie := rec.Result().Cookies()[0]

	rec = doJSON(t, h, http.MethodPost, "/api/v1/admin/users", map[string]any{"username": "gran", "password": "gran-secret-99"}, cookie, "")
	var created AdminUserDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &created)
	if created.RemoteMaxBitrate != 0 {
		t.Fatalf("new users must default to no remote cap, got %d", created.RemoteMaxBitrate)
	}
	rec = doJSON(t, h, http.MethodPatch, "/api/v1/admin/users/"+created.ID, map[string]any{"remote_max_bitrate": 8_000_000}, cookie, "")
	var updated AdminUserDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &updated)
	if rec.Code != http.StatusOK || updated.RemoteMaxBitrate != 8_000_000 {
		t.Fatalf("PATCH remote cap status %d value %d; want 200 and 8000000 (%s)", rec.Code, updated.RemoteMaxBitrate, rec.Body.String())
	}
	if rec = doJSON(t, h, http.MethodPatch, "/api/v1/admin/users/"+created.ID, map[string]any{"remote_max_bitrate": -5}, cookie, ""); rec.Code < 400 {
		t.Fatalf("negative remote cap accepted (status %d)", rec.Code)
	}

	rec = doJSON(t, h, http.MethodGet, "/api/v1/admin/streaming/config", nil, cookie, "")
	var cfg stream.StreamingConfig
	_ = json.Unmarshal(rec.Body.Bytes(), &cfg)
	if !cfg.TranscodingEnabled || cfg.RemoteBudgetMbps != 0 {
		t.Fatalf("defaults: transcoding %v budget %d; want on, off", cfg.TranscodingEnabled, cfg.RemoteBudgetMbps)
	}
	rec = doJSON(t, h, http.MethodPut, "/api/v1/admin/streaming/config", map[string]any{"remote_budget_mbps": 30, "transcoding_enabled": false}, cookie, "")
	_ = json.Unmarshal(rec.Body.Bytes(), &cfg)
	if rec.Code != http.StatusOK || cfg.TranscodingEnabled || cfg.RemoteBudgetMbps != 30 {
		t.Fatalf("PUT streaming config status %d transcoding %v budget %d (%s)", rec.Code, cfg.TranscodingEnabled, cfg.RemoteBudgetMbps, rec.Body.String())
	}
	// Omitted fields keep their values.
	rec = doJSON(t, h, http.MethodPut, "/api/v1/admin/streaming/config", map[string]any{"max_user_transcodes": 2}, cookie, "")
	_ = json.Unmarshal(rec.Body.Bytes(), &cfg)
	if cfg.TranscodingEnabled || cfg.RemoteBudgetMbps != 30 {
		t.Fatalf("omitted fields changed: transcoding %v budget %d", cfg.TranscodingEnabled, cfg.RemoteBudgetMbps)
	}
	rec = doJSON(t, h, http.MethodGet, "/api/v1/admin/streams", nil, cookie, "")
	var streams struct {
		TranscodingEnabled bool `json:"transcoding_enabled"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &streams)
	if streams.TranscodingEnabled {
		t.Fatalf("admin streams should report transcoding off")
	}
}
