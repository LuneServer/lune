package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/events"
	"github.com/LuneServer/lune/internal/library"
	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/store"
)

type stubProber struct{}

func (stubProber) Probe(_ context.Context, _ string) (metadata.ProbeResult, error) {
	return metadata.ProbeResult{
		Container:     "mkv",
		DurationMS:    7200000,
		Bitrate:       24800000,
		VideoCodec:    "hevc",
		VideoWidth:    3840,
		VideoHeight:   2160,
		VideoHDR:      "hdr10",
		AudioCodec:    "eac3",
		AudioChannels: 6,
		Streams: []metadata.StreamInfo{
			{Index: 0, Type: "video", Codec: "hevc", Width: 3840, Height: 2160, HDR: "hdr10", Default: true},
			{Index: 1, Type: "audio", Codec: "eac3", Channels: 6, Language: "eng", Default: true},
		},
	}, nil
}

func TestLibraryScanBrowseAndIncrementalPrune(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	mediaRoot := t.TempDir()
	movieDir := filepath.Join(mediaRoot, "Interstellar (2014)")
	_ = os.MkdirAll(movieDir, 0o755)
	movieFile := filepath.Join(movieDir, "Interstellar (2014) 2160p.mkv")
	_ = os.WriteFile(movieFile, []byte("fake-mkv-payload"), 0o644)
	_ = os.WriteFile(filepath.Join(movieDir, "poster.jpg"), []byte("fake-jpeg-bytes"), 0o644)
	// Sample file must be ignored by scanner.
	_ = os.WriteFile(filepath.Join(movieDir, "Interstellar-sample.mkv"), []byte("sample"), 0o644)

	authSvc := auth.NewService(db, nil)
	libSvc := library.NewService(db, stubProber{}, nil)

	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeDev},
		Store:     db,
		Auth:      authSvc,
		Library:   libSvc,
		StartedAt: time.Now(),
	})

	// Setup admin & obtain session cookie.
	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{
		"username": "dan",
		"password": "orbit-secret-99",
	}, nil, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("setup status = %d", rec.Code)
	}
	cookie := rec.Result().Cookies()[0]

	// 1. Register library.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/libraries", map[string]any{
		"name":      "Movies",
		"kind":      "movies",
		"root_path": mediaRoot,
	}, cookie, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create library status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var libResp LibraryDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &libResp)

	// 2. Run sync scan.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/libraries/"+libResp.ID+"/scan?sync=true", nil, cookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("scan status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var scanRes library.ScanStatus
	_ = json.Unmarshal(rec.Body.Bytes(), &scanRes)
	if scanRes.Added != 1 || scanRes.Scanned != 1 || scanRes.Errors != 0 {
		t.Fatalf("unexpected first scan stats: %+v", scanRes)
	}

	// 3. Second scan with unchanged file skips cleanly.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/libraries/"+libResp.ID+"/scan?sync=true", nil, cookie, "")
	_ = json.Unmarshal(rec.Body.Bytes(), &scanRes)
	if scanRes.Skipped != 1 || scanRes.Added != 0 || scanRes.Updated != 0 {
		t.Fatalf("expected unchanged file to be skipped, got %+v", scanRes)
	}

	// 4. Browse & inspect item detail + poster artwork.
	rec = doJSON(t, h, http.MethodGet, "/api/v1/items?q=interstellar", nil, cookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("list items status = %d", rec.Code)
	}
	var listResp struct {
		Items []MediaItemSummaryDTO `json:"items"`
		Total int                   `json:"total"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &listResp)
	if listResp.Total != 1 || listResp.Items[0].Title != "Interstellar" || listResp.Items[0].VideoHDR != "hdr10" {
		t.Fatalf("unexpected items response: %+v", listResp)
	}

	itemID := listResp.Items[0].ID
	rec = doJSON(t, h, http.MethodGet, "/api/v1/items/"+itemID, nil, cookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("get item detail status = %d", rec.Code)
	}
	var detail MediaItemDetailDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &detail)
	if len(detail.Streams) != 2 || detail.PosterURL == "" {
		t.Fatalf("unexpected item detail: %+v", detail)
	}

	rec = doJSON(t, h, http.MethodGet, detail.PosterURL, nil, cookie, "")
	if rec.Code != http.StatusOK || rec.Body.String() != "fake-jpeg-bytes" {
		t.Fatalf("poster fetch status=%d body=%q", rec.Code, rec.Body.String())
	}

	// 5. Removing file from disk prunes it on the next scan.
	_ = os.Remove(movieFile)
	rec = doJSON(t, h, http.MethodPost, "/api/v1/libraries/"+libResp.ID+"/scan?sync=true", nil, cookie, "")
	_ = json.Unmarshal(rec.Body.Bytes(), &scanRes)
	if scanRes.Removed != 1 {
		t.Fatalf("expected 1 pruned item, got %+v", scanRes)
	}
}

type stubLazyArtEnricher struct {
	fn func(ctx context.Context, localPath string) (string, error)
}

func (stubLazyArtEnricher) EnrichMovie(context.Context, string, string, *int) (metadata.EnrichedInfo, error) {
	return metadata.EnrichedInfo{}, nil
}

func (stubLazyArtEnricher) EnrichEpisode(context.Context, string, string, int, int, *int) (metadata.EnrichedInfo, error) {
	return metadata.EnrichedInfo{}, nil
}

func (s stubLazyArtEnricher) EnsureArtwork(ctx context.Context, localPath string) (string, error) {
	return s.fn(ctx, localPath)
}

func TestItemArtworkLazyResolutionAndStatusMapping(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	mediaRoot := t.TempDir()
	movieFile := filepath.Join(mediaRoot, "Interstellar (2014).mkv")
	_ = os.WriteFile(movieFile, []byte("fake-mkv-payload"), 0o644)

	authSvc := auth.NewService(db, nil)
	libSvc := library.NewService(db, stubProber{}, nil)
	libSvc.SetArtworkDir(filepath.Join(dataDir, "artwork"))

	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeDev, DataDir: dataDir},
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
		t.Fatalf("scan status = %d", rec.Code)
	}

	items, _, err := db.ListMediaItems(ctx, store.MediaListFilter{LibraryID: libResp.ID, Limit: 10})
	if err != nil || len(items) != 1 {
		t.Fatalf("ListMediaItems: len=%d err=%v", len(items), err)
	}
	item := items[0]
	lazyBackdrop := filepath.Join(dataDir, "artwork", "tmdb", "w1280", "in", "InterstellarBG.jpg")
	item.BackdropPath = lazyBackdrop
	if err := db.UpsertMediaItem(ctx, item); err != nil {
		t.Fatalf("UpsertMediaItem: %v", err)
	}

	artURL := "/api/v1/items/" + item.ID + "/artwork/backdrop"

	// 1. Not-found maps to 404.
	libSvc.SetEnricher(stubLazyArtEnricher{fn: func(context.Context, string) (string, error) {
		return "", metadata.ErrArtworkNotFound
	}})
	if r := doJSON(t, h, http.MethodGet, artURL, nil, cookie, ""); r.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for ErrArtworkNotFound, got %d", r.Code)
	}

	// 2. Transient upstream error maps to 503 with Cache-Control: no-store.
	libSvc.SetEnricher(stubLazyArtEnricher{fn: func(context.Context, string) (string, error) {
		return "", errors.New("upstream 503")
	}})
	if r := doJSON(t, h, http.MethodGet, artURL, nil, cookie, ""); r.Code != http.StatusServiceUnavailable || r.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("expected 503 + no-store, got %d (%q)", r.Code, r.Header().Get("Cache-Control"))
	}

	// 3. Upstream timeout maps to 504 with Cache-Control: no-store.
	libSvc.SetEnricher(stubLazyArtEnricher{fn: func(context.Context, string) (string, error) {
		return "", context.DeadlineExceeded
	}})
	if r := doJSON(t, h, http.MethodGet, artURL, nil, cookie, ""); r.Code != http.StatusGatewayTimeout || r.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("expected 504 + no-store, got %d (%q)", r.Code, r.Header().Get("Cache-Control"))
	}

	// 4. Successful lazy materialization serves the file with private cache header.
	libSvc.SetEnricher(stubLazyArtEnricher{fn: func(_ context.Context, p string) (string, error) {
		if err := os.MkdirAll(filepath.Dir(p), 0o750); err != nil {
			return "", err
		}
		if err := os.WriteFile(p, []byte("lazy-backdrop-bytes"), 0o644); err != nil {
			return "", err
		}
		return p, nil
	}})
	if r := doJSON(t, h, http.MethodGet, artURL, nil, cookie, ""); r.Code != http.StatusOK || r.Body.String() != "lazy-backdrop-bytes" || r.Header().Get("Cache-Control") != "private, max-age=86400" {
		t.Fatalf("expected 200 lazy backdrop, got status=%d cc=%q body=%q", r.Code, r.Header().Get("Cache-Control"), r.Body.String())
	}

	// 4b. Requesting w=2560 on a w1280 backdrop serves fallback immediately with no-store
	// while materializing tmdb/original in the background; the next view gets private max-age.
	upgraded := make(chan struct{})
	libSvc.SetEnricher(stubLazyArtEnricher{fn: func(_ context.Context, p string) (string, error) {
		if err := os.MkdirAll(filepath.Dir(p), 0o750); err != nil {
			return "", err
		}
		if err := os.WriteFile(p, []byte("original-backdrop-bytes"), 0o644); err != nil {
			return "", err
		}
		close(upgraded)
		return p, nil
	}})
	if r := doJSON(t, h, http.MethodGet, artURL+"?w=2560", nil, cookie, ""); r.Code != http.StatusOK || r.Body.String() != "lazy-backdrop-bytes" || r.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("expected immediate w1280 fallback with no-store, got status=%d cc=%q body=%q", r.Code, r.Header().Get("Cache-Control"), r.Body.String())
	}
	<-upgraded
	if r := doJSON(t, h, http.MethodGet, artURL+"?w=2560", nil, cookie, ""); r.Code != http.StatusOK || r.Body.String() != "original-backdrop-bytes" || r.Header().Get("Cache-Control") != "private, max-age=86400" {
		t.Fatalf("expected upgraded backdrop with 24h cache on second view, got status=%d cc=%q body=%q", r.Code, r.Header().Get("Cache-Control"), r.Body.String())
	}

	// 5. Directory path must not be served as artwork.
	item.BackdropPath = dataDir
	if err := db.UpsertMediaItem(ctx, item); err != nil {
		t.Fatalf("UpsertMediaItem dir: %v", err)
	}
	libSvc.SetEnricher(nil)
	if r := doJSON(t, h, http.MethodGet, artURL, nil, cookie, ""); r.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for directory artwork path, got %d", r.Code)
	}
}

func TestMultiRootAndPatchLibraryAPI(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	root1 := t.TempDir()
	root2 := t.TempDir()
	root3 := t.TempDir()
	nestedIn1 := filepath.Join(root1, "nested")
	_ = os.MkdirAll(filepath.Join(root1, "Extras"), 0o755)
	_ = os.MkdirAll(nestedIn1, 0o755)
	_ = os.WriteFile(filepath.Join(root1, "Dune (2021).mkv"), []byte("a"), 0o644)
	_ = os.WriteFile(filepath.Join(root1, "Extras", "Bonus.mkv"), []byte("b"), 0o644)
	_ = os.WriteFile(filepath.Join(root2, "Arrival (2016).mkv"), []byte("c"), 0o644)
	_ = os.WriteFile(filepath.Join(root3, "Blade Runner 2049 (2017).mkv"), []byte("d"), 0o644)

	authSvc := auth.NewService(db, nil)
	libSvc := library.NewService(db, stubProber{}, nil)
	hub := events.NewHub(ctx)
	defer hub.Close()

	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeDev},
		Store:     db,
		Auth:      authSvc,
		Library:   libSvc,
		Events:    hub,
		StartedAt: time.Now(),
	})

	// Setup admin.
	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{
		"username": "admin",
		"password": "orbit-secret-99",
	}, nil, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("setup status = %d", rec.Code)
	}
	adminCookie := rec.Result().Cookies()[0]

	// Create a non-admin member to check auth and DTO redaction.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/admin/users", map[string]any{
		"username":      "member1",
		"display_name":  "Member One",
		"password":      "member-secret-99",
		"role":          "member",
		"all_libraries": true,
	}, adminCookie, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create member status = %d body=%s", rec.Code, rec.Body.String())
	}
	rec = doJSON(t, h, http.MethodPost, "/api/v1/auth/login", map[string]any{
		"username":    "member1",
		"password":    "member-secret-99",
		"client_kind": "web",
	}, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("member login status = %d", rec.Code)
	}
	memberCookie := rec.Result().Cookies()[0]

	// 1. Backward-compatible create with root_path only returns paths:[root3] and ignore_patterns:[].
	rec = doJSON(t, h, http.MethodPost, "/api/v1/libraries", map[string]any{
		"name":      "Classic Movies",
		"kind":      "movies",
		"root_path": root3,
	}, adminCookie, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("legacy create status = %d body=%s", rec.Code, rec.Body.String())
	}
	var legacyLib LibraryDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &legacyLib)
	if legacyLib.RootPath != root3 || len(legacyLib.Paths) != 1 || legacyLib.Paths[0] != root3 || legacyLib.IgnorePatterns == nil || len(legacyLib.IgnorePatterns) != 0 {
		t.Fatalf("unexpected legacy lib DTO: %+v (raw=%s)", legacyLib, rec.Body.String())
	}

	// 2. Multi-root create with paths + ignore_patterns.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/libraries", map[string]any{
		"name":            "Movies",
		"kind":            "movies",
		"paths":           []string{root1, root2},
		"ignore_patterns": []string{"Extras/"},
	}, adminCookie, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("multi-root create status = %d body=%s", rec.Code, rec.Body.String())
	}
	var libResp LibraryDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &libResp)
	if libResp.RootPath != root1 || len(libResp.Paths) != 2 || libResp.Paths[1] != root2 || len(libResp.IgnorePatterns) != 1 || libResp.IgnorePatterns[0] != "Extras/" {
		t.Fatalf("unexpected multi-root DTO: %+v", libResp)
	}

	// Scan indexes both roots and ignores Extras/.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/libraries/"+libResp.ID+"/scan?sync=true", nil, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("scan status = %d body=%s", rec.Code, rec.Body.String())
	}
	var scanRes library.ScanStatus
	_ = json.Unmarshal(rec.Body.Bytes(), &scanRes)
	if scanRes.Added != 2 || scanRes.Errors != 0 {
		t.Fatalf("expected 2 items across 2 roots (ignoring Extras/), got %+v", scanRes)
	}

	// 3. Non-admin GET /api/v1/libraries hides paths and returns empty arrays.
	rec = doJSON(t, h, http.MethodGet, "/api/v1/libraries", nil, memberCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("member list libraries = %d", rec.Code)
	}
	var memberList struct {
		Libraries []LibraryDTO `json:"libraries"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &memberList)
	for _, l := range memberList.Libraries {
		if l.RootPath != "" || l.Paths == nil || len(l.Paths) != 0 || l.IgnorePatterns == nil || len(l.IgnorePatterns) != 0 {
			t.Fatalf("non-admin library leaked paths/ignores: %+v", l)
		}
	}

	// 4. PATCH /api/v1/libraries/{id}: auth checks.
	if r := doJSON(t, h, http.MethodPatch, "/api/v1/libraries/"+libResp.ID, map[string]any{"name": "Nope"}, nil, ""); r.Code != http.StatusUnauthorized {
		t.Fatalf("unauth patch = %d, want 401", r.Code)
	}
	if r := doJSON(t, h, http.MethodPatch, "/api/v1/libraries/"+libResp.ID, map[string]any{"name": "Nope"}, memberCookie, ""); r.Code != http.StatusForbidden {
		t.Fatalf("member patch = %d, want 403", r.Code)
	}

	// 5. PATCH validation errors: nested roots (422), duplicate root from other library (409), empty paths (422).
	if r := doJSON(t, h, http.MethodPatch, "/api/v1/libraries/"+libResp.ID, map[string]any{
		"paths": []string{root1, nestedIn1},
	}, adminCookie, ""); r.Code != http.StatusUnprocessableEntity {
		t.Fatalf("nested patch = %d, want 422 (%s)", r.Code, r.Body.String())
	}
	if r := doJSON(t, h, http.MethodPatch, "/api/v1/libraries/"+libResp.ID, map[string]any{
		"paths": []string{root1, root3},
	}, adminCookie, ""); r.Code != http.StatusConflict {
		t.Fatalf("conflict patch = %d, want 409 (%s)", r.Code, r.Body.String())
	}
	if r := doJSON(t, h, http.MethodPatch, "/api/v1/libraries/"+libResp.ID, map[string]any{
		"paths": []string{},
	}, adminCookie, ""); r.Code != http.StatusUnprocessableEntity {
		t.Fatalf("empty paths patch = %d, want 422 (%s)", r.Code, r.Body.String())
	}

	// 6. Successful PATCH emits library.updated SSE event and audit event.
	sub := hub.Subscribe("admin-sub")
	defer sub.Close()

	rec = doJSON(t, h, http.MethodPatch, "/api/v1/libraries/"+libResp.ID, map[string]any{
		"name":            "4K & HD Movies",
		"paths":           []string{root2, root1},
		"ignore_patterns": []string{"Extras/", "*.sample.mkv"},
	}, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("patch status = %d body=%s", rec.Code, rec.Body.String())
	}
	var updatedDTO LibraryDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &updatedDTO)
	if updatedDTO.Name != "4K & HD Movies" || updatedDTO.RootPath != root2 || len(updatedDTO.Paths) != 2 || updatedDTO.Paths[0] != root2 || updatedDTO.Paths[1] != root1 || len(updatedDTO.IgnorePatterns) != 2 {
		t.Fatalf("unexpected patched DTO: %+v", updatedDTO)
	}

	select {
	case ev := <-sub.Events():
		if ev.Type != events.TypeLibraryUpdated || ev.LibraryID != libResp.ID {
			t.Fatalf("unexpected SSE event: %+v", ev)
		}
	case <-time.After(time.Second):
		t.Fatal("expected library.updated SSE event")
	}

	auditEvents, err := db.ListAuditEvents(ctx, 20)
	if err != nil {
		t.Fatalf("ListAuditEvents: %v", err)
	}
	foundAudit := false
	for _, ae := range auditEvents {
		if ae.EventType == "admin.library_updated" {
			foundAudit = true
			break
		}
	}
	if !foundAudit {
		t.Fatalf("expected admin.library_updated audit event in %+v", auditEvents)
	}
}
