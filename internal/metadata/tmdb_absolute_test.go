package metadata

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

// A TVDB-style later season ("S02E08 - 020") on a show TMDB keeps in one season maps through
// the file's absolute number.
func TestTMDBClient_LaterSeasonFallsBackToAbsoluteNumber(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/tv/280042":
			_, _ = w.Write([]byte(`{"id": 280042, "name": "A Wild Last Boss Appeared!",
				"seasons": [{"season_number": 1, "episode_count": 24}]}`))
		case "/tv/280042/season/1/episode/20":
			_, _ = w.Write([]byte(`{"name": "The Right Episode", "overview": "From TMDB."}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	client := NewTMDBClient("test-key", srv.URL, t.TempDir())
	client.imageBase = srv.URL

	info, err := client.EnrichEpisodeByTMDBID(context.Background(), "ep", "280042", 2, 8, 20, true)
	if err != nil {
		t.Fatal(err)
	}
	if info.Title != "The Right Episode" {
		t.Fatalf("title = %q, want TMDB's S01E20 name", info.Title)
	}
	if info.MappedSeason == nil || *info.MappedSeason != 1 || info.MappedEpisode == nil || *info.MappedEpisode != 20 {
		t.Fatalf("mapped = S%vE%v, want S01E20", info.MappedSeason, info.MappedEpisode)
	}

	// Without an absolute number a later season is not guessed at.
	info, err = client.EnrichEpisodeByTMDBID(context.Background(), "ep", "280042", 2, 8, 0, true)
	if err != nil {
		t.Fatal(err)
	}
	if info.Title != "" || info.MappedSeason != nil {
		t.Fatalf("title = %q mapped = %v, want no episode match", info.Title, info.MappedSeason)
	}
}
