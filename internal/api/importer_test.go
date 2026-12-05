package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/importer"
	"github.com/LuneServer/lune/internal/store"
)

type importerMockRoundTripper struct {
	handler http.Handler
}

func (rt importerMockRoundTripper) RoundTrip(req *http.Request) (*http.Response, error) {
	rec := httptest.NewRecorder()
	rt.handler.ServeHTTP(rec, req)
	return rec.Result(), nil
}

func TestImporterEndpointsAuthACLAndRoundTrip(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	// Seed two libraries and items directly in store.
	libA := store.Library{ID: "lib-a", Name: "Public Movies", Kind: "movies", RootPath: t.TempDir()}
	libB := store.Library{ID: "lib-b", Name: "Private Movies", Kind: "movies", RootPath: t.TempDir()}
	if err := db.CreateLibrary(ctx, libA); err != nil {
		t.Fatalf("CreateLibrary A: %v", err)
	}
	if err := db.CreateLibrary(ctx, libB); err != nil {
		t.Fatalf("CreateLibrary B: %v", err)
	}
	y1999, y2021 := 1999, 2021
	if err := db.UpsertMediaItemsBatch(ctx, []store.MediaItem{
		{
			ID:         "m-matrix",
			LibraryID:  libA.ID,
			Kind:       "movie",
			Title:      "The Matrix",
			SortTitle:  "Matrix",
			Year:       &y1999,
			FilePath:   filepath.Join(libA.RootPath, "The Matrix (1999).mkv"),
			DurationMS: 8160000,
			TMDBID:     "603",
			IMDBID:     "tt0133093",
		},
		{
			ID:         "m-private",
			LibraryID:  libB.ID,
			Kind:       "movie",
			Title:      "Private Film",
			SortTitle:  "Private Film",
			Year:       &y2021,
			FilePath:   filepath.Join(libB.RootPath, "Private Film (2021).mkv"),
			DurationMS: 6000000,
			TMDBID:     "77777",
		},
	}); err != nil {
		t.Fatalf("UpsertMediaItemsBatch: %v", err)
	}

	// Mock Plex server (in-memory httptest handler).
	plexHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Plex-Token") != "plex-tok" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"MediaContainer": map[string]any{"friendlyName": "Test Plex", "version": "1.40.0"},
			})
		case "/library/sections":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"MediaContainer": map[string]any{
					"Directory": []map[string]any{{"key": "1", "type": "movie", "title": "Movies"}},
				},
			})
		case "/library/sections/1/all":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"MediaContainer": map[string]any{
					"totalSize": 2,
					"Metadata": []map[string]any{
						{
							"ratingKey": "1", "type": "movie", "title": "The Matrix", "year": 1999,
							"viewCount": 1, "duration": 8160000,
							"Guid": []map[string]string{{"id": "tmdb://603"}},
						},
						{
							"ratingKey": "2", "type": "movie", "title": "Private Film", "year": 2021,
							"viewCount": 1, "duration": 6000000,
							"Guid": []map[string]string{{"id": "tmdb://77777"}},
						},
					},
				},
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	})
	const plexURL = "http://plex.mock.local:32400"

	authSvc := auth.NewService(db, nil)
	impSvc := importer.NewService(db, nil)
	impSvc.SetHTTPClient(&http.Client{Transport: importerMockRoundTripper{handler: plexHandler}})
	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeDev, DataDir: dataDir},
		Store:     db,
		Auth:      authSvc,
		Importer:  impSvc,
		StartedAt: time.Now(),
	})

	// 1. Setup admin user.
	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{
		"username": "admin",
		"password": "orbit-secret-99",
	}, nil, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("setup status = %d: %s", rec.Code, rec.Body.String())
	}
	adminCookie := rec.Result().Cookies()[0]

	// Create restricted member with access only to libA.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/admin/users", map[string]any{
		"username":      "member",
		"password":      "member-secret-99",
		"role":          "member",
		"all_libraries": false,
		"library_ids":   []string{libA.ID},
	}, adminCookie, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create member status = %d: %s", rec.Code, rec.Body.String())
	}
	var createdMember struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &createdMember)

	rec = doJSON(t, h, http.MethodPost, "/api/v1/auth/login", map[string]any{
		"username": "member",
		"password": "member-secret-99",
	}, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("member login status = %d", rec.Code)
	}
	memberCookie := rec.Result().Cookies()[0]

	// 2. Unauthenticated requests rejected with 401.
	for _, tc := range []struct{ method, path string }{
		{http.MethodPost, "/api/v1/users/me/import/test"},
		{http.MethodPost, "/api/v1/users/me/import/watch-state"},
		{http.MethodPost, "/api/v1/admin/users/" + createdMember.ID + "/import/watch-state"},
		{http.MethodGet, "/api/v1/users/me/watch-state/export"},
	} {
		var body any
		if tc.method == http.MethodPost {
			body = map[string]any{"source": "plex", "server_url": plexURL, "token": "plex-tok"}
		}
		r := doJSON(t, h, tc.method, tc.path, body, nil, "")
		if r.Code != http.StatusUnauthorized {
			t.Fatalf("%s %s unauthenticated expected 401, got %d", tc.method, tc.path, r.Code)
		}
	}

	// 3. Test connection endpoint.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/users/me/import/test", map[string]any{
		"source":     "plex",
		"server_url": plexURL,
		"token":      "plex-tok",
	}, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("import/test status = %d: %s", rec.Code, rec.Body.String())
	}
	var testRes importer.TestConnectionResult
	_ = json.Unmarshal(rec.Body.Bytes(), &testRes)
	if !testRes.OK || testRes.ServerName != "Test Plex" {
		t.Fatalf("unexpected test response: %+v", testRes)
	}

	// 4. Admin imports Plex watch state for self (unrestricted: matches both).
	rec = doJSON(t, h, http.MethodPost, "/api/v1/users/me/import/watch-state", map[string]any{
		"source":     "plex",
		"server_url": plexURL,
		"token":      "plex-tok",
	}, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("admin import status = %d: %s", rec.Code, rec.Body.String())
	}
	var adminImport importer.ImportResult
	_ = json.Unmarshal(rec.Body.Bytes(), &adminImport)
	if adminImport.Matched != 2 || adminImport.Applied != 2 {
		t.Fatalf("expected 2 matched/applied for admin, got %+v", adminImport)
	}

	// 5. Export admin's watch state via GET /api/v1/users/me/watch-state/export.
	rec = doJSON(t, h, http.MethodGet, "/api/v1/users/me/watch-state/export", nil, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("export status = %d: %s", rec.Code, rec.Body.String())
	}
	var exportDoc importer.WatchStateExport
	if err := json.Unmarshal(rec.Body.Bytes(), &exportDoc); err != nil {
		t.Fatalf("decode export: %v", err)
	}
	if exportDoc.Version != 1 || len(exportDoc.Items) != 2 {
		t.Fatalf("unexpected export doc: %+v", exportDoc)
	}

	// 6. Member cannot call admin import endpoint (403).
	rec = doJSON(t, h, http.MethodPost, "/api/v1/admin/users/"+createdMember.ID+"/import/watch-state", map[string]any{
		"source": "json",
		"data":   exportDoc,
	}, memberCookie, "")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for non-admin calling admin import, got %d", rec.Code)
	}

	// 7. Admin imports JSON export into restricted member -> ACL scopes to libA only (1 matched, 1 unmatched).
	rec = doJSON(t, h, http.MethodPost, "/api/v1/admin/users/"+createdMember.ID+"/import/watch-state", map[string]any{
		"source": "json",
		"data":   exportDoc,
	}, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("admin target import status = %d: %s", rec.Code, rec.Body.String())
	}
	var memberImport importer.ImportResult
	_ = json.Unmarshal(rec.Body.Bytes(), &memberImport)
	if memberImport.Matched != 1 || memberImport.Unmatched != 1 || memberImport.Applied != 1 {
		t.Fatalf("expected ACL-scoped 1 matched / 1 unmatched, got %+v", memberImport)
	}

	// 8. Member exports their own watch state -> sees only The Matrix.
	rec = doJSON(t, h, http.MethodGet, "/api/v1/users/me/watch-state/export", nil, memberCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("member export status = %d", rec.Code)
	}
	var memberExport importer.WatchStateExport
	_ = json.Unmarshal(rec.Body.Bytes(), &memberExport)
	if len(memberExport.Items) != 1 || memberExport.Items[0].TMDBID != "603" {
		t.Fatalf("unexpected member export: %+v", memberExport)
	}
}
