package api

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/library"
	"github.com/LuneServer/lune/internal/store"
)

func TestUpdateItemMetadataEndpoint(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "Unknown Film (2021).mkv"), []byte("v"), 0o644); err != nil {
		t.Fatal(err)
	}
	authSvc := auth.NewService(db, nil)
	libSvc := library.NewService(db, stubProber{}, nil)
	lib, err := libSvc.CreateLibrary(ctx, "Movies", "movies", root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := libSvc.ScanSync(ctx, lib.ID, false); err != nil {
		t.Fatal(err)
	}
	items, _, _ := libSvc.ListItems(ctx, store.MediaListFilter{LibraryID: lib.ID})
	if len(items) != 1 {
		t.Fatalf("items = %+v", items)
	}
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
	url := "/api/v1/items/" + items[0].ID + "/metadata"

	rec = doJSON(t, h, http.MethodPatch, url, map[string]any{
		"title":  "A Film TMDB Lacks",
		"year":   2021,
		"genres": []string{"Documentary"},
	}, cookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("PATCH status %d, body %s", rec.Code, rec.Body.String())
	}
	var body struct {
		Title        string   `json:"title"`
		SortTitle    string   `json:"sort_title"`
		Genres       []string `json:"genres"`
		LockedFields []string `json:"locked_fields"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &body)
	if body.Title != "A Film TMDB Lacks" || body.SortTitle != "Film TMDB Lacks" || !reflect.DeepEqual(body.Genres, []string{"Documentary"}) ||
		!reflect.DeepEqual(body.LockedFields, []string{"title", "year", "genres"}) {
		t.Fatalf("unexpected body %+v", body)
	}

	rec = doJSON(t, h, http.MethodPatch, url, map[string]any{"locked_fields": []string{"file_path"}}, cookie, "")
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("unknown lock: status %d, body %s", rec.Code, rec.Body.String())
	}

	rec = doJSON(t, h, http.MethodPatch, url, map[string]any{"locked_fields": []string{}}, cookie, "")
	_ = json.Unmarshal(rec.Body.Bytes(), &body)
	if rec.Code != http.StatusOK || body.LockedFields == nil || len(body.LockedFields) != 0 || body.Title != "A Film TMDB Lacks" {
		t.Fatalf("unlock: status %d, body %s", rec.Code, rec.Body.String())
	}

	rec = doJSON(t, h, http.MethodPatch, url, map[string]any{"title": "x"}, nil, "")
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous PATCH status %d", rec.Code)
	}
}

func TestUpdateSeriesMetadataEndpoint(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	root := t.TempDir()
	for _, name := range []string{"Re Zero - S01E01.mkv", "Re Zero - S01E02.mkv", "Frieren - S01E01.mkv"} {
		if err := os.WriteFile(filepath.Join(root, name), []byte(name), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	authSvc := auth.NewService(db, nil)
	libSvc := library.NewService(db, stubProber{}, nil)
	lib, err := libSvc.CreateLibrary(ctx, "Shows", "shows", root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := libSvc.ScanSync(ctx, lib.ID, false); err != nil {
		t.Fatal(err)
	}
	h := NewHandler(Dependencies{
		Config: config.Config{EdgeMode: config.EdgeModeDev}, Store: db, Auth: authSvc, Library: libSvc, StartedAt: time.Now(),
	})
	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{"username": "dan", "password": "orbit-secret-99"}, nil, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("setup status = %d", rec.Code)
	}
	cookie := rec.Result().Cookies()[0]

	rec = doJSON(t, h, http.MethodPatch, "/api/v1/series/metadata", map[string]any{
		"library_id": lib.ID, "title": "Re Zero", "new_title": "Re:ZERO", "tagline": "Return by Death", "studios": []string{"White Fox"},
	}, cookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("PATCH status %d, body %s", rec.Code, rec.Body.String())
	}
	var patched struct {
		Title        string   `json:"title"`
		LockedFields []string `json:"locked_fields"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &patched)
	if patched.Title != "Re:ZERO" || !reflect.DeepEqual(patched.LockedFields, []string{"title", "tagline", "studios"}) {
		t.Fatalf("patch body %+v", patched)
	}

	rec = doJSON(t, h, http.MethodGet, "/api/v1/series/detail?library_id="+lib.ID+"&title=Re%3AZERO", nil, cookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("detail status %d, body %s", rec.Code, rec.Body.String())
	}
	var detail struct {
		Title        string   `json:"title"`
		Tagline      string   `json:"tagline"`
		Studios      []string `json:"studios"`
		EpisodeCount int      `json:"episode_count"`
		LockedFields []string `json:"locked_fields"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &detail)
	if detail.Title != "Re:ZERO" || detail.Tagline != "Return by Death" || !reflect.DeepEqual(detail.Studios, []string{"White Fox"}) ||
		detail.EpisodeCount != 2 || len(detail.LockedFields) != 3 {
		t.Fatalf("detail %+v", detail)
	}

	rec = doJSON(t, h, http.MethodPatch, "/api/v1/series/metadata", map[string]any{
		"library_id": lib.ID, "title": "Re:ZERO", "new_title": "Frieren",
	}, cookie, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("collision status %d, body %s", rec.Code, rec.Body.String())
	}
	rec = doJSON(t, h, http.MethodPatch, "/api/v1/series/metadata", map[string]any{
		"library_id": lib.ID, "title": "Re:ZERO", "new_title": "The Frieren",
	}, cookie, "")
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "too close to the existing series") {
		t.Fatalf("near-duplicate status %d, body %s", rec.Code, rec.Body.String())
	}
	rec = doJSON(t, h, http.MethodGet, "/api/v1/series/detail?library_id="+lib.ID+"&title=Frieren", nil, cookie, "")
	_ = json.Unmarshal(rec.Body.Bytes(), &detail)
	if rec.Code != http.StatusOK || detail.LockedFields == nil || len(detail.LockedFields) != 0 {
		t.Fatalf("unedited series detail: %d %s", rec.Code, rec.Body.String())
	}
}
