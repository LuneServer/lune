package library

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/store"
)

type idFinderEnricher struct {
	metadata.Enricher
	fail  bool
	calls int
}

func (e *idFinderEnricher) EpisodeIMDBID(context.Context, string, int, int) (string, error) {
	e.calls++
	if e.fail {
		return "", errors.New("offline")
	}
	return "tt0000001", nil
}

func (e *idFinderEnricher) ShowRating(context.Context, string) (float64, error) { return 7.5, nil }

func TestBackfillEpisodeIDsRetriesUntilClean(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.CreateLibrary(ctx, store.Library{ID: "tv", Name: "TV", Kind: "shows", RootPath: "/media/tv"}); err != nil {
		t.Fatal(err)
	}
	season, number := 1, 1
	item := store.MediaItem{ID: "e1", LibraryID: "tv", Kind: "episode", FilePath: "/media/tv/e1.mkv", Title: "One",
		SortTitle: "one", SeriesTitle: "Show", SeasonNumber: &season, EpisodeNumber: &number, TMDBID: "100"}
	if err := st.UpsertMediaItem(ctx, item); err != nil {
		t.Fatal(err)
	}
	finder := &idFinderEnricher{fail: true}
	svc := NewService(st, nil, nil)
	svc.enricher = finder

	if added, err := svc.BackfillEpisodeIDs(ctx); err != nil || added != 0 {
		t.Fatalf("offline: added=%d err=%v", added, err)
	}
	finder.fail = false
	if added, err := svc.BackfillEpisodeIDs(ctx); err != nil || added != 1 {
		t.Fatalf("retry: added=%d err=%v", added, err)
	}
	if _, err := svc.BackfillEpisodeIDs(ctx); err != nil || finder.calls != 2 {
		t.Fatalf("after completion: calls=%d err=%v", finder.calls, err)
	}

	// A rescan whose lookup failed keeps the ID; a different episode in the same row does not.
	if err := st.UpsertMediaItem(ctx, item); err != nil {
		t.Fatal(err)
	}
	if got, _ := st.GetMediaItem(ctx, "e1"); got.EpisodeIMDBID != "tt0000001" {
		t.Fatalf("ID lost on rescan: %q", got.EpisodeIMDBID)
	}
	other := 2
	item.EpisodeNumber = &other
	if err := st.UpsertMediaItem(ctx, item); err != nil {
		t.Fatal(err)
	}
	if got, _ := st.GetMediaItem(ctx, "e1"); got.EpisodeIMDBID != "" {
		t.Fatalf("stale ID kept: %q", got.EpisodeIMDBID)
	}
	if r, _, _ := st.GetShowRating(ctx, "100"); r != 7.5 {
		t.Fatalf("show rating=%v", r)
	}
}

func TestRetryEpisodeIDsAsksOnlyAboutRecentEpisodes(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.CreateLibrary(ctx, store.Library{ID: "tv", Name: "TV", Kind: "shows", RootPath: "/media/tv"}); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)
	add := func(id string, number int, aired, imdbID string) {
		t.Helper()
		season := 1
		if err := st.UpsertMediaItem(ctx, store.MediaItem{ID: id, LibraryID: "tv", Kind: "episode",
			FilePath: "/media/tv/" + id + ".mkv", Title: id, SortTitle: id, SeriesTitle: "Show", SeasonNumber: &season,
			EpisodeNumber: &number, TMDBID: "100", ReleaseDate: aired, EpisodeIMDBID: imdbID}); err != nil {
			t.Fatal(err)
		}
	}
	add("recent", 1, now.AddDate(0, 0, -7).Format("2006-01-02"), "")
	add("old", 2, now.AddDate(-1, 0, 0).Format("2006-01-02"), "")
	add("known", 3, now.AddDate(0, 0, -7).Format("2006-01-02"), "tt9999999")

	finder := &idFinderEnricher{fail: true}
	svc := NewService(st, nil, nil)
	svc.enricher = finder
	svc.now = func() time.Time { return now }

	if added, err := svc.RetryEpisodeIDs(ctx); err == nil || added != 0 {
		t.Fatalf("offline: added=%d err=%v", added, err)
	}
	finder.fail = false
	if added, err := svc.RetryEpisodeIDs(ctx); err != nil || added != 1 {
		t.Fatalf("retry: added=%d err=%v", added, err)
	}
	if _, err := svc.RetryEpisodeIDs(ctx); err != nil || finder.calls != 2 {
		t.Fatalf("nothing left: calls=%d err=%v", finder.calls, err)
	}
	for id, want := range map[string]string{"recent": "tt0000001", "old": "", "known": "tt9999999"} {
		got, err := st.GetMediaItem(ctx, id)
		if err != nil || got.EpisodeIMDBID != want {
			t.Fatalf("%s: id=%q want %q err=%v", id, got.EpisodeIMDBID, want, err)
		}
	}
}
