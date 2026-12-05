package metadata

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
)

func TestTMDBEnrichMovieBelongsToCollection(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/search/movie":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"results":[{"id":120,"title":"The Lord of the Rings: The Fellowship of the Ring","release_date":"2001-12-18","popularity":90,"vote_count":20000}]}`))
		case "/movie/120":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{
				"id": 120,
				"imdb_id": "tt0120737",
				"title": "The Lord of the Rings: The Fellowship of the Ring",
				"overview": "A meek Hobbit sets out on a journey.",
				"release_date": "2001-12-18",
				"runtime": 178,
				"vote_average": 8.4,
				"poster_path": "/fellowship.jpg",
				"backdrop_path": "/fellowship_bg.jpg",
				"belongs_to_collection": {
					"id": 119,
					"name": "The Lord of the Rings Collection",
					"poster_path": "/lotr_col.jpg",
					"backdrop_path": "/lotr_col_bg.jpg"
				}
			}`))
		case "/t/p/w780/fellowship.jpg", "/t/p/w780/lotr_col.jpg":
			w.Header().Set("Content-Type", "image/jpeg")
			_, _ = w.Write([]byte("fake-jpeg-bytes"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	dataDir := t.TempDir()
	client := NewTMDBClient("test-key", srv.URL, dataDir)
	client.imageBase = srv.URL + "/t/p"

	y := 2001
	info, err := client.EnrichMovie(context.Background(), "item-1", "The Lord of the Rings: The Fellowship of the Ring", &y)
	if err != nil {
		t.Fatalf("EnrichMovie: %v", err)
	}
	if info.Collection == nil {
		t.Fatal("expected info.Collection to be populated")
	}
	if info.Collection.ID != 119 || info.Collection.Name != "The Lord of the Rings Collection" {
		t.Fatalf("unexpected collection metadata: %+v", info.Collection)
	}
	if info.Collection.PosterPath == "" {
		t.Fatal("expected collection PosterPath to be downloaded")
	}
	if _, err := os.Stat(info.Collection.PosterPath); err != nil {
		t.Fatalf("expected downloaded collection poster file at %s: %v", info.Collection.PosterPath, err)
	}
	if info.Collection.BackdropPath == "" {
		t.Fatal("expected collection BackdropPath to be resolved")
	}
}
