package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/store"
)

func TestSystemEndpointsAndOpenAPI(t *testing.T) {
	t.Setenv("LUNE_ENABLE_API_DOCS", "true")
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeDev},
		Store:     db,
		StartedAt: time.Now().Add(-5 * time.Second),
	})

	// 1. /healthz from unauthenticated public IP (192.0.2.1 default in httptest) omits version/edge_mode/uptime.
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("/healthz status = %d, want 200", rec.Code)
	}
	if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatal("expected security headers middleware to set X-Content-Type-Options")
	}
	var health map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &health); err != nil {
		t.Fatalf("decode /healthz: %v", err)
	}
	if health["status"] != "ok" || health["database_ok"] != true {
		t.Fatalf("unexpected /healthz body: %v", health)
	}
	for _, hidden := range []string{"version", "edge_mode", "uptime_seconds"} {
		if _, present := health[hidden]; present {
			t.Fatalf("expected public /healthz to omit %q, got %v", hidden, health)
		}
	}

	// /healthz from loopback includes full operational metadata.
	localReq := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	localReq.RemoteAddr = "127.0.0.1:54321"
	localRec := httptest.NewRecorder()
	h.ServeHTTP(localRec, localReq)
	if localRec.Code != http.StatusOK {
		t.Fatalf("local /healthz status = %d, want 200", localRec.Code)
	}
	var localHealth map[string]any
	if err := json.Unmarshal(localRec.Body.Bytes(), &localHealth); err != nil {
		t.Fatalf("decode local /healthz: %v", err)
	}
	if localHealth["edge_mode"] == nil || localHealth["version"] == nil || localHealth["uptime_seconds"] == nil {
		t.Fatalf("expected local /healthz to include version/edge_mode/uptime_seconds, got %v", localHealth)
	}

	// 2. /api/v1/system/info
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/system/info", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("/api/v1/system/info status = %d, want 200", rec.Code)
	}
	var info map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &info); err != nil {
		t.Fatalf("decode /api/v1/system/info: %v", err)
	}
	if info["brand"] != "Lune" || info["setup_required"] != true {
		t.Fatalf("unexpected system info: %v", info)
	}

	// 3. /openapi.json
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/openapi.json", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("/openapi.json status = %d, want 200", rec.Code)
	}
	var spec map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &spec); err != nil {
		t.Fatalf("decode /openapi.json: %v", err)
	}
	if spec["openapi"] == nil {
		t.Fatalf("expected OpenAPI version field in spec")
	}
	// Discover results reuse the library's ExternalRatingsDTO schema.
	schemas, _ := spec["components"].(map[string]any)["schemas"].(map[string]any)
	discoverItem, _ := schemas["AnnotatedDiscoverItem"].(map[string]any)
	props, _ := discoverItem["properties"].(map[string]any)
	er, _ := props["external_ratings"].(map[string]any)
	if er["$ref"] != "#/components/schemas/ExternalRatingsDTO" {
		t.Fatalf("AnnotatedDiscoverItem.external_ratings = %v, want ExternalRatingsDTO ref", er)
	}
}
