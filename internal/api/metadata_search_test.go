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
	"github.com/LuneServer/lune/internal/library"
	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/store"
)

func TestSearchMetadataIDQueries(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	tmdb := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/movie/603":
			_, _ = w.Write([]byte(`{"id":603,"title":"The Matrix","release_date":"1999-03-31"}`))
		case "/search/movie":
			_, _ = w.Write([]byte(`{"results":[{"id":603,"title":"The Matrix","release_date":"1999-03-31"}]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer tmdb.Close()

	authSvc := auth.NewService(db, nil)
	libSvc := library.NewService(db, stubProber{}, nil)
	libSvc.SetEnricher(metadata.NewTMDBClient("test-key", tmdb.URL, dataDir))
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

	type searchBody struct {
		Configured bool                            `json:"configured"`
		QueryType  string                          `json:"query_type"`
		Results    []metadata.MetadataSearchResult `json:"results"`
	}
	for _, tc := range []struct{ q, queryType string }{
		{"The+Matrix", "title"},
		{"tmdb%3A603", "tmdb_id"},
		{"603", "number"},
	} {
		rec = doJSON(t, h, http.MethodGet, "/api/v1/metadata/search?kind=movie&q="+tc.q, nil, cookie, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: status %d, body %s", tc.q, rec.Code, rec.Body.String())
		}
		var body searchBody
		_ = json.Unmarshal(rec.Body.Bytes(), &body)
		if !body.Configured || body.QueryType != tc.queryType || len(body.Results) != 1 || body.Results[0].TMDBID != "603" {
			t.Fatalf("%s: unexpected body %+v", tc.q, body)
		}
		if wantMatch := tc.queryType != "title"; body.Results[0].IDMatch != wantMatch {
			t.Fatalf("%s: id_match = %v, want %v", tc.q, body.Results[0].IDMatch, wantMatch)
		}
	}

	// A TV link while identifying a movie is a 422 with a readable message.
	rec = doJSON(t, h, http.MethodGet, "/api/v1/metadata/search?kind=movie&q=https%3A%2F%2Fwww.themoviedb.org%2Ftv%2F1399", nil, cookie, "")
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("kind mismatch: status %d, body %s", rec.Code, rec.Body.String())
	}
	var problem struct {
		Detail string `json:"detail"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &problem)
	if problem.Detail != "that TMDB link is for a TV show, but this is a movie" {
		t.Fatalf("kind mismatch detail = %q", problem.Detail)
	}
}
