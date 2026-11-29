package metadata

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestTMDBFindPersonPhotos(t *testing.T) {
	var searches []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/movie/603/credits":
			_, _ = w.Write([]byte(`{"cast":[{"name":"Keanu Reeves","profile_path":"/keanu.jpg"}],"crew":[{"name":"Lana Wachowski","profile_path":"/lana.jpg"}]}`))
		case "/tv/65942/aggregate_credits":
			_, _ = w.Write([]byte(`{"cast":[{"name":"Yusuke Kobayashi","profile_path":"/yusuke.jpg"}]}`))
		case "/search/person":
			q := r.URL.Query().Get("query")
			searches = append(searches, q)
			switch q {
			case "Carrie-Anne Moss":
				_, _ = w.Write([]byte(`{"results":[{"name":"Carrie-Anne Moss","profile_path":null},{"name":"carrie-anne  moss","profile_path":"/cam.jpg"}]}`))
			case "Grandma Ruth":
				_, _ = w.Write([]byte(`{"results":[{"name":"Ruth Gordon","profile_path":"/ruth.jpg"}]}`))
			default:
				_, _ = w.Write([]byte(`{"results":[]}`))
			}
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	c := NewTMDBClient("key", srv.URL, t.TempDir())
	ctx := context.Background()

	got, err := c.FindPersonPhotos(ctx, []string{"keanu  REEVES", "Lana Wachowski", "Carrie-Anne Moss", "Grandma Ruth"}, "movie", "603")
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{"keanu  REEVES": "/keanu.jpg", "Lana Wachowski": "/lana.jpg", "Carrie-Anne Moss": "/cam.jpg"}
	if len(got) != len(want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	for k, v := range want {
		if got[k] != v {
			t.Errorf("%s = %q, want %q", k, got[k], v)
		}
	}
	// Credited people need no search; only the other two were searched.
	if len(searches) != 2 {
		t.Fatalf("searches = %v", searches)
	}

	got, err = c.FindPersonPhotos(ctx, []string{"Yusuke Kobayashi"}, "tv", "65942")
	if err != nil || got["Yusuke Kobayashi"] != "/yusuke.jpg" {
		t.Fatalf("tv aggregate credits: %v %v", got, err)
	}
	// No TMDB ID: person search only.
	got, err = c.FindPersonPhotos(ctx, []string{"Nobody Known"}, "", "")
	if err != nil || len(got) != 0 {
		t.Fatalf("unknown person: %v %v", got, err)
	}
}
