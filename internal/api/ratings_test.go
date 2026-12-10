package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/library"
	"github.com/LuneServer/lune/internal/ratings"
	"github.com/LuneServer/lune/internal/store"
	"github.com/LuneServer/lune/internal/stream"
)

type offlineTransport struct{}

func (offlineTransport) RoundTrip(*http.Request) (*http.Response, error) {
	return nil, errors.New("offline test")
}

func TestExternalRatingsAPIAndPreferences(t *testing.T) {
	ctx := context.Background()
	tmpDir := t.TempDir()
	st, err := store.Open(ctx, filepath.Join(tmpDir, "lune.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	authSvc := auth.NewService(st, nil)
	libSvc := library.NewService(st, nil, nil)
	streamSvc, err := stream.NewService(ctx, st, tmpDir, nil)
	if err != nil {
		t.Fatalf("stream service: %v", err)
	}
	defer streamSvc.Shutdown()

	handler := NewHandler(Dependencies{
		Config:  config.Config{DataDir: tmpDir, EdgeMode: "local"},
		Store:   st,
		Auth:    authSvc,
		Library: libSvc,
		Stream:  streamSvc,
		// Saving ratings settings starts a background sync; keep it off the network.
		Ratings: ratings.NewService(st, ratings.Options{
			DataDir:    tmpDir,
			HTTPClient: &http.Client{Transport: offlineTransport{}},
		}),
	})

	// Setup admin user.
	setupBody := `{"username":"admin","password":"Password123!","display_name":"Admin"}`
	req := httptest.NewRequest(http.MethodPost, "/api/v1/setup", bytes.NewBufferString(setupBody))
	setupFromLAN(req)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK && rec.Code != http.StatusCreated {
		t.Fatalf("setup failed: %d %s", rec.Code, rec.Body.String())
	}
	cookies := rec.Result().Cookies()
	if len(cookies) == 0 {
		t.Fatalf("expected session cookie from setup")
	}
	addAuth := func(r *http.Request) {
		for _, c := range cookies {
			r.AddCookie(c)
		}
		r.Header.Set("Origin", "http://example.com")
		r.Host = "example.com"
	}

	// 1. Default system/info exposes only ["imdb", "tmdb"].
	req = httptest.NewRequest(http.MethodGet, "/api/v1/system/info", nil)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("system/info failed: %d", rec.Code)
	}
	var sysInfo struct {
		AvailableRatingSources []string `json:"available_rating_sources"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &sysInfo); err != nil {
		t.Fatalf("decode system/info: %v", err)
	}
	if len(sysInfo.AvailableRatingSources) != 2 || sysInfo.AvailableRatingSources[0] != "imdb" || sysInfo.AvailableRatingSources[1] != "tmdb" {
		t.Fatalf("unexpected default available_rating_sources: %v", sysInfo.AvailableRatingSources)
	}

	// 2. Admin saves an MDBList API key -> system/info now exposes RT + Metacritic too.
	cfgBody := `{"imdb_enabled":true,"mdblist_api_key":"test-mdblist-key"}`
	req = httptest.NewRequest(http.MethodPut, "/api/v1/admin/ratings/config", bytes.NewBufferString(cfgBody))
	addAuth(req)
	req.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("update ratings config failed: %d %s", rec.Code, rec.Body.String())
	}

	req = httptest.NewRequest(http.MethodGet, "/api/v1/system/info", nil)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	_ = json.Unmarshal(rec.Body.Bytes(), &sysInfo)
	if len(sysInfo.AvailableRatingSources) != 5 {
		t.Fatalf("expected 5 rating sources after MDBList key added, got %v", sysInfo.AvailableRatingSources)
	}

	// 3. Seed a movie + cached external rating and verify item detail + continue watching include it.
	if err := st.CreateLibrary(ctx, store.Library{ID: "lib-movies", Name: "Movies", Kind: "movies", RootPath: "/media/movies"}); err != nil {
		t.Fatalf("create library: %v", err)
	}
	item := store.MediaItem{
		ID:         "item-dune",
		LibraryID:  "lib-movies",
		Kind:       "movie",
		FilePath:   "/media/movies/dune.mkv",
		FileSize:   2000,
		DurationMS: 7200000,
		Title:      "Dune",
		SortTitle:  "dune",
		TMDBID:     "438631",
		IMDBID:     "tt1160419",
		Rating:     7.8,
	}
	if err := st.UpsertMediaItem(ctx, item); err != nil {
		t.Fatalf("upsert movie: %v", err)
	}
	imdbVal := 8.0
	imdbVotes := 900000
	rtCritic := 83
	rtAud := 90
	meta := 74
	if err := st.UpsertMDBListRatings(ctx, []store.ExternalRating{{
		LookupKey:         "imdb:tt1160419",
		IMDbRating:        &imdbVal,
		IMDbVotes:         &imdbVotes,
		RTCritic:          &rtCritic,
		RTCriticCertified: true,
		RTAudience:        &rtAud,
		Metacritic:        &meta,
	}}); err != nil {
		t.Fatalf("upsert external ratings: %v", err)
	}

	// Mark in-progress so it appears in Continue Watching.
	req = httptest.NewRequest(http.MethodPut, "/api/v1/items/"+item.ID+"/progress", bytes.NewBufferString(`{"position_ms":600000}`))
	addAuth(req)
	req.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("update progress failed: %d %s", rec.Code, rec.Body.String())
	}

	// Check item detail.
	req = httptest.NewRequest(http.MethodGet, "/api/v1/items/"+item.ID, nil)
	addAuth(req)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("get item failed: %d", rec.Code)
	}
	var detail MediaItemDetailDTO
	if err := json.Unmarshal(rec.Body.Bytes(), &detail); err != nil {
		t.Fatalf("decode item detail: %v", err)
	}
	if detail.ExternalRatings == nil || detail.ExternalRatings.IMDb == nil || *detail.ExternalRatings.IMDb != 8.0 || detail.ExternalRatings.RTCritic == nil || *detail.ExternalRatings.RTCritic != 83 {
		t.Fatalf("unexpected detail external_ratings: %+v", detail.ExternalRatings)
	}

	// Check continue watching.
	req = httptest.NewRequest(http.MethodGet, "/api/v1/playback/continue", nil)
	addAuth(req)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("continue watching failed: %d", rec.Code)
	}
	var cw struct {
		Items []ContinueWatchingItemDTO `json:"items"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &cw); err != nil {
		t.Fatalf("decode continue watching: %v", err)
	}
	if len(cw.Items) != 1 || cw.Items[0].Item.ExternalRatings == nil || *cw.Items[0].Item.ExternalRatings.IMDb != 8.0 {
		t.Fatalf("expected external_ratings on continue watching item, got %+v", cw.Items)
	}

	// 4. Verify user preferences rating_sources default & update.
	req = httptest.NewRequest(http.MethodGet, "/api/v1/users/me", nil)
	addAuth(req)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("get me failed: %d", rec.Code)
	}
	var me struct {
		Preferences store.UserPreferences `json:"preferences"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &me); err != nil {
		t.Fatalf("decode me: %v", err)
	}
	if len(me.Preferences.RatingSources) != 1 || me.Preferences.RatingSources[0] != "imdb" {
		t.Fatalf("expected default rating_sources [imdb], got %v", me.Preferences.RatingSources)
	}

	// Update rating_sources to ["imdb", "rt_critic", "tmdb"].
	patchBody := `{"preferences":{"subtitles_enabled":false,"autoplay_next":true,"combine_next_up":true,"show_chapter_markers":true,"rating_sources":["imdb","rt_critic","tmdb"]}}`
	req = httptest.NewRequest(http.MethodPatch, "/api/v1/users/me", bytes.NewBufferString(patchBody))
	addAuth(req)
	req.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("patch me failed: %d %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &me); err != nil {
		t.Fatalf("decode patched me: %v", err)
	}
	if len(me.Preferences.RatingSources) != 3 || me.Preferences.RatingSources[1] != "rt_critic" {
		t.Fatalf("unexpected updated rating_sources: %v", me.Preferences.RatingSources)
	}
}

func TestRatingsSettingsChangeStartsSync(t *testing.T) {
	ctx := context.Background()
	tmpDir := t.TempDir()
	st, err := store.Open(ctx, filepath.Join(tmpDir, "lune.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	svc := ratings.NewService(st, ratings.Options{DataDir: tmpDir, HTTPClient: &http.Client{Transport: offlineTransport{}}})
	authSvc := auth.NewService(st, nil)
	handler := NewHandler(Dependencies{
		Config:  config.Config{DataDir: tmpDir, EdgeMode: "local"},
		Store:   st,
		Auth:    authSvc,
		Library: library.NewService(st, nil, nil),
		Ratings: svc,
	})

	req := httptest.NewRequest(http.MethodPost, "/api/v1/setup", bytes.NewBufferString(`{"username":"admin","password":"Password123!","display_name":"Admin"}`))
	setupFromLAN(req)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	cookies := rec.Result().Cookies()
	if len(cookies) == 0 {
		t.Fatalf("setup failed: %d %s", rec.Code, rec.Body.String())
	}
	put := func(body string) {
		t.Helper()
		req := httptest.NewRequest(http.MethodPut, "/api/v1/admin/ratings/config", bytes.NewBufferString(body))
		for _, c := range cookies {
			req.AddCookie(c)
		}
		req.Header.Set("Origin", "http://example.com")
		req.Header.Set("Content-Type", "application/json")
		req.Host = "example.com"
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("update ratings config: %d %s", rec.Code, rec.Body.String())
		}
	}
	synced := func(wait time.Duration) bool {
		for deadline := time.Now().Add(wait); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
			if st := svc.Status(ctx); st.LastSync != nil && !st.Running {
				return true
			}
		}
		return false
	}

	put(`{"imdb_enabled":false}`)
	if synced(200 * time.Millisecond) {
		t.Fatal("turning IMDb off should not start a sync")
	}
	put(`{"imdb_enabled":true}`)
	if !synced(5 * time.Second) {
		t.Fatal("turning IMDb on should start a sync")
	}
}

// An episode is rated by its own IMDb ID, never by its series', and a series' TMDB score is
// the show's rather than its best episode's.
func TestEpisodesAreRatedByTheirOwnID(t *testing.T) {
	ctx := context.Background()
	tmpDir := t.TempDir()
	st, err := store.Open(ctx, filepath.Join(tmpDir, "lune.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()
	handler := NewHandler(Dependencies{
		Config:  config.Config{DataDir: tmpDir, EdgeMode: "local"},
		Store:   st,
		Auth:    auth.NewService(st, nil),
		Library: library.NewService(st, nil, nil),
	})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/setup", bytes.NewBufferString(`{"username":"admin","password":"Password123!","display_name":"Admin"}`))
	setupFromLAN(req)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	cookies := rec.Result().Cookies()

	if err := st.CreateLibrary(ctx, store.Library{ID: "tv", Name: "TV", Kind: "shows", RootPath: "/media/tv"}); err != nil {
		t.Fatal(err)
	}
	season := 1
	for i, own := range []string{"tt0000001", "tt0000002", ""} {
		number := i + 1
		if err := st.UpsertMediaItem(ctx, store.MediaItem{
			ID: fmt.Sprintf("e%d", number), LibraryID: "tv", Kind: "episode",
			FilePath: fmt.Sprintf("/media/tv/e%d.mkv", number), Title: "Episode", SortTitle: "episode",
			SeriesTitle: "Show", SeasonNumber: &season, EpisodeNumber: &number,
			TMDBID: "100", IMDBID: "tt9999999", EpisodeIMDBID: own, Rating: 9.9, GenresJSON: `["Drama"]`,
		}); err != nil {
			t.Fatal(err)
		}
	}
	score := func(v float64) *float64 { return &v }
	if err := st.UpsertIMDbRatings(ctx, []store.ExternalRating{
		{LookupKey: "imdb:tt9999999", IMDbRating: score(8.0)},
		{LookupKey: "imdb:tt0000001", IMDbRating: score(6.1)},
		{LookupKey: "imdb:tt0000002", IMDbRating: score(7.2)},
	}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetShowRating(ctx, "100", 7.5, nil); err != nil {
		t.Fatal(err)
	}

	get := func(path string, out any) {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, path, nil)
		for _, c := range cookies {
			req.AddCookie(c)
		}
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", path, rec.Code, rec.Body.String())
		}
		if err := json.Unmarshal(rec.Body.Bytes(), out); err != nil {
			t.Fatal(err)
		}
	}
	imdb := func(r *ExternalRatingsDTO) float64 {
		if r == nil || r.IMDb == nil {
			return 0
		}
		return *r.IMDb
	}

	var detail struct {
		Rating          float64             `json:"rating"`
		ExternalRatings *ExternalRatingsDTO `json:"external_ratings"`
		Seasons         []SeriesSeasonDTO   `json:"seasons"`
	}
	get("/api/v1/series/detail?library_id=tv&title=Show", &detail)
	if imdb(detail.ExternalRatings) != 8.0 || detail.Rating != 7.5 {
		t.Fatalf("series: imdb=%v tmdb=%v", imdb(detail.ExternalRatings), detail.Rating)
	}
	eps := detail.Seasons[0].Episodes
	for i, want := range []float64{6.1, 7.2, 0} {
		if got := imdb(eps[i].Item.ExternalRatings); got != want {
			t.Fatalf("episode %d imdb=%v, want %v", i+1, got, want)
		}
	}

	var next struct {
		NextItem MediaItemSummaryDTO `json:"next_item"`
	}
	get("/api/v1/items/e1/next", &next)
	if imdb(next.NextItem.ExternalRatings) != 7.2 {
		t.Fatalf("next episode imdb=%v", imdb(next.NextItem.ExternalRatings))
	}
	var item MediaItemDetailDTO
	get("/api/v1/items/e3", &item)
	if item.ExternalRatings != nil {
		t.Fatalf("episode without its own ID borrowed a rating: %+v", item.ExternalRatings)
	}

	var list struct {
		Series []SeriesSummaryDTO `json:"series"`
	}
	get("/api/v1/series?library_id=tv", &list)
	if len(list.Series) != 1 || list.Series[0].Rating != 7.5 {
		t.Fatalf("series list: %+v", list.Series)
	}

	// Every list a client draws a score on carries the ratings, not only the browse grids.
	if err := st.UpsertMediaItem(ctx, store.MediaItem{
		ID: "other", LibraryID: "tv", Kind: "episode", FilePath: "/media/tv/other.mkv",
		Title: "Pilot", SortTitle: "pilot", SeriesTitle: "Other", SeasonNumber: &season, EpisodeNumber: &season,
		TMDBID: "200", IMDBID: "tt8888888", Rating: 5, GenresJSON: `["Drama"]`,
	}); err != nil {
		t.Fatal(err)
	}
	var similar struct {
		Series []SeriesSummaryDTO `json:"series"`
	}
	get("/api/v1/items/other/similar", &similar)
	if len(similar.Series) != 1 || similar.Series[0].Rating != 7.5 || imdb(similar.Series[0].ExternalRatings) != 8.0 {
		t.Fatalf("similar series: %+v", similar.Series)
	}
	req = httptest.NewRequest(http.MethodPut, "/api/v1/users/me/watchlist/e1", nil)
	for _, c := range cookies {
		req.AddCookie(c)
	}
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	var watchlist struct {
		Items []MediaItemSummaryDTO `json:"items"`
	}
	get("/api/v1/users/me/watchlist", &watchlist)
	if len(watchlist.Items) != 1 || imdb(watchlist.Items[0].ExternalRatings) != 6.1 {
		t.Fatalf("watchlist (put %d): %+v", rec.Code, watchlist.Items)
	}

	// Rating filters and sorting use the user's source (IMDb by default), not the TMDB score.
	titles := func(path string) string {
		var page struct {
			Items  []MediaItemSummaryDTO `json:"items"`
			Series []SeriesSummaryDTO    `json:"series"`
		}
		get(path, &page)
		var got []string
		for _, it := range page.Items {
			got = append(got, it.ID)
		}
		for _, s := range page.Series {
			got = append(got, s.Title)
		}
		return strings.Join(got, ",")
	}
	if err := st.UpsertIMDbRatings(ctx, []store.ExternalRating{{LookupKey: "imdb:tt8888888", IMDbRating: score(9.1)}}); err != nil {
		t.Fatal(err)
	}
	// Show: IMDb 8.0, TMDB 7.5. Other: IMDb 9.1, TMDB 5.
	for path, want := range map[string]string{
		"/api/v1/series?min_rating=7.8&sort=rating":           "Other,Show",
		"/api/v1/series?min_rating=9":                         "Other",
		"/api/v1/items?kind=episode&min_rating=7":             "e2",
		"/api/v1/items?kind=episode&min_rating=6&sort=rating": "e2,e1", // the pilot has no score of its own
	} {
		if got := titles(path); got != want {
			t.Fatalf("%s = %q, want %q", path, got, want)
		}
	}
	req = httptest.NewRequest(http.MethodPatch, "/api/v1/users/me", strings.NewReader(`{"preferences":{"autoplay_next":true,"subtitles_enabled":false,"rating_sources":["tmdb"]}}`))
	req.Header.Set("Content-Type", "application/json")
	for _, c := range cookies {
		req.AddCookie(c)
	}
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if got := titles("/api/v1/series?min_rating=7"); got != "Show" {
		t.Fatalf("TMDB filter = %q (patch %d %s)", got, rec.Code, rec.Body.String())
	}

	targets, err := st.ListDistinctRatingTargets(ctx)
	if err != nil || len(targets) != 4 {
		t.Fatalf("targets=%+v err=%v", targets, err)
	}
}
