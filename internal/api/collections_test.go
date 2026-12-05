package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/library"
	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/store"
)

type stubCollectionEnricher struct {
	posterPath string
}

func (e stubCollectionEnricher) EnrichMovie(_ context.Context, _ string, title string, _ *int) (metadata.EnrichedInfo, error) {
	lower := strings.ToLower(title)
	switch {
	case strings.Contains(lower, "fellowship"):
		return metadata.EnrichedInfo{
			Title:  "The Fellowship of the Ring",
			TMDBID: "120",
			Collection: &metadata.TMDBCollection{
				ID:         119,
				Name:       "The Lord of the Rings Collection",
				PosterPath: e.posterPath,
			},
		}, nil
	case strings.Contains(lower, "two towers"):
		return metadata.EnrichedInfo{
			Title:  "The Two Towers",
			TMDBID: "121",
			Collection: &metadata.TMDBCollection{
				ID:         119,
				Name:       "The Lord of the Rings Collection",
				PosterPath: e.posterPath,
			},
		}, nil
	case strings.Contains(lower, "matrix"):
		return metadata.EnrichedInfo{
			Title:  "The Matrix",
			TMDBID: "603",
			Collection: &metadata.TMDBCollection{
				ID:   2344,
				Name: "The Matrix Collection",
			},
		}, nil
	default:
		return metadata.EnrichedInfo{Title: title}, nil
	}
}

func (e stubCollectionEnricher) EnrichEpisode(_ context.Context, _, _ string, _, _ int, _ *int) (metadata.EnrichedInfo, error) {
	return metadata.EnrichedInfo{}, nil
}

func TestCollectionsOffByDefaultToggleAutoTMDBManualCRUDAndACL(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	// Create a cached poster file on disk for the TMDB collection.
	artFile := filepath.Join(dataDir, "artwork", "lotr-col.jpg")
	if err := os.MkdirAll(filepath.Dir(artFile), 0o755); err != nil {
		t.Fatalf("mkdir artwork: %v", err)
	}
	if err := os.WriteFile(artFile, []byte("fake-jpeg-poster"), 0o644); err != nil {
		t.Fatalf("write artwork: %v", err)
	}

	libARoot := t.TempDir()
	libBRoot := t.TempDir()
	_ = os.WriteFile(filepath.Join(libARoot, "Fellowship (2001).mkv"), []byte("f1"), 0o644)
	_ = os.WriteFile(filepath.Join(libBRoot, "Two Towers (2002).mkv"), []byte("f2"), 0o644)

	authSvc := auth.NewService(db, nil)
	libSvc := library.NewService(db, pathAwareProber{}, nil)
	libSvc.SetArtworkDir(filepath.Join(dataDir, "artwork"))
	libSvc.SetEnricher(stubCollectionEnricher{posterPath: artFile})

	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeDev, DataDir: dataDir},
		Store:     db,
		Auth:      authSvc,
		Library:   libSvc,
		StartedAt: time.Now(),
	})

	// Setup admin user.
	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{
		"username": "admin",
		"password": "orbit-secret-99",
	}, nil, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("setup status = %d", rec.Code)
	}
	adminCookie := rec.Result().Cookies()[0]

	// 1. Verify OFF by default on /api/v1/system/info, config endpoint, and collection routes.
	rec = doJSON(t, h, http.MethodGet, "/api/v1/system/info", nil, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("system/info status = %d", rec.Code)
	}
	var sysInfo struct {
		CollectionsEnabled bool `json:"collections_enabled"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &sysInfo)
	if sysInfo.CollectionsEnabled {
		t.Fatal("expected collections_enabled=false by default")
	}

	rec = doJSON(t, h, http.MethodGet, "/api/v1/admin/collections/config", nil, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("get config status = %d", rec.Code)
	}
	var cfgResp store.CollectionsConfig
	_ = json.Unmarshal(rec.Body.Bytes(), &cfgResp)
	if cfgResp.Enabled || !cfgResp.AutoTMDBCollections {
		t.Fatalf("unexpected default collections config: %+v", cfgResp)
	}

	rec = doJSON(t, h, http.MethodGet, "/api/v1/collections", nil, adminCookie, "")
	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 when collections disabled, got %d", rec.Code)
	}
	rec = doJSON(t, h, http.MethodPost, "/api/v1/collections", map[string]any{"name": "Test"}, adminCookie, "")
	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 on create when collections disabled, got %d", rec.Code)
	}

	// Create Lib A & Lib B and scan while Collections are OFF -> no collections created.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/libraries", map[string]any{
		"name": "Lib A", "kind": "movies", "root_path": libARoot,
	}, adminCookie, "")
	var libA LibraryDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &libA)

	rec = doJSON(t, h, http.MethodPost, "/api/v1/libraries", map[string]any{
		"name": "Lib B", "kind": "movies", "root_path": libBRoot,
	}, adminCookie, "")
	var libB LibraryDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &libB)

	_ = doJSON(t, h, http.MethodPost, "/api/v1/libraries/"+libA.ID+"/scan?sync=true", nil, adminCookie, "")
	_ = doJSON(t, h, http.MethodPost, "/api/v1/libraries/"+libB.ID+"/scan?sync=true", nil, adminCookie, "")

	colsInDB, _, err := db.ListCollections(ctx, "", nil, false, 50, 0)
	if err != nil || len(colsInDB) != 0 {
		t.Fatalf("expected 0 collections created while feature OFF, got %d (err=%v)", len(colsInDB), err)
	}

	// Item detail omits collections when disabled.
	rec = doJSON(t, h, http.MethodGet, "/api/v1/items?library_id="+libA.ID, nil, adminCookie, "")
	var libAItems struct {
		Items []MediaItemSummaryDTO `json:"items"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &libAItems)
	itemA := libAItems.Items[0]

	rec = doJSON(t, h, http.MethodGet, "/api/v1/items?library_id="+libB.ID, nil, adminCookie, "")
	var libBItems struct {
		Items []MediaItemSummaryDTO `json:"items"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &libBItems)
	itemB := libBItems.Items[0]

	rec = doJSON(t, h, http.MethodGet, "/api/v1/items/"+itemA.ID, nil, adminCookie, "")
	if strings.Contains(rec.Body.String(), `"collections"`) {
		t.Fatalf("expected collections field omitted when OFF, body=%s", rec.Body.String())
	}

	// 2. Toggle ON and verify /api/v1/system/info + auto-TMDB collection creation via force scan.
	rec = doJSON(t, h, http.MethodPut, "/api/v1/admin/collections/config", map[string]any{
		"enabled": true,
	}, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("enable collections status = %d, body = %s", rec.Code, rec.Body.String())
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &cfgResp)
	if !cfgResp.Enabled || !cfgResp.AutoTMDBCollections {
		t.Fatalf("expected enabled=true & auto_tmdb_collections=true preserved, got %+v", cfgResp)
	}

	rec = doJSON(t, h, http.MethodGet, "/api/v1/system/info", nil, nil, "")
	_ = json.Unmarshal(rec.Body.Bytes(), &sysInfo)
	if !sysInfo.CollectionsEnabled {
		t.Fatal("expected collections_enabled=true after enabling")
	}

	_ = doJSON(t, h, http.MethodPost, "/api/v1/libraries/"+libA.ID+"/scan?sync=true&force=true", nil, adminCookie, "")
	_ = doJSON(t, h, http.MethodPost, "/api/v1/libraries/"+libB.ID+"/scan?sync=true&force=true", nil, adminCookie, "")

	rec = doJSON(t, h, http.MethodGet, "/api/v1/collections", nil, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("list collections status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var listCols struct {
		Collections []CollectionSummaryDTO `json:"collections"`
		Total       int                    `json:"total"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &listCols)
	if listCols.Total != 1 || len(listCols.Collections) != 1 {
		t.Fatalf("expected 1 auto-created TMDB collection, got total=%d len=%d", listCols.Total, len(listCols.Collections))
	}
	lotrCol := listCols.Collections[0]
	if lotrCol.Name != "The Lord of the Rings Collection" || lotrCol.Source != "tmdb" || lotrCol.ItemCount != 2 {
		t.Fatalf("unexpected auto TMDB collection: %+v", lotrCol)
	}
	if lotrCol.TMDBCollectionID == nil || *lotrCol.TMDBCollectionID != 119 {
		t.Fatalf("expected tmdb_collection_id=119, got %v", lotrCol.TMDBCollectionID)
	}

	// Verify collection artwork route serves the poster.
	artReq := httptest.NewRequest(http.MethodGet, "/api/v1/collections/"+lotrCol.ID+"/artwork/poster", nil)
	artReq.AddCookie(adminCookie)
	artRec := httptest.NewRecorder()
	h.ServeHTTP(artRec, artReq)
	if artRec.Code != http.StatusOK || artRec.Body.String() != "fake-jpeg-poster" {
		t.Fatalf("expected 200 artwork, got %d %q", artRec.Code, artRec.Body.String())
	}

	// Verify GET /api/v1/items/{id} includes collections when enabled.
	rec = doJSON(t, h, http.MethodGet, "/api/v1/items/"+itemA.ID, nil, adminCookie, "")
	var itemDetail MediaItemDetailDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &itemDetail)
	if len(itemDetail.Collections) != 1 || itemDetail.Collections[0].ID != lotrCol.ID || itemDetail.Collections[0].ItemCount != 2 {
		t.Fatalf("expected item detail collections to contain LOTR (count=2), got %+v", itemDetail.Collections)
	}

	// 3. Disable auto_tmdb_collections and verify new TMDB movies do NOT auto-create collections.
	rec = doJSON(t, h, http.MethodPut, "/api/v1/admin/collections/config", map[string]any{
		"auto_tmdb_collections": false,
	}, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("disable auto_tmdb status = %d", rec.Code)
	}
	_ = os.WriteFile(filepath.Join(libARoot, "The Matrix (1999).mkv"), []byte("f3"), 0o644)
	_ = doJSON(t, h, http.MethodPost, "/api/v1/libraries/"+libA.ID+"/scan?sync=true", nil, adminCookie, "")
	rec = doJSON(t, h, http.MethodGet, "/api/v1/collections", nil, adminCookie, "")
	_ = json.Unmarshal(rec.Body.Bytes(), &listCols)
	if listCols.Total != 1 {
		t.Fatalf("expected Matrix collection NOT auto-created when auto_tmdb_collections=false, got total=%d", listCols.Total)
	}

	// 4. Manual CRUD (admin) + create a Lib B-only manual collection for ACL testing.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/collections", map[string]any{
		"name":     "Only Lib B",
		"overview": "Restricted collection",
		"item_ids": []string{itemB.ID},
	}, adminCookie, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create manual collection status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var manualCol CollectionDetailDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &manualCol)
	if manualCol.Source != "manual" || manualCol.ItemCount != 1 || len(manualCol.Items) != 1 {
		t.Fatalf("unexpected manual collection: %+v", manualCol)
	}

	// Update manual collection.
	rec = doJSON(t, h, http.MethodPatch, "/api/v1/collections/"+manualCol.ID, map[string]any{
		"name": "Only Lib B Updated",
	}, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("patch collection status = %d", rec.Code)
	}

	// Add itemA, reorder, then remove itemA.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/collections/"+manualCol.ID+"/items", map[string]any{
		"item_ids": []string{itemA.ID},
	}, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("add items status = %d", rec.Code)
	}
	rec = doJSON(t, h, http.MethodPut, "/api/v1/collections/"+manualCol.ID+"/items/order", map[string]any{
		"item_ids": []string{itemA.ID, itemB.ID},
	}, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("reorder items status = %d", rec.Code)
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &manualCol)
	if len(manualCol.Items) != 2 || manualCol.Items[0].ID != itemA.ID || manualCol.Items[1].ID != itemB.ID {
		t.Fatalf("unexpected reordered items: %+v", manualCol.Items)
	}
	rec = doJSON(t, h, http.MethodDelete, "/api/v1/collections/"+manualCol.ID+"/items/"+itemA.ID, nil, adminCookie, "")
	if rec.Code != http.StatusNoContent {
		t.Fatalf("remove item status = %d", rec.Code)
	}

	// 5. Library ACL enforcement: create restricted user with access ONLY to Lib A.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/admin/users", map[string]any{
		"username":      "member",
		"password":      "member-secret-99",
		"role":          "member",
		"all_libraries": false,
		"library_ids":   []string{libA.ID},
	}, adminCookie, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create restricted member status = %d, body = %s", rec.Code, rec.Body.String())
	}
	rec = doJSON(t, h, http.MethodPost, "/api/v1/auth/login", map[string]any{
		"username": "member",
		"password": "member-secret-99",
	}, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("member login status = %d", rec.Code)
	}
	memberCookie := rec.Result().Cookies()[0]

	// Restricted member cannot access admin config or create collections.
	rec = doJSON(t, h, http.MethodGet, "/api/v1/admin/collections/config", nil, memberCookie, "")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for member on config, got %d", rec.Code)
	}
	rec = doJSON(t, h, http.MethodPost, "/api/v1/collections", map[string]any{"name": "Nope"}, memberCookie, "")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for member on create, got %d", rec.Code)
	}

	// Restricted member sees neither "Only Lib B Updated" nor LOTR: only one LOTR film is in a
	// library they can open, and a TMDB collection needs two titles the caller can see.
	rec = doJSON(t, h, http.MethodGet, "/api/v1/collections", nil, memberCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("member list collections status = %d", rec.Code)
	}
	listCols.Collections = nil
	_ = json.Unmarshal(rec.Body.Bytes(), &listCols)
	if listCols.Total != 0 || len(listCols.Collections) != 0 {
		t.Fatalf("unexpected member collections list: %+v", listCols)
	}

	// Restricted member gets ONLY Lib A item in LOTR detail, and 404 on Lib B-only collection.
	rec = doJSON(t, h, http.MethodGet, "/api/v1/collections/"+lotrCol.ID, nil, memberCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("member get LOTR status = %d", rec.Code)
	}
	var memberLotr CollectionDetailDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &memberLotr)
	if len(memberLotr.Items) != 1 || memberLotr.Items[0].ID != itemA.ID {
		t.Fatalf("expected only itemA for member, got %+v", memberLotr.Items)
	}

	rec = doJSON(t, h, http.MethodGet, "/api/v1/collections/"+manualCol.ID, nil, memberCookie, "")
	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for member on forbidden collection, got %d", rec.Code)
	}

	// ...and their item detail does not link to the one-film LOTR collection either.
	rec = doJSON(t, h, http.MethodGet, "/api/v1/items/"+itemA.ID, nil, memberCookie, "")
	itemDetail.Collections = nil
	_ = json.Unmarshal(rec.Body.Bytes(), &itemDetail)
	if len(itemDetail.Collections) != 0 {
		t.Fatalf("expected no collections on member item detail, got %+v", itemDetail.Collections)
	}

	// Delete manual collection as admin.
	rec = doJSON(t, h, http.MethodDelete, "/api/v1/collections/"+manualCol.ID, nil, adminCookie, "")
	if rec.Code != http.StatusNoContent {
		t.Fatalf("delete collection status = %d", rec.Code)
	}

	// 6. Toggle back OFF and verify endpoints & artwork return 404 again.
	rec = doJSON(t, h, http.MethodPut, "/api/v1/admin/collections/config", map[string]any{
		"enabled": false,
	}, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("disable collections status = %d", rec.Code)
	}
	rec = doJSON(t, h, http.MethodGet, "/api/v1/collections", nil, adminCookie, "")
	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 after disabling collections, got %d", rec.Code)
	}
	artReq2 := httptest.NewRequest(http.MethodGet, "/api/v1/collections/"+lotrCol.ID+"/artwork/poster", nil)
	artReq2.AddCookie(adminCookie)
	artRec2 := httptest.NewRecorder()
	h.ServeHTTP(artRec2, artReq2)
	if artRec2.Code != http.StatusNotFound {
		t.Fatalf("expected 404 on collection artwork when disabled, got %d", artRec2.Code)
	}
}
