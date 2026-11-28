package metadata

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestParseIDQuery(t *testing.T) {
	cases := []struct {
		in      string
		typ     IDQueryType
		id      string
		urlKind string
	}{
		{"The Matrix", IDQueryTitle, "", ""},
		{"", IDQueryTitle, "", ""},
		{"Blade Runner 2049", IDQueryTitle, "", ""},
		{"603", IDQueryNumber, "603", ""},
		{" 1917 ", IDQueryNumber, "1917", ""},
		{"0", IDQueryTitle, "", ""},
		{"tmdb:603", IDQueryTMDB, "603", ""},
		{"TMDB 603", IDQueryTitle, "", ""},
		{"tmdb-603", IDQueryTMDB, "603", ""},
		{"{tmdb-603}", IDQueryTMDB, "603", ""},
		{"[tmdbid-603]", IDQueryTMDB, "603", ""},
		{"tmdbid=0603", IDQueryTMDB, "603", ""},
		{"https://www.themoviedb.org/movie/603-the-matrix", IDQueryTMDB, "603", "movie"},
		{"themoviedb.org/tv/1399", IDQueryTMDB, "1399", "tv"},
		{"https://www.themoviedb.org/tv/1399-game-of-thrones/season/1?language=en-GB", IDQueryTMDB, "1399", "tv"},
		{"https://www.themoviedb.org/en-GB/movie/603", IDQueryTMDB, "603", "movie"},
		{"tt0133093", IDQueryIMDb, "tt0133093", ""},
		{"TT0133093", IDQueryIMDb, "tt0133093", ""},
		{"tt12345", IDQueryTitle, "", ""},
		{"https://www.imdb.com/title/tt0133093/", IDQueryIMDb, "tt0133093", ""},
		{"https://m.imdb.com/title/tt0944947/episodes?season=1", IDQueryIMDb, "tt0944947", ""},
		{"imdb.com/de/title/tt0133093", IDQueryIMDb, "tt0133093", ""},
		{"https://example.com/title/tt0133093", IDQueryTitle, "", ""},
	}
	for _, tc := range cases {
		got := ParseIDQuery(tc.in)
		if got.Type != tc.typ || got.ID != tc.id || got.URLKind != tc.urlKind {
			t.Errorf("ParseIDQuery(%q) = %+v, want {%s %s %s}", tc.in, got, tc.typ, tc.id, tc.urlKind)
		}
	}
}

func newIDSearchServer(t *testing.T) (*TMDBClient, *[]string) {
	t.Helper()
	var paths []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.URL.Path)
		switch r.URL.Path {
		case "/movie/603":
			_, _ = w.Write([]byte(`{"id":603,"title":"The Matrix","original_title":"The Matrix","release_date":"1999-03-31","overview":"Neo.","poster_path":"/matrix.jpg","vote_average":8.2}`))
		case "/movie/1917":
			_, _ = w.Write([]byte(`{"id":1917,"title":"Some Other Film","release_date":"1975-01-01"}`))
		case "/search/movie":
			switch r.URL.Query().Get("query") {
			case "1917":
				_, _ = w.Write([]byte(`{"results":[{"id":530915,"title":"1917","release_date":"2019-12-25"}]}`))
			case "603":
				_, _ = w.Write([]byte(`{"results":[{"id":77,"title":"Room 603","release_date":"2012-01-01"},{"id":603,"title":"The Matrix","release_date":"1999-03-31"}]}`))
			default:
				_, _ = w.Write([]byte(`{"results":[]}`))
			}
		case "/tv/1399":
			_, _ = w.Write([]byte(`{"id":1399,"name":"Game of Thrones","original_name":"Game of Thrones","first_air_date":"2011-04-17","poster_path":"/got.jpg"}`))
		case "/find/tt0133093":
			if r.URL.Query().Get("external_source") != "imdb_id" {
				t.Errorf("find without external_source: %s", r.URL.RawQuery)
			}
			_, _ = w.Write([]byte(`{"movie_results":[{"id":603}],"tv_results":[],"tv_episode_results":[]}`))
		case "/find/tt1480055":
			_, _ = w.Write([]byte(`{"movie_results":[],"tv_results":[],"tv_episode_results":[{"id":63056,"show_id":1399}]}`))
		case "/find/tt9999999":
			_, _ = w.Write([]byte(`{"movie_results":[],"tv_results":[],"tv_episode_results":[]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	client := NewTMDBClient("test-key", srv.URL, t.TempDir())
	client.imageBase = srv.URL + "/img"
	return client, &paths
}

func TestSearchMetadataByExplicitID(t *testing.T) {
	client, paths := newIDSearchServer(t)
	ctx := context.Background()
	year := 2005

	for _, q := range []string{"tmdb:603", "https://www.themoviedb.org/movie/603-the-matrix", "tt0133093", "https://www.imdb.com/title/tt0133093/"} {
		*paths = nil
		res, err := client.SearchMetadata(ctx, "movie", q, &year)
		if err != nil {
			t.Fatalf("%q: %v", q, err)
		}
		if len(res) != 1 || res[0].TMDBID != "603" || res[0].Title != "The Matrix" || !res[0].IDMatch || res[0].Kind != "movie" {
			t.Fatalf("%q: unexpected results %+v", q, res)
		}
		if res[0].Year == nil || *res[0].Year != 1999 || res[0].PosterURL == "" {
			t.Fatalf("%q: year/poster not filled: %+v", q, res[0])
		}
		for _, p := range *paths {
			if p == "/search/movie" {
				t.Fatalf("%q: explicit ID must not run a title search", q)
			}
		}
	}

	// An episode's IMDb ID resolves to its show when identifying a series.
	res, err := client.SearchMetadata(ctx, "tv", "tt1480055", nil)
	if err != nil || len(res) != 1 || res[0].TMDBID != "1399" || res[0].Kind != "tv" || !res[0].IDMatch {
		t.Fatalf("episode IMDb ID: %+v, %v", res, err)
	}

	// Unknown IDs give no results, not an error.
	for _, q := range []string{"tmdb:424242", "tt9999999"} {
		res, err := client.SearchMetadata(ctx, "movie", q, nil)
		if err != nil || len(res) != 0 || res == nil {
			t.Fatalf("%q: want empty non-nil results, got %+v, %v", q, res, err)
		}
	}
}

func TestSearchMetadataIDKindMismatch(t *testing.T) {
	client, _ := newIDSearchServer(t)
	ctx := context.Background()

	if _, err := client.SearchMetadata(ctx, "movie", "https://www.themoviedb.org/tv/1399", nil); !errors.Is(err, ErrIDKindMismatch) {
		t.Fatalf("tv link while identifying a movie: want ErrIDKindMismatch, got %v", err)
	}
	if _, err := client.SearchMetadata(ctx, "tv", "tt0133093", nil); !errors.Is(err, ErrIDKindMismatch) {
		t.Fatalf("movie IMDb ID while identifying a show: want ErrIDKindMismatch, got %v", err)
	}
	if _, err := client.SearchMetadata(ctx, "movie", "tt1480055", nil); !errors.Is(err, ErrIDKindMismatch) {
		t.Fatalf("episode IMDb ID while identifying a movie: want ErrIDKindMismatch, got %v", err)
	}
}

func TestSearchMetadataBareNumber(t *testing.T) {
	client, _ := newIDSearchServer(t)
	ctx := context.Background()

	// A number that is a title keeps the title result first; the ID match
	// is appended.
	res, err := client.SearchMetadata(ctx, "movie", "1917", nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(res) != 2 || res[0].TMDBID != "530915" || res[0].IDMatch || res[1].TMDBID != "1917" || !res[1].IDMatch {
		t.Fatalf("1917: unexpected order %+v", res)
	}

	// A number that is not a title puts the ID match first and drops its
	// duplicate from the title results.
	res, err = client.SearchMetadata(ctx, "movie", "603", nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(res) != 2 || res[0].TMDBID != "603" || !res[0].IDMatch || res[1].TMDBID != "77" {
		t.Fatalf("603: unexpected order %+v", res)
	}

	// No title with that ID: just the title search.
	res, err = client.SearchMetadata(ctx, "movie", "424242", nil)
	if err != nil || len(res) != 0 || res == nil {
		t.Fatalf("424242: want empty non-nil results, got %+v, %v", res, err)
	}
}
