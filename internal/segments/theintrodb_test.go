package segments

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/store"
)

func i64p(v int64) *int64 { return &v }

// fakeProvider is a Provider whose payload is its timestamps as JSON.
type fakeProvider struct {
	source string
	delay  time.Duration
	found  []Timestamp
	calls  atomic.Int32
}

func (f *fakeProvider) Source() string { return f.source }

func (f *fakeProvider) Key(item store.MediaItem) (string, bool) {
	return f.source + ":" + item.ID, true
}

func (f *fakeProvider) Fetch(ctx context.Context, _ store.MediaItem) (string, error) {
	f.calls.Add(1)
	if f.delay > 0 {
		select {
		case <-time.After(f.delay):
		case <-ctx.Done():
			return "", ctx.Err()
		}
	}
	b, err := json.Marshal(f.found)
	return string(b), err
}

func (f *fakeProvider) Decode(payload string) ([]Timestamp, error) {
	var out []Timestamp
	err := json.Unmarshal([]byte(payload), &out)
	return out, err
}

func tidbEpisode() store.MediaItem {
	item := episode()
	item.TMDBID = "1396"
	return item
}

func TestTheIntroDBClientMedia(t *testing.T) {
	var gotQuery atomic.Value
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotQuery.Store(r.URL.RawQuery)
		if r.URL.Path != "/v4/media" {
			http.NotFound(w, r)
			return
		}
		q := r.URL.Query()
		switch {
		case q.Get("episode") == "99":
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"error":"media not found for provided season/episode","code":"episode_not_found"}`))
		case q.Get("episode") == "98":
			http.Error(w, `{"error":"Season 1 Episode 98 does not exist on TVDB for this show (order: default)"}`, http.StatusBadRequest)
		case q.Get("episode") == "50":
			http.Error(w, `{"error":"rate limited"}`, http.StatusTooManyRequests)
		default:
			_, _ = w.Write([]byte(`{"tvdb_id":81189,"type":"tv","season":1,"episode":2,"group_duration_ms":2830000,
				"intro":[{"start_ms":null,"end_ms":23000,"confidence":0.8,"submission_count":12},{"start_ms":228632,"end_ms":246528}],
				"credits":[{"start_ms":2700000,"end_ms":null}],
				"preview":[{"start_ms":2790000,"end_ms":2815000}]}`))
		}
	}))
	defer srv.Close()
	c := NewTheIntroDBClient("Lune/test")
	c.BaseURL = srv.URL + "/v4"

	item := tidbEpisode()
	payload, err := c.Fetch(context.Background(), item)
	if err != nil {
		t.Fatalf("Fetch: %v", err)
	}
	q := gotQuery.Load().(string)
	want := "details=true&duration_ms=2820000&episode=2&season=1&tmdb_id=1396"
	if q != want {
		t.Fatalf("query = %q, want %q", q, want)
	}
	found, err := c.Decode(payload)
	if err != nil {
		t.Fatalf("Decode: %v", err)
	}
	// Recap, intro, outro (credits), preview order; null start = 0, null end stays nil.
	if len(found) != 4 {
		t.Fatalf("timestamps = %+v", found)
	}
	if found[0].Kind != KindIntro || found[0].StartMS != 0 || found[0].EndMS == nil || *found[0].EndMS != 23000 {
		t.Fatalf("first intro = %+v", found[0])
	}
	if found[2].Kind != KindOutro || found[2].StartMS != 2700000 || found[2].EndMS != nil {
		t.Fatalf("credits = %+v", found[2])
	}
	if found[3].Kind != KindPreview {
		t.Fatalf("preview = %+v", found[3])
	}

	// 404 is a cached miss, not an error.
	missing := item
	missing.EpisodeNumber = intp(99)
	payload, err = c.Fetch(context.Background(), missing)
	if err != nil {
		t.Fatalf("404 Fetch: %v", err)
	}
	if found, _ := c.Decode(payload); len(found) != 0 {
		t.Fatalf("404 timestamps = %+v", found)
	}
	// 400 (no such episode on TVDB) is a cached miss too.
	missing.EpisodeNumber = intp(98)
	if payload, err = c.Fetch(context.Background(), missing); err != nil {
		t.Fatalf("400 Fetch: %v", err)
	}
	if found, _ := c.Decode(payload); len(found) != 0 {
		t.Fatalf("400 timestamps = %+v", found)
	}
	// Anything else (here a 429) is an error so the key backs off.
	limited := item
	limited.EpisodeNumber = intp(50)
	if _, err := c.Fetch(context.Background(), limited); err == nil {
		t.Fatal("expected an error for HTTP 429")
	}
}

func TestTheIntroDBDropsOtherReleaseVersion(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// TheIntroDB fell back to a cut 10 minutes longer than ours.
		_, _ = w.Write([]byte(`{"type":"tv","group_duration_ms":3420000,"intro":[{"start_ms":1000,"end_ms":50000}]}`))
	}))
	defer srv.Close()
	c := NewTheIntroDBClient("")
	c.BaseURL = srv.URL
	payload, err := c.Fetch(context.Background(), tidbEpisode())
	if err != nil {
		t.Fatalf("Fetch: %v", err)
	}
	if found, _ := c.Decode(payload); len(found) != 0 {
		t.Fatalf("timestamps from another release version = %+v", found)
	}
}

func TestTheIntroDBKeyAndAddressing(t *testing.T) {
	c := NewTheIntroDBClient("")
	if key, ok := c.Key(tidbEpisode()); !ok || key != "theintrodb:tmdb_id:1396:1:2:47m" {
		t.Fatalf("tmdb key = %q ok=%v", key, ok)
	}
	// No TMDB ID: fall back to the IMDb ID.
	if key, ok := c.Key(episode()); !ok || key != "theintrodb:imdb_id:tt0903747:1:2:47m" {
		t.Fatalf("imdb key = %q ok=%v", key, ok)
	}
	movie := store.MediaItem{Kind: "movie", TMDBID: "27205", DurationMS: 8_880_000}
	if key, ok := c.Key(movie); !ok || key != "theintrodb:tmdb_id:27205:movie:148m" {
		t.Fatalf("movie key = %q ok=%v", key, ok)
	}
	for _, item := range []store.MediaItem{
		{Kind: "movie"},
		{Kind: "movie", TMDBID: "abc"},
		{Kind: "episode", TMDBID: "1396"},
		{Kind: "track", TMDBID: "1396"},
	} {
		if _, ok := c.Key(item); ok {
			t.Errorf("Key(%+v) should not be ok", item)
		}
	}
}

func TestResolveProviderPriority(t *testing.T) {
	dur := episode().DurationMS
	tidb := &fakeProvider{source: SourceTheIntroDB, found: []Timestamp{
		{Kind: KindIntro, StartMS: 0, EndMS: i64p(23000)},
		{Kind: KindIntro, StartMS: 20000, EndMS: i64p(40000)},   // overlaps the first: merged
		{Kind: KindIntro, StartMS: 228000, EndMS: i64p(246000)}, // second intro: kept
		{Kind: KindOutro, StartMS: dur - 60000, EndMS: nil},     // to the end
	}}
	idb := &fakeProvider{source: SourceIntroDB, found: []Timestamp{
		{Kind: KindIntro, StartMS: 5000, EndMS: i64p(60000)}, // TheIntroDB already has intros
		{Kind: KindRecap, StartMS: 0, EndMS: i64p(4000)},     // TheIntroDB has none: used
	}}
	r := NewResolver(newMemCache(), nil, tidb, idb)
	chapters := []metadata.ChapterInfo{{Kind: "preview", StartMS: dur - 30000, EndMS: dur}}
	segs := r.Resolve(context.Background(), episode(), chapters)
	want := []Segment{
		{Kind: KindIntro, StartMS: 0, EndMS: 40000, Source: SourceTheIntroDB},
		{Kind: KindRecap, StartMS: 0, EndMS: 4000, Source: SourceIntroDB},
		{Kind: KindIntro, StartMS: 228000, EndMS: 246000, Source: SourceTheIntroDB},
		{Kind: KindOutro, StartMS: dur - 60000, EndMS: dur, Source: SourceTheIntroDB},
		{Kind: KindPreview, StartMS: dur - 30000, EndMS: dur, Source: SourceChapter},
	}
	if len(segs) != len(want) {
		t.Fatalf("segments = %+v", segs)
	}
	for i := range want {
		if segs[i] != want[i] {
			t.Fatalf("segment %d = %+v, want %+v", i, segs[i], want[i])
		}
	}
}

func TestResolveOpenEndWithoutDurationIsDropped(t *testing.T) {
	p := &fakeProvider{source: SourceTheIntroDB, found: []Timestamp{{Kind: KindOutro, StartMS: 1000}}}
	item := episode()
	item.DurationMS = 0
	if segs := NewResolver(newMemCache(), nil, p).Resolve(context.Background(), item, nil); len(segs) != 0 {
		t.Fatalf("segments = %+v", segs)
	}
}

func TestResolveWaitsForProvidersInParallel(t *testing.T) {
	a := &fakeProvider{source: SourceTheIntroDB, delay: 150 * time.Millisecond,
		found: []Timestamp{{Kind: KindIntro, StartMS: 1000, EndMS: i64p(50000)}}}
	b := &fakeProvider{source: SourceIntroDB, delay: 150 * time.Millisecond,
		found: []Timestamp{{Kind: KindRecap, StartMS: 60000, EndMS: i64p(90000)}}}
	r := NewResolver(newMemCache(), nil, a, b)
	r.waitBudget = 400 * time.Millisecond
	start := time.Now()
	segs := r.Resolve(context.Background(), episode(), nil)
	if elapsed := time.Since(start); elapsed > 280*time.Millisecond {
		t.Fatalf("Resolve took %v: lookups ran one after another", elapsed)
	}
	if len(segs) != 2 {
		t.Fatalf("segments = %+v", segs)
	}
}

func TestResolveSharesOneDeadlineAndUsesWhatArrived(t *testing.T) {
	fast := &fakeProvider{source: SourceIntroDB,
		found: []Timestamp{{Kind: KindIntro, StartMS: 1000, EndMS: i64p(50000)}}}
	slow := &fakeProvider{source: SourceTheIntroDB, delay: 400 * time.Millisecond,
		found: []Timestamp{{Kind: KindIntro, StartMS: 2000, EndMS: i64p(52000)}}}
	slower := &fakeProvider{source: "third", delay: 400 * time.Millisecond}
	// The slow provider has priority, but it misses the deadline: the fast one's intro is used.
	r := NewResolver(newMemCache(), nil, slow, slower, fast)
	r.waitBudget = 60 * time.Millisecond
	start := time.Now()
	segs := r.Resolve(context.Background(), episode(), nil)
	if elapsed := time.Since(start); elapsed > 250*time.Millisecond {
		t.Fatalf("Resolve took %v with a 60ms budget", elapsed)
	}
	if len(segs) != 1 || segs[0].Source != SourceIntroDB {
		t.Fatalf("segments = %+v", segs)
	}
	// Once the slow lookup is cached, its intro wins.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		segs = r.Resolve(context.Background(), episode(), nil)
		if len(segs) == 1 && segs[0].Source == SourceTheIntroDB {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("slow provider never took over: %+v", segs)
}

func TestPrefetchWarmsEveryProvider(t *testing.T) {
	a := &fakeProvider{source: SourceTheIntroDB}
	b := &fakeProvider{source: SourceIntroDB}
	r := NewResolver(newMemCache(), nil, a, b)
	r.Prefetch(episode())
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) && (a.calls.Load() == 0 || b.calls.Load() == 0) {
		time.Sleep(5 * time.Millisecond)
	}
	if a.calls.Load() != 1 || b.calls.Load() != 1 {
		t.Fatalf("prefetch calls = %d, %d", a.calls.Load(), b.calls.Load())
	}
}
