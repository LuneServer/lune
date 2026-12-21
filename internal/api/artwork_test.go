package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/library"
	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/store"
)

func TestAdminArtworkEndpointsConfigEstimateAndBackfill(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	artDir := filepath.Join(dataDir, "artwork")
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	authSvc := auth.NewService(db, nil)
	libSvc := library.NewService(db, nil, nil)
	libSvc.SetArtworkDir(artDir)
	t.Cleanup(func() { libSvc.CancelBackdropBackfill() })

	lib := store.Library{ID: "lib-movies", Name: "Movies", Kind: "movies", RootPath: filepath.Join(dataDir, "movies")}
	if err := db.CreateLibrary(ctx, lib); err != nil {
		t.Fatal(err)
	}
	w1280 := filepath.Join(artDir, "tmdb", "w1280", "in", "InterstellarBG.jpg")
	if err := db.UpsertMediaItem(ctx, store.MediaItem{
		ID:           "m1",
		LibraryID:    lib.ID,
		Kind:         "movie",
		Title:        "Interstellar",
		SortTitle:    "Interstellar",
		FilePath:     "/movies/Interstellar.mkv",
		BackdropPath: w1280,
	}); err != nil {
		t.Fatal(err)
	}

	handler := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeDev, DataDir: dataDir},
		Store:     db,
		Auth:      authSvc,
		Library:   libSvc,
		StartedAt: time.Now(),
	})

	setupRec := doJSON(t, handler, http.MethodPost, "/api/v1/setup", map[string]any{
		"username": "admin",
		"password": "SuperSecret123!",
	}, nil, "")
	if setupRec.Code != http.StatusCreated {
		t.Fatalf("setup status = %d body=%s", setupRec.Code, setupRec.Body.String())
	}
	adminCookie := setupRec.Result().Cookies()[0]

	createMemberRec := doJSON(t, handler, http.MethodPost, "/api/v1/admin/users", map[string]any{
		"username": "member",
		"password": "SuperSecret123!",
		"role":     "member",
	}, adminCookie, "")
	if createMemberRec.Code != http.StatusCreated {
		t.Fatalf("create member = %d body=%s", createMemberRec.Code, createMemberRec.Body.String())
	}
	loginMemberRec := doJSON(t, handler, http.MethodPost, "/api/v1/auth/login", map[string]any{
		"username": "member",
		"password": "SuperSecret123!",
	}, nil, "")
	if loginMemberRec.Code != http.StatusOK {
		t.Fatalf("member login = %d body=%s", loginMemberRec.Code, loginMemberRec.Body.String())
	}
	memberCookie := loginMemberRec.Result().Cookies()[0]

	// 1. Auth enforcement: member gets 403, unauth gets 401.
	if rec := doJSON(t, handler, http.MethodGet, "/api/v1/admin/artwork", nil, nil, ""); rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauth GET /admin/artwork = %d, want 401", rec.Code)
	}
	if rec := doJSON(t, handler, http.MethodGet, "/api/v1/admin/artwork", nil, memberCookie, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("member GET /admin/artwork = %d, want 403", rec.Code)
	}

	// 2. Default state: off, TMDB unconfigured, 1 remaining title with non-zero estimate range.
	rec := doJSON(t, handler, http.MethodGet, "/api/v1/admin/artwork", nil, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /admin/artwork = %d body=%s", rec.Code, rec.Body.String())
	}
	var st library.ArtworkStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &st); err != nil {
		t.Fatalf("decode ArtworkStatus: %v", err)
	}
	if st.Config.FullResBackdrops || st.TMDBConfigured || st.Estimate.TotalTitles != 1 || st.Estimate.RemainingTitles != 1 || st.Estimate.EstimatedMinBytes <= 0 {
		t.Fatalf("unexpected initial ArtworkStatus: %+v", st)
	}

	// 3. Starting backfill without TMDB configured returns 422 gracefully.
	if rec := doJSON(t, handler, http.MethodPost, "/api/v1/admin/artwork/backfill", nil, adminCookie, ""); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("POST /admin/artwork/backfill without TMDB = %d, want 422 body=%s", rec.Code, rec.Body.String())
	}

	// 4. Enable setting via PUT and verify persistence.
	rec = doJSON(t, handler, http.MethodPut, "/api/v1/admin/artwork/config", map[string]any{"full_res_backdrops": true}, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT /admin/artwork/config = %d body=%s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &st); err != nil {
		t.Fatal(err)
	}
	if !st.Config.FullResBackdrops {
		t.Fatalf("expected full_res_backdrops=true after PUT, got %+v", st)
	}

	// 5. Attach mock TMDB client and trigger backfill.
	tmdbSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/original/InterstellarBG.jpg" {
			_, _ = w.Write([]byte("full-res-backdrop-bytes"))
			return
		}
		http.NotFound(w, r)
	}))
	defer tmdbSrv.Close()
	tmdbClient := metadata.NewTMDBClient("test-key", tmdbSrv.URL, dataDir)
	// Point image downloads to the mock server using a custom test helper via transport.
	libSvc.SetEnricher(&testTMDBArtProxy{client: tmdbClient, baseURL: tmdbSrv.URL, artDir: artDir})

	rec = doJSON(t, handler, http.MethodPost, "/api/v1/admin/artwork/backfill", nil, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /admin/artwork/backfill = %d body=%s", rec.Code, rec.Body.String())
	}

	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		rec = doJSON(t, handler, http.MethodGet, "/api/v1/admin/artwork", nil, adminCookie, "")
		if err := json.Unmarshal(rec.Body.Bytes(), &st); err != nil {
			t.Fatal(err)
		}
		if !st.Backfill.Running {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if st.Backfill.Running || st.Backfill.Downloaded != 1 || st.Estimate.RemainingTitles != 0 || st.Estimate.DownloadedTitles != 1 {
		t.Fatalf("expected completed backfill with 0 remaining, got %+v", st)
	}
}

func TestAdminArtworkBackfillAuditEventsNoDuplicates(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	artDir := filepath.Join(dataDir, "artwork")
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	authSvc := auth.NewService(db, nil)
	libSvc := library.NewService(db, nil, nil)
	libSvc.SetArtworkDir(artDir)
	t.Cleanup(func() { libSvc.CancelBackdropBackfill() })

	lib := store.Library{ID: "lib-audit", Name: "Movies", Kind: "movies", RootPath: filepath.Join(dataDir, "movies")}
	if err := db.CreateLibrary(ctx, lib); err != nil {
		t.Fatal(err)
	}
	if err := db.UpsertMediaItem(ctx, store.MediaItem{
		ID:           "m1",
		LibraryID:    lib.ID,
		Kind:         "movie",
		Title:        "Arrival",
		SortTitle:    "Arrival",
		FilePath:     "/movies/Arrival.mkv",
		BackdropPath: filepath.Join(artDir, "tmdb", "w1280", "ar", "ArrivalBG.jpg"),
	}); err != nil {
		t.Fatal(err)
	}

	entered := make(chan struct{}, 1)
	libSvc.SetEnricher(&blockingTMDBArtProxy{entered: entered})

	handler := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeDev, DataDir: dataDir},
		Store:     db,
		Auth:      authSvc,
		Library:   libSvc,
		StartedAt: time.Now(),
	})

	setupRec := doJSON(t, handler, http.MethodPost, "/api/v1/setup", map[string]any{
		"username": "admin",
		"password": "SuperSecret123!",
	}, nil, "")
	if setupRec.Code != http.StatusCreated {
		t.Fatalf("setup status = %d body=%s", setupRec.Code, setupRec.Body.String())
	}
	adminCookie := setupRec.Result().Cookies()[0]

	// Cancel before anything is running -> 0 cancel audit events.
	if rec := doJSON(t, handler, http.MethodPost, "/api/v1/admin/artwork/backfill/cancel", nil, adminCookie, ""); rec.Code != http.StatusOK {
		t.Fatalf("POST cancel before start = %d body=%s", rec.Code, rec.Body.String())
	}

	// Start twice while running -> only 1 started audit event.
	if rec := doJSON(t, handler, http.MethodPost, "/api/v1/admin/artwork/backfill", nil, adminCookie, ""); rec.Code != http.StatusOK {
		t.Fatalf("POST start 1 = %d body=%s", rec.Code, rec.Body.String())
	}
	<-entered
	if rec := doJSON(t, handler, http.MethodPost, "/api/v1/admin/artwork/backfill", nil, adminCookie, ""); rec.Code != http.StatusOK {
		t.Fatalf("POST start 2 = %d body=%s", rec.Code, rec.Body.String())
	}

	// Cancel twice while running -> only 1 canceled audit event.
	if rec := doJSON(t, handler, http.MethodPost, "/api/v1/admin/artwork/backfill/cancel", nil, adminCookie, ""); rec.Code != http.StatusOK {
		t.Fatalf("POST cancel 1 = %d body=%s", rec.Code, rec.Body.String())
	}
	if rec := doJSON(t, handler, http.MethodPost, "/api/v1/admin/artwork/backfill/cancel", nil, adminCookie, ""); rec.Code != http.StatusOK {
		t.Fatalf("POST cancel 2 = %d body=%s", rec.Code, rec.Body.String())
	}

	events, err := db.ListAuditEvents(ctx, 50)
	if err != nil {
		t.Fatalf("ListAuditEvents: %v", err)
	}
	var startedCount, canceledCount int
	for _, ev := range events {
		switch ev.EventType {
		case "admin.backdrop_backfill_started":
			startedCount++
		case "admin.backdrop_backfill_canceled":
			canceledCount++
		}
	}
	if startedCount != 1 || canceledCount != 1 {
		t.Fatalf("audit counts = (started=%d, canceled=%d), want (1, 1)", startedCount, canceledCount)
	}
}

type blockingTMDBArtProxy struct {
	entered chan struct{}
}

func (p *blockingTMDBArtProxy) EnrichMovie(context.Context, string, string, *int) (metadata.EnrichedInfo, error) {
	return metadata.EnrichedInfo{}, nil
}
func (p *blockingTMDBArtProxy) EnrichEpisode(context.Context, string, string, int, int, *int) (metadata.EnrichedInfo, error) {
	return metadata.EnrichedInfo{}, nil
}
func (p *blockingTMDBArtProxy) EnsureArtwork(ctx context.Context, _ string) (string, error) {
	select {
	case p.entered <- struct{}{}:
	default:
	}
	<-ctx.Done()
	return "", ctx.Err()
}

type testTMDBArtProxy struct {
	client  *metadata.TMDBClient
	baseURL string
	artDir  string
}

func (p *testTMDBArtProxy) EnrichMovie(ctx context.Context, id, title string, year *int) (metadata.EnrichedInfo, error) {
	return p.client.EnrichMovie(ctx, id, title, year)
}
func (p *testTMDBArtProxy) EnrichEpisode(ctx context.Context, id, series string, s, e int, year *int) (metadata.EnrichedInfo, error) {
	return p.client.EnrichEpisode(ctx, id, series, s, e, year)
}
func (p *testTMDBArtProxy) SetFullResBackdrops(enabled bool) {
	p.client.SetFullResBackdrops(enabled)
}
func (p *testTMDBArtProxy) EnsureArtwork(_ context.Context, localPath string) (string, error) {
	resp, err := http.Get(p.baseURL + "/original/" + filepath.Base(localPath))
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", metadata.ErrArtworkNotFound
	}
	if err := os.MkdirAll(filepath.Dir(localPath), 0o755); err != nil {
		return "", err
	}
	if err := os.WriteFile(localPath, []byte("full-res-backdrop-bytes"), 0o644); err != nil {
		return "", err
	}
	return localPath, nil
}
