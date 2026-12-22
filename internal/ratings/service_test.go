package ratings

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/LuneServer/lune/internal/store"
)

func openTestStore(t *testing.T) *store.Store {
	t.Helper()
	st, err := store.Open(context.Background(), filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func seedLibraryAndItems(t *testing.T, st *store.Store) {
	t.Helper()
	ctx := context.Background()
	if err := st.CreateLibrary(ctx, store.Library{ID: "lib-movies", Name: "Movies", Kind: "movies", RootPath: "/media/movies"}); err != nil {
		t.Fatalf("create library: %v", err)
	}
	if err := st.CreateLibrary(ctx, store.Library{ID: "lib-tv", Name: "TV", Kind: "shows", RootPath: "/media/tv"}); err != nil {
		t.Fatalf("create show library: %v", err)
	}
	items := []store.MediaItem{
		{
			ID:        "item-inception",
			LibraryID: "lib-movies",
			Kind:      "movie",
			FilePath:  "/media/movies/inception.mkv",
			FileSize:  1000,
			Title:     "Inception",
			SortTitle: "inception",
			TMDBID:    "27205",
			IMDBID:    "tt1375666",
		},
		{
			ID:          "item-bb-s01e01",
			LibraryID:   "lib-tv",
			Kind:        "episode",
			FilePath:    "/media/tv/breaking_bad/s01e01.mkv",
			FileSize:    1000,
			Title:       "Pilot",
			SortTitle:   "pilot",
			SeriesTitle: "Breaking Bad",
			TMDBID:      "1396",
			IMDBID:      "tt0903747",
		},
	}
	for _, it := range items {
		if err := st.UpsertMediaItem(ctx, it); err != nil {
			t.Fatalf("upsert item %s: %v", it.Title, err)
		}
	}
}

func gzipTSV(t *testing.T, content string) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	if _, err := gz.Write([]byte(content)); err != nil {
		t.Fatalf("gzip write: %v", err)
	}
	if err := gz.Close(); err != nil {
		t.Fatalf("gzip close: %v", err)
	}
	return buf.Bytes()
}

type handlerTransport struct {
	handler http.HandlerFunc
}

func (t handlerTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	rec := httptest.NewRecorder()
	t.handler(rec, req)
	return rec.Result(), nil
}

func TestIMDbSyncAndConditionalGet(t *testing.T) {
	ctx := context.Background()
	st := openTestStore(t)
	seedLibraryAndItems(t, st)

	tsv := strings.Join([]string{
		"tconst\taverageRating\tnumVotes",
		"tt1375666\t8.8\t2500000",
		"tt0903747\t9.5\t2100000",
		"tt9999999\t4.2\t100", // not in library, must be ignored
	}, "\n") + "\n"
	gzBody := gzipTSV(t, tsv)

	var hits atomic.Int32
	client := &http.Client{
		Transport: handlerTransport{handler: func(w http.ResponseWriter, r *http.Request) {
			hits.Add(1)
			if r.Header.Get("If-None-Match") == `"v1"` {
				w.WriteHeader(http.StatusNotModified)
				return
			}
			w.Header().Set("ETag", `"v1"`)
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(gzBody)
		}},
	}

	svc := NewService(st, Options{
		DataDir:        t.TempDir(),
		IMDbDatasetURL: "https://datasets.imdbws.test/title.ratings.tsv.gz",
		HTTPClient:     client,
	})

	// Default config should only expose imdb + tmdb (no MDBList key).
	gotSources := svc.AvailableSources(ctx)
	if strings.Join(gotSources, ",") != "imdb,tmdb" {
		t.Fatalf("default AvailableSources = %v, want [imdb tmdb]", gotSources)
	}

	// First sync downloads and stores only the 2 catalog items.
	rep, err := svc.Sync(ctx, false)
	if err != nil {
		t.Fatalf("first sync: %v", err)
	}
	if !rep.IMDbDownloaded || rep.IMDbMatched != 2 {
		t.Fatalf("first sync report = %+v, want downloaded=true matched=2", rep)
	}

	gotMap, err := st.GetExternalRatingsMap(ctx, []string{"imdb:tt1375666", "imdb:tt0903747", "imdb:tt9999999"})
	if err != nil {
		t.Fatalf("get map: %v", err)
	}
	if len(gotMap) != 2 {
		t.Fatalf("expected 2 stored ratings, got %d", len(gotMap))
	}
	if gotMap["imdb:tt1375666"].IMDbRating == nil || *gotMap["imdb:tt1375666"].IMDbRating != 8.8 {
		t.Fatalf("unexpected inception rating: %+v", gotMap["imdb:tt1375666"])
	}
	if gotMap["imdb:tt0903747"].IMDbRating == nil || *gotMap["imdb:tt0903747"].IMDbRating != 9.5 {
		t.Fatalf("unexpected breaking bad rating: %+v", gotMap["imdb:tt0903747"])
	}

	// Second sync sends If-None-Match and receives 304 Not Modified.
	rep2, err := svc.Sync(ctx, false)
	if err != nil {
		t.Fatalf("second sync: %v", err)
	}
	if !rep2.IMDbNotModified || rep2.IMDbDownloaded || rep2.IMDbMatched != 2 {
		t.Fatalf("second sync report = %+v, want not_modified=true downloaded=false matched=2", rep2)
	}
	if hits.Load() != 2 {
		t.Fatalf("expected 2 HTTP hits, got %d", hits.Load())
	}
}

func TestMDBListSyncAndConfigMasking(t *testing.T) {
	ctx := context.Background()
	st := openTestStore(t)
	seedLibraryAndItems(t, st)

	var batchHits atomic.Int32
	client := &http.Client{
		Transport: handlerTransport{handler: func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Query().Get("apikey") != "secret-key-123" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			if r.URL.Path == "/user" {
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"api_requests":1000,"api_requests_count":12,"patron_status":"free"}`))
				return
			}
			batchHits.Add(1)
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/imdb/movie":
				_, _ = w.Write([]byte(`[{
					"ids":{"imdb":"tt1375666","tmdb":27205},
					"certified_fresh":true,
					"ratings":[
						{"source":"imdb","value":8.8,"votes":2500000},
						{"source":"tomatoes","value":87,"score":87,"votes":360},
						{"source":"tomatoesaudience","value":91,"score":91,"votes":500000},
						{"source":"metacritic","value":74,"score":74,"votes":42}
					]
				}]`))
			case "/imdb/show":
				_, _ = w.Write([]byte(`[{
					"ids":{"imdb":"tt0903747","tmdb":1396},
					"certified_fresh":true,
					"ratings":[
						{"source":"tomatoes","value":96,"score":96,"votes":240},
						{"source":"tomatoesaudience","value":97,"score":97,"votes":100000},
						{"source":"metacritic","value":87,"score":87,"votes":90}
					]
				}]`))
			default:
				w.WriteHeader(http.StatusNotFound)
			}
		}},
	}

	svc := NewService(st, Options{
		DataDir:        t.TempDir(),
		MDBListBaseURL: "https://api.mdblist.test",
		HTTPClient:     client,
	})

	// Configure MDBList key and disable IMDb to isolate MDBList sync.
	status, err := svc.UpdateConfig(ctx, UpdateRatingsConfig{
		IMDbEnabled:   false,
		MDBListAPIKey: "secret-key-123",
	})
	if err != nil {
		t.Fatalf("update config: %v", err)
	}
	if !status.Config.HasMDBListAPIKey || status.Config.MDBListAPIKey != "" {
		t.Fatalf("expected masked key in status, got %+v", status.Config)
	}
	if strings.Join(status.AvailableSources, ",") != "rt_critic,rt_audience,metacritic,tmdb" {
		t.Fatalf("AvailableSources = %v", status.AvailableSources)
	}

	// Test saved key via empty string.
	testRes, err := svc.TestMDBListKey(ctx, "")
	if err != nil || !testRes.OK || testRes.DailyLimit != 1000 {
		t.Fatalf("unexpected test key result: %+v, err=%v", testRes, err)
	}

	// Sync MDBList.
	rep, err := svc.Sync(ctx, false)
	if err != nil {
		t.Fatalf("mdblist sync: %v", err)
	}
	if rep.MDBListFetched != 2 || rep.MDBListError != "" {
		t.Fatalf("unexpected sync report: %+v", rep)
	}
	if batchHits.Load() != 2 {
		t.Fatalf("expected 2 batch hits (movie + show), got %d", batchHits.Load())
	}

	gotMap, err := st.GetExternalRatingsMap(ctx, []string{"imdb:tt1375666", "imdb:tt0903747"})
	if err != nil {
		t.Fatalf("get map: %v", err)
	}
	inc := gotMap["imdb:tt1375666"]
	if inc.RTCritic == nil || *inc.RTCritic != 87 || !inc.RTCriticCertified {
		t.Fatalf("unexpected inception RT critic: %+v", inc)
	}
	if inc.RTAudience == nil || *inc.RTAudience != 91 {
		t.Fatalf("unexpected inception RT audience: %+v", inc)
	}
	if inc.Metacritic == nil || *inc.Metacritic != 74 {
		t.Fatalf("unexpected inception metacritic: %+v", inc)
	}

	// Second non-forced sync should skip fresh entries (0 additional HTTP hits).
	rep2, err := svc.Sync(ctx, false)
	if err != nil {
		t.Fatalf("second sync: %v", err)
	}
	if rep2.MDBListFetched != 0 || batchHits.Load() != 2 {
		t.Fatalf("expected 0 fetches on fresh TTL, got rep=%+v hits=%d", rep2, batchHits.Load())
	}

	// Updating config with masked key preserves existing key; ClearMDBListAPIKey removes it.
	status2, err := svc.UpdateConfig(ctx, UpdateRatingsConfig{
		IMDbEnabled:   true,
		MDBListAPIKey: maskedAPIKeyValue,
	})
	if err != nil || !status2.Config.HasMDBListAPIKey {
		t.Fatalf("expected key preserved, got %+v err=%v", status2.Config, err)
	}
	status3, err := svc.UpdateConfig(ctx, UpdateRatingsConfig{
		IMDbEnabled:        true,
		ClearMDBListAPIKey: true,
	})
	if err != nil || status3.Config.HasMDBListAPIKey {
		t.Fatalf("expected key cleared, got %+v err=%v", status3.Config, err)
	}
	if strings.Join(status3.AvailableSources, ",") != "imdb,tmdb" {
		t.Fatalf("expected AvailableSources back to [imdb tmdb], got %v", status3.AvailableSources)
	}
	_ = json.Marshal // keep import check tidy
}

// A fresh install syncs before anything is scanned, so no dataset is cached yet; the
// post-scan step must download it.
func TestSyncNewMediaDownloadsDatasetAfterEmptyFirstSync(t *testing.T) {
	ctx := context.Background()
	st := openTestStore(t)
	dataset := gzipTSV(t, "tconst\taverageRating\tnumVotes\ntt1375666\t8.8\t2500000\n")
	var downloads atomic.Int32
	svc := NewService(st, Options{
		DataDir:        t.TempDir(),
		IMDbDatasetURL: "http://imdb.test/title.ratings.tsv.gz",
		HTTPClient: &http.Client{Transport: handlerTransport{handler: func(w http.ResponseWriter, _ *http.Request) {
			downloads.Add(1)
			_, _ = w.Write(dataset)
		}}},
	})

	if _, err := svc.Sync(ctx, false); err != nil {
		t.Fatalf("first sync: %v", err)
	}
	seedLibraryAndItems(t, st)

	matched, err := svc.SyncNewMedia(ctx)
	if err != nil {
		t.Fatalf("post-scan sync: %v", err)
	}
	if matched != 1 || downloads.Load() != 1 {
		t.Fatalf("matched=%d downloads=%d, want 1 and 1", matched, downloads.Load())
	}
	// The cached file is reused afterwards.
	if _, err := svc.SyncNewMedia(ctx); err != nil || downloads.Load() != 1 {
		t.Fatalf("second post-scan sync: err=%v downloads=%d", err, downloads.Load())
	}
}

func TestLastSuccessfulAtPreservedWhenLaterSyncFails(t *testing.T) {
	ctx := context.Background()
	st := openTestStore(t)
	seedLibraryAndItems(t, st)
	dataset := gzipTSV(t, "tconst\taverageRating\tnumVotes\ntt1375666\t8.8\t2500000\n")

	var failNext atomic.Bool
	svc := NewService(st, Options{
		DataDir:        t.TempDir(),
		IMDbDatasetURL: "http://imdb.test/title.ratings.tsv.gz",
		HTTPClient: &http.Client{Transport: handlerTransport{handler: func(w http.ResponseWriter, _ *http.Request) {
			if failNext.Load() {
				http.Error(w, "upstream down", http.StatusServiceUnavailable)
				return
			}
			_, _ = w.Write(dataset)
		}}},
	})

	// Before any sync works, a failed sync leaves LastSuccessfulAt nil.
	failNext.Store(true)
	repFailFirst, err := svc.Sync(ctx, true)
	if err != nil {
		t.Fatalf("first failing sync returned unexpected fatal err: %v", err)
	}
	if repFailFirst.IMDbError == "" {
		t.Fatalf("expected IMDbError on failing sync, got %+v", repFailFirst)
	}
	stAfterFirstFail := svc.Status(ctx)
	if stAfterFirstFail.LastSuccessfulAt != nil {
		t.Fatalf("expected nil LastSuccessfulAt when no sync has worked yet, got %v", stAfterFirstFail.LastSuccessfulAt)
	}

	// Once a sync works, LastSuccessfulAt is recorded.
	failNext.Store(false)
	repOK, err := svc.Sync(ctx, true)
	if err != nil || repOK.Err() != nil {
		t.Fatalf("expected clean sync, got rep=%+v err=%v", repOK, err)
	}
	stAfterOK := svc.Status(ctx)
	if stAfterOK.LastSuccessfulAt == nil || !stAfterOK.LastSuccessfulAt.Equal(repOK.FinishedAt) {
		t.Fatalf("LastSuccessfulAt = %v, want %v", stAfterOK.LastSuccessfulAt, repOK.FinishedAt)
	}

	// A subsequent failed sync updates LastSync with the error, while keeping LastSuccessfulAt unchanged.
	failNext.Store(true)
	repFailLater, err := svc.Sync(ctx, true)
	if err != nil {
		t.Fatalf("second failing sync returned unexpected fatal err: %v", err)
	}
	if repFailLater.IMDbError == "" {
		t.Fatalf("expected IMDbError on second failing sync, got %+v", repFailLater)
	}
	stAfterLaterFail := svc.Status(ctx)
	if stAfterLaterFail.LastSuccessfulAt == nil || !stAfterLaterFail.LastSuccessfulAt.Equal(repOK.FinishedAt) {
		t.Fatalf("LastSuccessfulAt changed after failed sync: got %v, want %v", stAfterLaterFail.LastSuccessfulAt, repOK.FinishedAt)
	}
	if stAfterLaterFail.LastSync == nil || stAfterLaterFail.LastSync.IMDbError == "" {
		t.Fatalf("expected LastSync to keep latest error, got %+v", stAfterLaterFail.LastSync)
	}
}

func TestMDBListDailyLimitIsNotAFailure(t *testing.T) {
	ctx := context.Background()
	st := openTestStore(t)
	seedLibraryAndItems(t, st)
	dataset := gzipTSV(t, "tconst\taverageRating\tnumVotes\ntt1375666\t8.8\t2500000\n")
	svc := NewService(st, Options{
		DataDir:        t.TempDir(),
		IMDbDatasetURL: "http://imdb.test/title.ratings.tsv.gz",
		MDBListBaseURL: "http://mdblist.test",
		HTTPClient: &http.Client{Transport: handlerTransport{handler: func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Host == "mdblist.test" {
				w.WriteHeader(http.StatusTooManyRequests)
				return
			}
			_, _ = w.Write(dataset)
		}}},
	})

	// With IMDb off, the limit left nothing refreshed: no failure, but no success to report either.
	if _, err := svc.UpdateConfig(ctx, UpdateRatingsConfig{MDBListAPIKey: "k"}); err != nil {
		t.Fatal(err)
	}
	rep, err := svc.Sync(ctx, true)
	if err != nil || rep.Err() != nil || !rep.MDBListRateLimited {
		t.Fatalf("limited sync: err=%v report=%+v", err, rep)
	}
	if got := svc.Status(ctx).LastSuccessfulAt; got != nil {
		t.Fatalf("LastSuccessfulAt = %v, want nil", got)
	}

	if _, err := svc.UpdateConfig(ctx, UpdateRatingsConfig{IMDbEnabled: true, MDBListAPIKey: "k"}); err != nil {
		t.Fatal(err)
	}
	rep, err = svc.Sync(ctx, true)
	if err != nil || rep.Err() != nil || !rep.MDBListRateLimited {
		t.Fatalf("sync with IMDb: err=%v report=%+v", err, rep)
	}
	if got := svc.Status(ctx).LastSuccessfulAt; got == nil || !got.Equal(rep.FinishedAt) {
		t.Fatalf("LastSuccessfulAt = %v, want %v", got, rep.FinishedAt)
	}
}
