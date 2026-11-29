package api

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/png"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"net/url"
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

// bigPNG is a valid PNG over 1 MiB (noise does not compress), to prove uploads get the larger
// body limit.
func bigPNG(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 700, 600))
	rng := rand.New(rand.NewSource(1))
	rng.Read(img.Pix)
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	if buf.Len() <= 1<<20 {
		t.Fatalf("test image only %d bytes", buf.Len())
	}
	return buf.Bytes()
}

func TestImageEndpoints(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	root := t.TempDir()
	for _, n := range []string{"Re Zero - S01E01.mkv", "Re Zero - S01E02.mkv"} {
		if err := os.WriteFile(filepath.Join(root, n), []byte(n), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	authSvc := auth.NewService(db, nil)
	libSvc := library.NewService(db, stubProber{}, nil)
	libSvc.SetArtworkDir(filepath.Join(dataDir, "artwork"))
	lib, err := libSvc.CreateLibrary(ctx, "Shows", "shows", root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := libSvc.ScanSync(ctx, lib.ID, false); err != nil {
		t.Fatal(err)
	}
	items, _, _ := libSvc.ListItems(ctx, store.MediaListFilter{LibraryID: lib.ID})
	itemID := items[0].ID
	h := NewHandler(Dependencies{
		Config: config.Config{EdgeMode: config.EdgeModeDev, DataDir: dataDir}, Store: db, Auth: authSvc, Library: libSvc, StartedAt: time.Now(),
	})
	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{"username": "dan", "password": "orbit-secret-99"}, nil, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("setup %d", rec.Code)
	}
	cookie := rec.Result().Cookies()[0]
	upload := func(path string, body []byte) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPut, path, bytes.NewReader(body))
		req.RemoteAddr = "198.51.100.77:55555"
		req.Header.Set("Content-Type", "image/png")
		req.AddCookie(cookie)
		rr := httptest.NewRecorder()
		h.ServeHTTP(rr, req)
		return rr
	}
	img := bigPNG(t)

	// Item: upload a >1 MiB poster, then fetch it from the versioned URL.
	rec = upload("/api/v1/items/"+itemID+"/images/poster/upload", img)
	if rec.Code != http.StatusOK {
		t.Fatalf("item upload %d: %s", rec.Code, rec.Body.String())
	}
	var detail struct {
		PosterURL    string   `json:"poster_url"`
		LockedFields []string `json:"locked_fields"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &detail)
	if !strings.Contains(detail.PosterURL, "/artwork/poster?v=") || len(detail.LockedFields) != 1 || detail.LockedFields[0] != "poster" {
		t.Fatalf("item upload body %+v", detail)
	}
	if rr := doJSON(t, h, http.MethodGet, detail.PosterURL, nil, cookie, ""); rr.Code != http.StatusOK || rr.Body.Len() != len(img) {
		t.Fatalf("poster fetch %d (%d bytes)", rr.Code, rr.Body.Len())
	}
	if rr := upload("/api/v1/items/"+itemID+"/images/poster/upload", []byte("plain text")); rr.Code != http.StatusUnprocessableEntity {
		t.Fatalf("bad upload %d", rr.Code)
	}

	// Without TMDB the candidate list is empty and says so.
	rec = doJSON(t, h, http.MethodGet, "/api/v1/items/"+itemID+"/images", nil, cookie, "")
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"configured":false`) || !strings.Contains(rec.Body.String(), `"candidates":[]`) {
		t.Fatalf("list images %d: %s", rec.Code, rec.Body.String())
	}

	// Series: upload a poster; list and detail point at the series artwork route.
	q := "library_id=" + lib.ID + "&title=" + url.QueryEscape("Re Zero")
	rec = upload("/api/v1/series/images/poster/upload?"+q, img)
	if rec.Code != http.StatusOK {
		t.Fatalf("series upload %d: %s", rec.Code, rec.Body.String())
	}
	var sImg struct {
		PosterURL string `json:"poster_url"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &sImg)
	if !strings.HasPrefix(sImg.PosterURL, "/api/v1/series/artwork/") {
		t.Fatalf("series upload body %s", rec.Body.String())
	}
	rec = doJSON(t, h, http.MethodGet, "/api/v1/series/detail?"+q, nil, cookie, "")
	var sDetail struct {
		PosterURL    string   `json:"poster_url"`
		LockedFields []string `json:"locked_fields"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &sDetail)
	if sDetail.PosterURL != sImg.PosterURL || len(sDetail.LockedFields) != 1 {
		t.Fatalf("series detail %s", rec.Body.String())
	}
	rec = doJSON(t, h, http.MethodGet, "/api/v1/series?library_id="+lib.ID, nil, cookie, "")
	if !strings.Contains(rec.Body.String(), "/api/v1/series/artwork/") {
		t.Fatalf("series list lacks locked poster: %s", rec.Body.String())
	}
	if rr := doJSON(t, h, http.MethodGet, sImg.PosterURL, nil, cookie, ""); rr.Code != http.StatusOK || rr.Body.Len() != len(img) {
		t.Fatalf("series art fetch %d", rr.Code)
	}
	if rr := doJSON(t, h, http.MethodGet, sImg.PosterURL, nil, nil, ""); rr.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous series art %d", rr.Code)
	}

	// Reset: the series falls back to the episodes' artwork.
	rec = doJSON(t, h, http.MethodDelete, "/api/v1/series/images/poster?"+q, nil, cookie, "")
	if rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), "/series/artwork/") {
		t.Fatalf("series reset %d: %s", rec.Code, rec.Body.String())
	}
	if rr := doJSON(t, h, http.MethodGet, sImg.PosterURL, nil, cookie, ""); rr.Code != http.StatusNotFound {
		t.Fatalf("reset series art still served: %d", rr.Code)
	}
}
