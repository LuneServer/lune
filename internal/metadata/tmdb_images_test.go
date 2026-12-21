package metadata

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestTMDBListAndDownloadImages(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/movie/603/images":
			_, _ = w.Write([]byte(`{
				"posters":[
					{"file_path":"/low.jpg","width":500,"height":750,"iso_639_1":"en","vote_average":4.1,"vote_count":3},
					{"file_path":"/best.jpg","width":2000,"height":3000,"iso_639_1":null,"vote_average":5.5,"vote_count":9},
					{"file_path":"/../etc/passwd","width":1,"height":1,"vote_average":9}
				],
				"backdrops":[{"file_path":"/wide.jpg","width":3840,"height":2160,"iso_639_1":null,"vote_average":5.0,"vote_count":2}]
			}`))
		case r.URL.Path == "/movie/1/images":
			http.NotFound(w, r)
		case strings.HasPrefix(r.URL.Path, "/img/w780/"):
			_, _ = w.Write([]byte("poster-bytes"))
		case strings.HasPrefix(r.URL.Path, "/img/w1280/"):
			_, _ = w.Write([]byte("backdrop-bytes"))
		case strings.HasPrefix(r.URL.Path, "/img/original/"):
			_, _ = w.Write([]byte("original-backdrop-bytes"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	c := NewTMDBClient("key", srv.URL, t.TempDir())
	c.imageBase = srv.URL + "/img"
	ctx := context.Background()

	list, err := c.ListImages(ctx, "movie", "603")
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 3 || list[0].FilePath != "/best.jpg" || list[0].Language != "" || list[1].FilePath != "/low.jpg" ||
		list[2].Kind != "backdrop" || !strings.HasSuffix(list[0].PreviewURL, "/w342/best.jpg") {
		t.Fatalf("unexpected candidates %+v", list)
	}
	if empty, err := c.ListImages(ctx, "movie", "1"); err != nil || len(empty) != 0 {
		t.Fatalf("unknown title: %v %v", empty, err)
	}
	if _, err := c.ListImages(ctx, "person", "603"); !errors.Is(err, ErrInvalidImage) {
		t.Fatalf("bad media type err = %v", err)
	}

	path, err := c.DownloadImage(ctx, "poster", "/best.jpg")
	if err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(path); string(b) != "poster-bytes" || !strings.Contains(path, "/tmdb/w780/") {
		t.Fatalf("downloaded %q = %q", path, b)
	}
	bgPath, err := c.DownloadImage(ctx, "backdrop", "/wide.jpg")
	if err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(bgPath); string(b) != "backdrop-bytes" || !strings.Contains(bgPath, "/tmdb/w1280/") {
		t.Fatalf("downloaded backdrop %q = %q", bgPath, b)
	}
	if _, err := c.DownloadImage(ctx, "poster", "/../x.jpg"); !errors.Is(err, ErrInvalidImage) {
		t.Fatalf("traversal err = %v", err)
	}
	if _, err := c.DownloadImage(ctx, "logo", "/best.jpg"); !errors.Is(err, ErrInvalidImage) {
		t.Fatalf("bad kind err = %v", err)
	}

	// Full-res enabled: backdrop DownloadImage also caches original; poster does not.
	c.SetFullResBackdrops(true)
	bgPath2, err := c.DownloadImage(ctx, "backdrop", "/wide2.jpg")
	if err != nil {
		t.Fatal(err)
	}
	origPath := strings.Replace(bgPath2, "/tmdb/w1280/", "/tmdb/original/", 1)
	if b, err := os.ReadFile(origPath); err != nil || string(b) != "original-backdrop-bytes" {
		t.Fatalf("expected original backdrop cached at %q, got (%q, %v)", origPath, string(b), err)
	}
	posterPath2, err := c.DownloadImage(ctx, "poster", "/best2.jpg")
	if err != nil {
		t.Fatal(err)
	}
	origPoster := strings.Replace(posterPath2, "/tmdb/w780/", "/tmdb/original/", 1)
	if _, err := os.Stat(origPoster); !os.IsNotExist(err) {
		t.Fatalf("poster must not cache original at %q", origPoster)
	}
}
