package metadata

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

func TestDiscoverMixedKeepsMoviesAndTV(t *testing.T) {
	var mu sync.Mutex
	genres := map[string]string{}
	fail := ""
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		genres[r.URL.Path] = r.URL.Query().Get("with_genres")
		failing := r.URL.Path == fail
		mu.Unlock()
		if failing {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		body := map[string]any{"page": 1, "total_pages": 2, "results": []map[string]any{
			{"id": 1, "title": "Film A", "release_date": "2020-01-01", "vote_average": 6.0, "popularity": 90},
			{"id": 2, "title": "Film B", "release_date": "2024-01-01", "vote_average": 9.0, "popularity": 10},
		}}
		switch r.URL.Path {
		case "/discover/tv":
			body = map[string]any{"page": 1, "total_pages": 5, "results": []map[string]any{
				{"id": 1, "name": "Show A", "first_air_date": "2022-01-01", "vote_average": 8.0, "popularity": 50},
			}}
		case "/trending/all/week":
			body = map[string]any{"page": 1, "total_pages": 1, "results": []map[string]any{
				{"id": 3, "media_type": "tv", "name": "Trending"},
			}}
		}
		_ = json.NewEncoder(w).Encode(body)
	}))
	defer srv.Close()
	c := NewTMDBClient("key", srv.URL, t.TempDir())

	for _, tc := range []struct {
		name      string
		filter    DiscoverFilter
		want      string
		wantPages int
		movieG    string
		tvG       string
	}{
		{"no filter is the trending list", DiscoverFilter{}, "Trending", 1, "", ""},
		{"popularity", DiscoverFilter{Language: "en"}, "Film A,Show A,Film B", 5, "", ""},
		{"rating", DiscoverFilter{Sort: "rating"}, "Film B,Show A,Film A", 5, "", ""},
		{"newest", DiscoverFilter{Sort: "newest"}, "Film B,Show A,Film A", 5, "", ""},
		{"a movie genre becomes the TV one", DiscoverFilter{Genre: 878}, "Film A,Show A,Film B", 5, "878", "10765"},
		{"a TV genre becomes the movie one", DiscoverFilter{Genre: 10759}, "Film A,Show A,Film B", 5, "28", "10759"},
		{"a genre in both lists is kept", DiscoverFilter{Genre: 35}, "Film A,Show A,Film B", 5, "35", "35"},
		{"a genre TV doesn't have reads movies only", DiscoverFilter{Genre: 27}, "Film A,Film B", 2, "27", ""},
		{"a genre movies don't have reads TV only", DiscoverFilter{Genre: 10762}, "Show A", 5, "", "10762"},
	} {
		clear(genres)
		items, pages, err := c.Discover(context.Background(), "mixed", "", 1, tc.filter)
		if err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		var got []string
		for _, it := range items {
			got = append(got, it.Title)
		}
		if strings.Join(got, ",") != tc.want || pages != tc.wantPages {
			t.Errorf("%s: got %v (%d pages), want %s (%d pages)", tc.name, got, pages, tc.want, tc.wantPages)
		}
		if genres["/discover/movie"] != tc.movieG || genres["/discover/tv"] != tc.tvG {
			t.Errorf("%s: genres sent = %v, want movie %q, tv %q", tc.name, genres, tc.movieG, tc.tvG)
		}
	}

	// Half a list would look like the whole answer.
	fail = "/discover/tv"
	if _, _, err := c.Discover(context.Background(), "mixed", "", 1, DiscoverFilter{Sort: "rating"}); err == nil {
		t.Error("one half failing: want an error")
	}
}

func TestTMDBErrorsLeaveOutTheAPIKey(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	base := srv.URL
	srv.Close() // nothing listens there any more
	c := NewTMDBClient("very-secret-key", base, t.TempDir())
	_, _, err := c.Discover(context.Background(), "trending", "", 1, DiscoverFilter{})
	if err == nil {
		t.Fatal("want an error from an unreachable TMDB")
	}
	if strings.Contains(err.Error(), "very-secret-key") || strings.Contains(err.Error(), "api_key") {
		t.Fatalf("error carries the API key: %v", err)
	}
	if !strings.Contains(err.Error(), strings.TrimPrefix(base, "http://")) {
		t.Fatalf("error should still name the server: %v", err)
	}
}
