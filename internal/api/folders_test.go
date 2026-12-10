package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/library"
	"github.com/LuneServer/lune/internal/store"
)

func TestMediaFoldersListing(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	mediaRoot := t.TempDir()
	for _, d := range []string{"movies", "Shows/Season 01", "anime", ".hidden", "@eaDir", "#recycle"} {
		if err := os.MkdirAll(filepath.Join(mediaRoot, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	_ = os.WriteFile(filepath.Join(mediaRoot, "readme.txt"), []byte("x"), 0o644)
	outside := t.TempDir()
	if err := os.Symlink(outside, filepath.Join(mediaRoot, "linked")); err != nil {
		t.Fatal(err)
	}

	authSvc := auth.NewService(db, nil)
	libSvc := library.NewService(db, stubProber{}, nil)
	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeDev, MediaDir: mediaRoot},
		Store:     db,
		Auth:      authSvc,
		Library:   libSvc,
		StartedAt: time.Now(),
	})
	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{"username": "dan", "password": "orbit-secret-99"}, nil, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("setup status = %d", rec.Code)
	}
	cookie := rec.Result().Cookies()[0]

	rec = doJSON(t, h, http.MethodPost, "/api/v1/libraries", map[string]any{
		"name":  "Movies",
		"kind":  "movies",
		"paths": []string{filepath.Join(mediaRoot, "movies"), filepath.Join(mediaRoot, "anime")},
	}, cookie, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create library: %d %s", rec.Code, rec.Body.String())
	}

	type listing struct {
		Root       string           `json:"root"`
		RootExists bool             `json:"root_exists"`
		Path       string           `json:"path"`
		Parent     string           `json:"parent"`
		Folders    []MediaFolderDTO `json:"folders"`
	}
	get := func(path string, want int) listing {
		t.Helper()
		u := "/api/v1/admin/media-folders"
		if path != "" {
			u += "?path=" + url.QueryEscape(path)
		}
		rec := doJSON(t, h, http.MethodGet, u, nil, cookie, "")
		if rec.Code != want {
			t.Fatalf("GET %s = %d, want %d: %s", u, rec.Code, want, rec.Body.String())
		}
		var l listing
		_ = json.Unmarshal(rec.Body.Bytes(), &l)
		return l
	}

	top := get("", http.StatusOK)
	if top.Root != mediaRoot || top.Path != mediaRoot || top.Parent != "" || !top.RootExists {
		t.Fatalf("unexpected top listing: %+v", top)
	}
	var names []string
	for _, f := range top.Folders {
		names = append(names, f.Name)
	}
	if got, want := names, []string{"anime", "linked", "movies", "Shows"}; len(got) != len(want) || got[0] != want[0] || got[1] != want[1] || got[2] != want[2] || got[3] != want[3] {
		t.Fatalf("folders = %v, want %v", got, want)
	}
	for _, f := range top.Folders {
		switch f.Name {
		case "movies", "anime":
			if f.LibraryName != "Movies" || f.LibraryID == "" || f.HasChildren {
				t.Fatalf("%s folder (expected marked in use by Movies): %+v", f.Name, f)
			}
		case "Shows":
			if !f.HasChildren || f.LibraryID != "" {
				t.Fatalf("Shows folder: %+v", f)
			}
		}
	}

	shows := get(filepath.Join(mediaRoot, "Shows"), http.StatusOK)
	if shows.Parent != mediaRoot || len(shows.Folders) != 1 || shows.Folders[0].Name != "Season 01" {
		t.Fatalf("Shows listing: %+v", shows)
	}

	get(filepath.Join(mediaRoot, ".."), http.StatusUnprocessableEntity)
	get(filepath.Join(mediaRoot, "Shows", "..", ".."), http.StatusUnprocessableEntity)
	get("relative/path", http.StatusUnprocessableEntity)
	get(filepath.Join(mediaRoot, "missing"), http.StatusNotFound)

	// A media directory that does not exist yet is an empty listing, not an error.
	h2 := NewHandler(Dependencies{
		Config: config.Config{EdgeMode: config.EdgeModeDev, MediaDir: filepath.Join(mediaRoot, "nope")},
		Store:  db, Auth: authSvc, Library: libSvc, StartedAt: time.Now(),
	})
	rec = doJSON(t, h2, http.MethodGet, "/api/v1/admin/media-folders", nil, cookie, "")
	if rec.Code != http.StatusOK || !json.Valid(rec.Body.Bytes()) {
		t.Fatalf("missing root: %d %s", rec.Code, rec.Body.String())
	}
	var missing listing
	_ = json.Unmarshal(rec.Body.Bytes(), &missing)
	if missing.RootExists || len(missing.Folders) != 0 {
		t.Fatalf("missing root listing: %+v", missing)
	}

	// Anonymous requests are refused.
	rec = doJSON(t, h, http.MethodGet, "/api/v1/admin/media-folders", nil, nil, "")
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous = %d", rec.Code)
	}
}
