package api

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/library"
	"github.com/LuneServer/lune/internal/store"
)

func TestTitleLetterIndex(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()
	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeDev, DataDir: dataDir},
		Store:     db,
		Auth:      auth.NewService(db, nil),
		Library:   library.NewService(db, stubProber{}, nil),
		StartedAt: time.Now(),
	})
	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{"username": "dan", "password": "orbit-secret-99"}, nil, "")
	cookie := rec.Result().Cookies()[0]

	scan := func(name, kind string, files ...string) string {
		root := t.TempDir()
		for _, f := range files {
			path := filepath.Join(root, f)
			_ = os.MkdirAll(filepath.Dir(path), 0o755)
			if err := os.WriteFile(path, []byte(f), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		rec := doJSON(t, h, http.MethodPost, "/api/v1/libraries", map[string]any{"name": name, "kind": kind, "root_path": root}, cookie, "")
		var lib LibraryDTO
		_ = json.Unmarshal(rec.Body.Bytes(), &lib)
		doJSON(t, h, http.MethodPost, "/api/v1/libraries/"+lib.ID+"/scan?sync=true", nil, cookie, "")
		return lib.ID
	}
	films := scan("Movies", "movies", "Alien (1979).mp4", "The Matrix (1999).mp4", "Memento (2000).mp4", "Élan (2021).mp4")
	shows := scan("TV", "shows", "The Bear/Season 01/The.Bear.S01E01.mp4", "Andor/Season 01/Andor.S01E01.mp4")

	get := func(path string) (string, []TitleLetterDTO) {
		t.Helper()
		rec := doJSON(t, h, http.MethodGet, path, nil, cookie, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: status %d: %s", path, rec.Code, rec.Body.String())
		}
		var out struct {
			Letters []TitleLetterDTO `json:"letters"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return rec.Body.String(), out.Letters
	}
	same := func(got []TitleLetterDTO, want ...TitleLetterDTO) bool {
		if len(got) != len(want) {
			return false
		}
		for i := range got {
			if got[i] != want[i] {
				return false
			}
		}
		return true
	}

	// Clients that don't ask see the response they always have.
	for _, path := range []string{"/api/v1/items?library_id=" + films, "/api/v1/series?library_id=" + shows} {
		if body, _ := get(path); strings.Contains(body, `"letters"`) {
			t.Fatalf("%s returned letters unasked: %s", path, body)
		}
	}

	// The index covers the whole list, not the page.
	_, letters := get("/api/v1/items?library_id=" + films + "&sort=title&limit=1&letters=true")
	if !same(letters, TitleLetterDTO{"A", 0, 1}, TitleLetterDTO{"M", 1, 2}, TitleLetterDTO{"other", 3, 1}) {
		t.Fatalf("film letters = %+v", letters)
	}
	if _, letters = get("/api/v1/items?library_id=" + films + "&sort=recent&letters=true"); letters != nil {
		t.Fatalf("letters for a list not sorted by title: %+v", letters)
	}
	// Series keep their article when sorted.
	if _, letters = get("/api/v1/series?library_id=" + shows + "&sort=title&letters=true"); !same(letters, TitleLetterDTO{"A", 0, 1}, TitleLetterDTO{"T", 1, 1}) {
		t.Fatalf("series letters = %+v", letters)
	}
}
