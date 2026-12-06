package requests

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/store"
)

// fakeWarmer records warm calls and, for WarmIMDb, stores the scores in imdbScores.
type fakeWarmer struct {
	st         *store.Store
	imdbScores map[string]float64
	block      bool // never finish, to exercise the wait budget

	mu        sync.Mutex
	imdbCalls [][]string
	mdbCalls  [][]store.RatingTarget
}

func (f *fakeWarmer) WarmIMDb(ctx context.Context, ids []string) <-chan struct{} {
	f.mu.Lock()
	f.imdbCalls = append(f.imdbCalls, append([]string(nil), ids...))
	f.mu.Unlock()
	ch := make(chan struct{})
	if f.block {
		return ch
	}
	var entries []store.ExternalRating
	for _, id := range ids {
		if v, ok := f.imdbScores[id]; ok {
			score := v
			entries = append(entries, store.ExternalRating{LookupKey: "imdb:" + id, IMDbRating: &score})
		}
	}
	go func() {
		_ = f.st.UpsertIMDbRatings(context.Background(), entries)
		close(ch)
	}()
	return ch
}

func (f *fakeWarmer) WarmMDBList(ctx context.Context, targets []store.RatingTarget) <-chan struct{} {
	f.mu.Lock()
	f.mdbCalls = append(f.mdbCalls, append([]store.RatingTarget(nil), targets...))
	f.mu.Unlock()
	ch := make(chan struct{})
	if !f.block {
		close(ch)
	}
	return ch
}

func discoverRatingsTMDB(t *testing.T) roundTripFunc {
	t.Helper()
	return func(r *http.Request) (*http.Response, error) {
		switch r.URL.Path {
		case "/trending/all/week":
			return jsonResponse(http.StatusOK, map[string]any{
				"page": 1, "total_pages": 1,
				"results": []map[string]any{
					{"id": 101, "media_type": "movie", "title": "Local Movie", "vote_average": 7.8},
					{"id": 202, "media_type": "tv", "name": "Cached Show", "vote_average": 8.9},
					{"id": 303, "media_type": "movie", "title": "New Movie", "vote_average": 6.4},
					{"id": 404, "media_type": "movie", "title": "Unknown Movie", "vote_average": 5.0},
				},
			}), nil
		case "/movie/303/external_ids":
			return jsonResponse(http.StatusOK, map[string]any{"imdb_id": "tt0000303"}), nil
		case "/movie/404/external_ids", "/tv/202/external_ids":
			return jsonResponse(http.StatusOK, map[string]any{"imdb_id": nil}), nil
		default:
			return jsonResponse(http.StatusNotFound, nil), nil
		}
	}
}

func seedDiscoverRatings(t *testing.T, st *store.Store) {
	t.Helper()
	ctx := context.Background()
	if err := st.CreateLibrary(ctx, store.Library{ID: "lib-m", Name: "Movies", Kind: "movies", RootPath: "/movies"}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertMediaItem(ctx, store.MediaItem{
		ID: "item-101", LibraryID: "lib-m", Kind: "movie", Title: "Local Movie", SortTitle: "local movie",
		FilePath: "/movies/local.mkv", TMDBID: "101", IMDBID: "tt0000101",
	}); err != nil {
		t.Fatal(err)
	}
	imdb := 7.5
	votes := 1234
	if err := st.UpsertIMDbRatings(ctx, []store.ExternalRating{{LookupKey: "imdb:tt0000101", IMDbRating: &imdb, IMDbVotes: &votes}}); err != nil {
		t.Fatal(err)
	}
	rt, mc := 91, 80
	if err := st.UpsertMDBListRatings(ctx, []store.ExternalRating{{LookupKey: "tmdb:tv:202", RTCritic: &rt, RTCriticCertified: true, Metacritic: &mc}}); err != nil {
		t.Fatal(err)
	}
}

func discoverByID(t *testing.T, res DiscoverResult) map[int]AnnotatedDiscoverItem {
	t.Helper()
	out := make(map[int]AnnotatedDiscoverItem, len(res.Items))
	for _, it := range res.Items {
		out[it.TMDBID] = it
	}
	return out
}

func TestDiscoverAttachesCachedExternalRatings(t *testing.T) {
	ctx := context.Background()
	svc, st, admin, member := setupTestEnv(t, discoverRatingsTMDB(t), nil)
	if _, err := svc.SaveConfig(ctx, admin, RequestsConfig{Enabled: true}, "127.0.0.1"); err != nil {
		t.Fatal(err)
	}
	seedDiscoverRatings(t, st)

	// No warmer: only scores already cached are attached, nothing is looked up.
	res, err := svc.Discover(ctx, member, "trending", "", 1, metadata.DiscoverFilter{}, "")
	if err != nil {
		t.Fatal(err)
	}
	byID := discoverByID(t, res)

	local := byID[101]
	if local.ExternalRatings == nil || local.ExternalRatings.IMDb == nil || *local.ExternalRatings.IMDb != 7.5 ||
		local.ExternalRatings.IMDbVotes == nil || *local.ExternalRatings.IMDbVotes != 1234 {
		t.Fatalf("library title ratings = %+v", local.ExternalRatings)
	}
	if local.Rating != 7.8 {
		t.Fatalf("TMDB rating changed: %v", local.Rating)
	}
	show := byID[202]
	if show.ExternalRatings == nil || show.ExternalRatings.RTCritic == nil || *show.ExternalRatings.RTCritic != 91 ||
		!show.ExternalRatings.RTCriticCertified || *show.ExternalRatings.Metacritic != 80 || show.ExternalRatings.IMDb != nil {
		t.Fatalf("tmdb-keyed ratings = %+v", show.ExternalRatings)
	}
	if byID[303].ExternalRatings != nil || byID[404].ExternalRatings != nil {
		t.Fatal("titles without cached scores should have no external_ratings")
	}

	// Same JSON field and shape as library items; omitted when unknown.
	b, err := json.Marshal(res)
	if err != nil {
		t.Fatal(err)
	}
	var raw struct {
		Results []map[string]json.RawMessage `json:"results"`
	}
	if err := json.Unmarshal(b, &raw); err != nil {
		t.Fatal(err)
	}
	for _, r := range raw.Results {
		var id int
		_ = json.Unmarshal(r["tmdb_id"], &id)
		er, has := r["external_ratings"]
		switch id {
		case 101:
			if !has || !strings.Contains(string(er), `"imdb":7.5`) || !strings.Contains(string(er), `"imdb_votes":1234`) {
				t.Fatalf("101 external_ratings JSON = %s", er)
			}
		case 202:
			if !has || !strings.Contains(string(er), `"rt_critic":91`) || !strings.Contains(string(er), `"rt_critic_certified":true`) {
				t.Fatalf("202 external_ratings JSON = %s", er)
			}
		case 303, 404:
			if has {
				t.Fatalf("%d should omit external_ratings, got %s", id, er)
			}
		}
	}
}

func TestDiscoverWarmsRatingsForTitlesOutsideLibrary(t *testing.T) {
	ctx := context.Background()
	svc, st, admin, member := setupTestEnv(t, discoverRatingsTMDB(t), nil)
	if _, err := svc.SaveConfig(ctx, admin, RequestsConfig{Enabled: true}, "127.0.0.1"); err != nil {
		t.Fatal(err)
	}
	seedDiscoverRatings(t, st)
	warm := &fakeWarmer{st: st, imdbScores: map[string]float64{"tt0000303": 8.1}}
	svc.SetRatingsWarmer(warm)
	svc.ratingsBudget = 5 * time.Second

	res, err := svc.Discover(ctx, member, "trending", "", 1, metadata.DiscoverFilter{}, "")
	if err != nil {
		t.Fatal(err)
	}
	byID := discoverByID(t, res)
	if r := byID[303].ExternalRatings; r == nil || r.IMDb == nil || *r.IMDb != 8.1 {
		t.Fatalf("303 should get its IMDb score via TMDB external_ids + dataset, got %+v", r)
	}
	if r := byID[101].ExternalRatings; r == nil || *r.IMDb != 7.5 {
		t.Fatalf("101 ratings = %+v", r)
	}
	if byID[404].ExternalRatings != nil {
		t.Fatal("404 has no IMDb ID or cached score")
	}

	warm.mu.Lock()
	imdbCalls, mdbCalls := warm.imdbCalls, warm.mdbCalls
	warm.mu.Unlock()
	if len(imdbCalls) != 1 || strings.Join(imdbCalls[0], ",") != "tt0000303" {
		t.Fatalf("WarmIMDb calls = %v (catalog titles are left to the regular sync)", imdbCalls)
	}
	if len(mdbCalls) != 1 {
		t.Fatalf("WarmMDBList calls = %v", mdbCalls)
	}
	keys := make([]string, 0, len(mdbCalls[0]))
	for _, tg := range mdbCalls[0] {
		keys = append(keys, tg.LookupKey+"/"+tg.MediaType+"/"+tg.TMDBID)
	}
	// 101 is in the library and 202 has a fresh MDBList row.
	if strings.Join(keys, ",") != "tmdb:movie:303/movie/303,tmdb:movie:404/movie/404" {
		t.Fatalf("WarmMDBList targets = %v", keys)
	}

	// The IMDb ID is cached: a second view makes no new lookups and needs no warming.
	res, err = svc.Discover(ctx, member, "trending", "", 1, metadata.DiscoverFilter{}, "")
	if err != nil {
		t.Fatal(err)
	}
	if r := discoverByID(t, res)[303].ExternalRatings; r == nil || *r.IMDb != 8.1 {
		t.Fatalf("303 on second view = %+v", r)
	}
	warm.mu.Lock()
	defer warm.mu.Unlock()
	if len(warm.imdbCalls) != 1 {
		t.Fatalf("fresh IMDb score should not be warmed again, calls = %v", warm.imdbCalls)
	}
}

func TestDiscoverRatingsNeverExceedBudget(t *testing.T) {
	ctx := context.Background()
	svc, st, admin, member := setupTestEnv(t, discoverRatingsTMDB(t), nil)
	if _, err := svc.SaveConfig(ctx, admin, RequestsConfig{Enabled: true}, "127.0.0.1"); err != nil {
		t.Fatal(err)
	}
	seedDiscoverRatings(t, st)
	svc.SetRatingsWarmer(&fakeWarmer{st: st, block: true})
	svc.ratingsBudget = 100 * time.Millisecond

	start := time.Now()
	res, err := svc.Discover(ctx, member, "trending", "", 1, metadata.DiscoverFilter{}, "")
	if err != nil {
		t.Fatal(err)
	}
	if elapsed := time.Since(start); elapsed > 2*time.Second {
		t.Fatalf("Discover took %v despite a 100ms ratings budget", elapsed)
	}
	byID := discoverByID(t, res)
	if len(byID) != 4 || byID[101].ExternalRatings == nil || byID[303].ExternalRatings != nil {
		t.Fatalf("a stalled warmer should leave cached ratings and nothing else: %+v", byID)
	}
}

func TestMergeExternalRatings(t *testing.T) {
	f := func(v float64) *float64 { return &v }
	i := func(v int) *int { return &v }

	primary := store.ExternalRating{IMDbRating: f(7.0), IMDbVotes: i(10), RTAudience: i(60)}
	fallback := store.ExternalRating{IMDbRating: f(9.9), IMDbVotes: i(99), RTCritic: i(85), RTCriticCertified: true, RTAudience: i(10), Metacritic: i(70)}
	got := mergeExternalRatings(primary, fallback)
	if *got.IMDbRating != 7.0 || *got.IMDbVotes != 10 {
		t.Fatalf("IMDb should come from the primary row: %+v", got)
	}
	if *got.RTCritic != 85 || !got.RTCriticCertified || *got.Metacritic != 70 {
		t.Fatalf("missing scores should come from the fallback row: %+v", got)
	}
	if *got.RTAudience != 60 {
		t.Fatalf("primary RT audience should win: %+v", got)
	}

	got = mergeExternalRatings(store.ExternalRating{}, store.ExternalRating{IMDbRating: f(6.5), IMDbVotes: i(5)})
	if *got.IMDbRating != 6.5 || *got.IMDbVotes != 5 {
		t.Fatalf("IMDb from fallback: %+v", got)
	}
	if mergeExternalRatings(store.ExternalRating{}, store.ExternalRating{}).IMDbRating != nil {
		t.Fatal("empty rows merge to empty")
	}
}
