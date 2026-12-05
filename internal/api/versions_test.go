package api

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/library"
	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/store"
)

type pathAwareProber struct{}

func (pathAwareProber) Probe(_ context.Context, path string) (metadata.ProbeResult, error) {
	if strings.Contains(path, "2160p") {
		return metadata.ProbeResult{
			Container:     "mkv",
			DurationMS:    7000000,
			Bitrate:       24500000,
			VideoCodec:    "hevc",
			VideoWidth:    3840,
			VideoHeight:   2160,
			VideoHDR:      "hdr10",
			AudioCodec:    "eac3",
			AudioChannels: 6,
		}, nil
	}
	return metadata.ProbeResult{
		Container:     "mkv",
		DurationMS:    7000000,
		Bitrate:       10000000,
		VideoCodec:    "h264",
		VideoWidth:    1920,
		VideoHeight:   1080,
		AudioCodec:    "aac",
		AudioChannels: 2,
	}, nil
}

func TestMultiVersionsAndEditionsAPI(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	mediaRoot := t.TempDir()
	// Versions group by TMDB/IMDb ID only, so the folder carries the TMDB tag.
	brDir := filepath.Join(mediaRoot, "Blade Runner (1982) {tmdb-78}")
	incDir := filepath.Join(mediaRoot, "Inception (2010)")
	_ = os.MkdirAll(brDir, 0o755)
	_ = os.MkdirAll(incDir, 0o755)

	_ = os.WriteFile(filepath.Join(brDir, "Blade Runner (1982) {edition-Final Cut} 2160p.mkv"), []byte("4k-final-cut"), 0o644)
	_ = os.WriteFile(filepath.Join(brDir, "Blade Runner (1982) [Director's Cut] 1080p.mkv"), []byte("1080p-dc"), 0o644)
	_ = os.WriteFile(filepath.Join(incDir, "Inception (2010) 1080p.mkv"), []byte("1080p-inc"), 0o644)

	authSvc := auth.NewService(db, nil)
	libSvc := library.NewService(db, pathAwareProber{}, nil)

	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeDev},
		Store:     db,
		Auth:      authSvc,
		Library:   libSvc,
		StartedAt: time.Now(),
	})

	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{
		"username": "dan",
		"password": "orbit-secret-99",
	}, nil, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("setup status = %d", rec.Code)
	}
	cookie := rec.Result().Cookies()[0]

	rec = doJSON(t, h, http.MethodPost, "/api/v1/libraries", map[string]any{
		"name":      "Movies",
		"kind":      "movies",
		"root_path": mediaRoot,
	}, cookie, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create library status = %d", rec.Code)
	}
	var libResp LibraryDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &libResp)

	rec = doJSON(t, h, http.MethodPost, "/api/v1/libraries/"+libResp.ID+"/scan?sync=true", nil, cookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("scan status = %d, body = %s", rec.Code, rec.Body.String())
	}

	// 1. GET /api/v1/items deduplicates Blade Runner into 1 row with version_count=2.
	rec = doJSON(t, h, http.MethodGet, "/api/v1/items?library_id="+libResp.ID, nil, cookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("list items status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var listResp struct {
		Items []MediaItemSummaryDTO `json:"items"`
		Total int                   `json:"total"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &listResp)
	if listResp.Total != 2 || len(listResp.Items) != 2 {
		t.Fatalf("expected 2 deduplicated items, got total=%d len=%d", listResp.Total, len(listResp.Items))
	}

	br := listResp.Items[0]
	if br.Title != "Blade Runner" || br.VersionCount != 2 || br.Edition != "Final Cut" {
		t.Fatalf("unexpected Blade Runner summary: %+v", br)
	}
	if br.VersionLabel != "4K HDR10 · HEVC · 24.5 Mbps" {
		t.Fatalf("Blade Runner version_label = %q, want %q", br.VersionLabel, "4K HDR10 · HEVC · 24.5 Mbps")
	}

	inc := listResp.Items[1]
	if inc.Title != "Inception" || inc.VersionCount != 1 || inc.VersionLabel != "1080p · H.264 · 10.0 Mbps" {
		t.Fatalf("unexpected Inception summary: %+v", inc)
	}

	// 2. GET /api/v1/items/{id} returns full versions list for Blade Runner.
	rec = doJSON(t, h, http.MethodGet, "/api/v1/items/"+br.ID, nil, cookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("get item status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var detail MediaItemDetailDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &detail)
	if len(detail.Versions) != 2 || detail.VersionCount != 2 {
		t.Fatalf("expected 2 versions on detail, got len=%d count=%d", len(detail.Versions), detail.VersionCount)
	}
	if detail.Versions[0].Edition != "Director's Cut" || detail.Versions[1].Edition != "Final Cut" {
		t.Fatalf("unexpected versions order: %+v", detail.Versions)
	}

	// 3. PATCH /api/v1/items/{id}/metadata edits and locks edition; refresh preserves it.
	rec = doJSON(t, h, http.MethodPatch, "/api/v1/items/"+br.ID+"/metadata", map[string]any{
		"edition": "Workprint",
	}, cookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("patch metadata status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var patched MediaItemDetailDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &patched)
	if patched.Edition != "Workprint" || !slices.Contains(patched.LockedFields, "edition") {
		t.Fatalf("expected locked Workprint edition, got edition=%q locks=%v", patched.Edition, patched.LockedFields)
	}

	rec = doJSON(t, h, http.MethodPost, "/api/v1/items/"+br.ID+"/refresh", map[string]any{}, cookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("refresh status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var refreshed MediaItemDetailDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &refreshed)
	if refreshed.Edition != "Workprint" {
		t.Fatalf("expected Workprint edition to survive refresh, got %q", refreshed.Edition)
	}
}
