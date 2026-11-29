package metadata

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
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

// fakeShowServer serves one show with the given season sizes; every episode that exists is
// named "S<season>E<episode>" so tests can see which one was fetched.
func fakeShowServer(t *testing.T, id int, seasons [][2]int) *TMDBClient {
	t.Helper()
	var list []string
	sizes := map[int]int{}
	for _, s := range seasons {
		list = append(list, fmt.Sprintf(`{"season_number": %d, "episode_count": %d}`, s[0], s[1]))
		sizes[s[0]] = s[1]
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == fmt.Sprintf("/tv/%d", id) {
			fmt.Fprintf(w, `{"id": %d, "name": "Show", "seasons": [%s]}`, id, strings.Join(list, ","))
			return
		}
		var s, e int
		if n, _ := fmt.Sscanf(r.URL.Path, fmt.Sprintf("/tv/%d/season/%%d/episode/%%d", id), &s, &e); n == 2 && e >= 1 && e <= sizes[s] {
			fmt.Fprintf(w, `{"name": "S%dE%d"}`, s, e)
			return
		}
		http.NotFound(w, r)
	}))
	t.Cleanup(srv.Close)
	client := NewTMDBClient("test-key", srv.URL, t.TempDir())
	client.imageBase = srv.URL
	return client
}

func TestTMDBClient_AbsoluteNumberOverridesMismatchedSeason(t *testing.T) {
	cases := []struct {
		name            string
		seasons         [][2]int
		season, ep, abs int
		want            string
		wantS, wantE    int // 0 when not remapped
	}{
		// Bleach: TMDB S1 = 366, S2 = Thousand-Year Blood War. TVDB S02E01 is overall 21.
		{"bleach tvdb season 2", [][2]int{{0, 4}, {1, 366}, {2, 50}}, 2, 1, 21, "S1E21", 1, 21},
		{"bleach tvdb season 17", [][2]int{{0, 4}, {1, 366}, {2, 50}}, 17, 1, 367, "S2E1", 2, 1},
		// TMDB and TVDB agree: S2E4 is overall 28 on both.
		{"seasons agree", [][2]int{{1, 24}, {2, 23}}, 2, 4, 28, "S2E4", 0, 0},
		// TMDB counts one extra episode in season 1: a gap of 1 keeps the season match.
		{"small gap", [][2]int{{1, 13}, {2, 12}}, 2, 1, 13, "S2E1", 0, 0},
	}
	for i, tc := range cases {
		client := fakeShowServer(t, 500+i, tc.seasons)
		info, err := client.EnrichEpisodeByTMDBID(context.Background(), "ep", fmt.Sprint(500+i), tc.season, tc.ep, tc.abs, true)
		if err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		if info.Title != tc.want {
			t.Errorf("%s: fetched %q, want %q", tc.name, info.Title, tc.want)
		}
		if tc.wantS == 0 {
			if info.MappedSeason != nil {
				t.Errorf("%s: remapped to S%dE%d, want no remap", tc.name, *info.MappedSeason, *info.MappedEpisode)
			}
		} else if info.MappedSeason == nil || *info.MappedSeason != tc.wantS || *info.MappedEpisode != tc.wantE {
			t.Errorf("%s: mapped = S%vE%v, want S%dE%d", tc.name, info.MappedSeason, info.MappedEpisode, tc.wantS, tc.wantE)
		}
	}
}
