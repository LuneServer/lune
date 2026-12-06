package ratings

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/store"
)

func waitClosed(t *testing.T, ch <-chan struct{}) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(5 * time.Second):
		t.Fatal("warm channel did not close")
	}
}

func isClosed(ch <-chan struct{}) bool {
	select {
	case <-ch:
		return true
	default:
		return false
	}
}

func TestWarmIMDbUsesCachedDatasetAndRemembersMisses(t *testing.T) {
	ctx := context.Background()
	st := openTestStore(t)
	dataDir := t.TempDir()
	svc := NewService(st, Options{DataDir: dataDir})

	// No dataset cached yet: nothing to do, and nothing is downloaded.
	if ch := svc.WarmIMDb(ctx, []string{"tt0000303"}); !isClosed(ch) {
		t.Fatal("WarmIMDb without a cached dataset should return a closed channel")
	}

	tsv := "tconst\taverageRating\tnumVotes\ntt0000303\t8.1\t4200\ntt0000404\t6.0\t10\n"
	if err := os.MkdirAll(filepath.Join(dataDir, "cache"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(svc.imdbCachePath(), gzipTSV(t, tsv), 0o644); err != nil {
		t.Fatal(err)
	}

	waitClosed(t, svc.WarmIMDb(ctx, []string{"TT0000303", "tt9999999", "not-an-id"}))
	got, err := st.GetExternalRatingsMap(ctx, []string{"imdb:tt0000303", "imdb:tt0000404", "imdb:tt9999999"})
	if err != nil {
		t.Fatal(err)
	}
	r, ok := got["imdb:tt0000303"]
	if !ok || r.IMDbRating == nil || *r.IMDbRating != 8.1 || r.IMDbVotes == nil || *r.IMDbVotes != 4200 {
		t.Fatalf("imdb:tt0000303 = %+v (found %v)", r, ok)
	}
	if _, ok := got["imdb:tt0000404"]; ok {
		t.Fatal("only requested IDs should be stored")
	}
	if _, ok := got["imdb:tt9999999"]; ok {
		t.Fatal("an ID missing from the dataset should not get a row")
	}

	// The miss is remembered until the dataset file changes.
	if ch := svc.WarmIMDb(ctx, []string{"tt9999999"}); !isClosed(ch) {
		t.Fatal("a known miss should not trigger another dataset scan")
	}

	// Disabling IMDb stops warming altogether.
	if _, err := svc.UpdateConfig(ctx, UpdateRatingsConfig{IMDbEnabled: false}); err != nil {
		t.Fatal(err)
	}
	if ch := svc.WarmIMDb(ctx, []string{"tt0000404"}); !isClosed(ch) {
		t.Fatal("WarmIMDb with IMDb disabled should return a closed channel")
	}
}

func TestWarmMDBListFetchesByTMDBIDWithinLimits(t *testing.T) {
	ctx := context.Background()
	st := openTestStore(t)

	var calls atomic.Int32
	var rateLimit atomic.Bool
	client := &http.Client{Transport: handlerTransport{handler: func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if rateLimit.Load() {
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		if r.Method != http.MethodPost || r.URL.Path != "/tmdb/movie" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_, _ = w.Write([]byte(`[{"ids":{"imdb":"tt0000303","tmdb":303},"certified_fresh":true,
			"ratings":[{"source":"tomatoes","value":91},{"source":"metacritic","value":77}]}]`))
	}}}
	svc := NewService(st, Options{
		DataDir:        t.TempDir(),
		MDBListBaseURL: "https://api.mdblist.test",
		HTTPClient:     client,
	})

	target := []store.RatingTarget{{LookupKey: "tmdb:movie:303", TMDBID: "303", MediaType: "movie"}}

	// No key configured: skipped without a request.
	if ch := svc.WarmMDBList(ctx, target); !isClosed(ch) || calls.Load() != 0 {
		t.Fatal("WarmMDBList without an MDBList key should do nothing")
	}

	if _, err := svc.UpdateConfig(ctx, UpdateRatingsConfig{IMDbEnabled: true, MDBListAPIKey: "k"}); err != nil {
		t.Fatal(err)
	}
	waitClosed(t, svc.WarmMDBList(ctx, target))
	got, err := st.GetExternalRatingsMap(ctx, []string{"tmdb:movie:303"})
	if err != nil {
		t.Fatal(err)
	}
	r := got["tmdb:movie:303"]
	if r.RTCritic == nil || *r.RTCritic != 91 || !r.RTCriticCertified || r.Metacritic == nil || *r.Metacritic != 77 || r.MDBListUpdatedAt == nil {
		t.Fatalf("tmdb:movie:303 = %+v", r)
	}

	// A rate limit pauses Discover fetches instead of retrying on every page view.
	rateLimit.Store(true)
	waitClosed(t, svc.WarmMDBList(ctx, target))
	before := calls.Load()
	if ch := svc.WarmMDBList(ctx, target); !isClosed(ch) || calls.Load() != before {
		t.Fatal("WarmMDBList should pause after a rate limit")
	}

	// The daily cap holds even without a rate limit.
	svc.warm.mu.Lock()
	svc.warm.mdbBackoffUntil = time.Time{}
	svc.warm.mdbBatches = MDBListDiscoverDailyBatches
	svc.warm.mu.Unlock()
	if ch := svc.WarmMDBList(ctx, target); !isClosed(ch) || calls.Load() != before {
		t.Fatal("WarmMDBList should stop at the daily cap")
	}
}

func TestNewExternalRatingsDTO(t *testing.T) {
	if NewExternalRatingsDTO(store.ExternalRating{LookupKey: "imdb:tt1"}) != nil {
		t.Fatal("a row without scores should map to nil")
	}
	imdb, rt := 7.2, 88
	dto := NewExternalRatingsDTO(store.ExternalRating{IMDbRating: &imdb, RTCritic: &rt, RTCriticCertified: true})
	if dto == nil || *dto.IMDb != 7.2 || *dto.RTCritic != 88 || !dto.RTCriticCertified || dto.Metacritic != nil {
		t.Fatalf("dto = %+v", dto)
	}
}
