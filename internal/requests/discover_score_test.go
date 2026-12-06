package requests

import (
	"context"
	"net/http"
	"strconv"
	"sync"
	"testing"

	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/store"
)

// pagedTMDB serves /discover/movie pages of 20 titles (IDs page*20-19 .. page*20) with the
// given TMDB scores and vote counts (default 6.0 with 1000 votes), and records the queries.
type pagedTMDB struct {
	totalPages int
	scores     map[int][2]float64 // id -> {vote_average, vote_count}

	mu      sync.Mutex
	queries []map[string]string
}

func (p *pagedTMDB) roundTrip(r *http.Request) (*http.Response, error) {
	if r.URL.Path != "/discover/movie" {
		return jsonResponse(http.StatusNotFound, nil), nil
	}
	q := map[string]string{}
	for k, v := range r.URL.Query() {
		q[k] = v[0]
	}
	p.mu.Lock()
	p.queries = append(p.queries, q)
	p.mu.Unlock()
	page, _ := strconv.Atoi(q["page"])
	results := make([]map[string]any, 0, 20)
	for id := page*20 - 19; id <= page*20; id++ {
		s, ok := p.scores[id]
		if !ok {
			s = [2]float64{6.0, 1000}
		}
		results = append(results, map[string]any{
			"id": id, "title": "Movie " + strconv.Itoa(id), "vote_average": s[0], "vote_count": int(s[1]),
		})
	}
	return jsonResponse(http.StatusOK, map[string]any{"page": page, "total_pages": p.totalPages, "results": results}), nil
}

func TestDiscoverFiltersAndSortsBySourceScore(t *testing.T) {
	ctx := context.Background()
	tmdb := &pagedTMDB{totalPages: 5, scores: map[int][2]float64{
		25: {8.5, 500}, // no IMDb score: filtered out, TMDB never stands in
		26: {9.5, 5},
	}}
	svc, st, admin, member := setupTestEnv(t, tmdb.roundTrip, nil)
	if _, err := svc.SaveConfig(ctx, admin, RequestsConfig{Enabled: true}, "127.0.0.1"); err != nil {
		t.Fatal(err)
	}
	f := func(v float64) *float64 { return &v }
	if err := st.UpsertMDBListRatings(ctx, []store.ExternalRating{
		{LookupKey: "tmdb:movie:1", IMDbRating: f(8.2)},
		{LookupKey: "tmdb:movie:2", IMDbRating: f(8.0)},
		{LookupKey: "tmdb:movie:3", IMDbRating: f(5.0)}, // IMDb wins over a higher TMDB score
		{LookupKey: "tmdb:movie:45", IMDbRating: f(9.0)},
		{LookupKey: "tmdb:movie:81", IMDbRating: f(8.1)},
	}); err != nil {
		t.Fatal(err)
	}
	tmdb.scores[3] = [2]float64{9.0, 9000}
	filter := metadata.DiscoverFilter{Sort: "rating", MinRating: 8}
	source := "imdb"

	res, err := svc.Discover(ctx, member, "movies", "", 1, filter, source)
	if err != nil {
		t.Fatal(err)
	}
	var ids []int
	for _, it := range res.Items {
		ids = append(ids, it.TMDBID)
	}
	if want := []int{45, 1, 2}; !equalInts(ids, want) {
		t.Fatalf("results = %v, want %v", ids, want)
	}
	if res.Page != 1 || res.NextPage != 4 || !res.HasMore || res.TotalPages != 5 {
		t.Fatalf("pagination = page %d next %d more %v total %d", res.Page, res.NextPage, res.HasMore, res.TotalPages)
	}
	if v := res.Items[1].RatingVotes; v == nil || *v != 1000 {
		t.Fatalf("rating_votes = %v", v)
	}
	tmdb.mu.Lock()
	for _, q := range tmdb.queries {
		if _, ok := q["vote_average.gte"]; ok {
			t.Fatalf("TMDB vote_average prefilter sent for an IMDb filter: %v", q)
		}
	}
	tmdb.queries = nil
	tmdb.mu.Unlock()

	// Following next_page reads the rest without repeats; the last page has no next.
	res, err = svc.Discover(ctx, member, "movies", "", res.NextPage, filter, source)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Items) != 1 || res.Items[0].TMDBID != 81 || res.Page != 4 || res.NextPage != 0 || res.HasMore {
		t.Fatalf("last response = %+v", res)
	}

	// TMDB-only callers keep TMDB's own filtering, one page per response.
	res, err = svc.Discover(ctx, member, "movies", "", 1, filter, "tmdb")
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Items) != 20 || res.NextPage != 2 || !res.HasMore {
		t.Fatalf("tmdb-only = %d items, next %d", len(res.Items), res.NextPage)
	}
	tmdb.mu.Lock()
	last := tmdb.queries[len(tmdb.queries)-1]
	tmdb.mu.Unlock()
	if last["vote_average.gte"] != "8.0" {
		t.Fatalf("tmdb-only should filter at TMDB: %v", last)
	}
}

func equalInts(a, b []int) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
