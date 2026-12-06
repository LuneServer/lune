package library

import (
	"context"
	"errors"
	"path/filepath"
	"testing"

	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/store"
)

type votesFinderEnricher struct {
	metadata.Enricher
	fail  bool
	calls int
}

func (e *votesFinderEnricher) MovieVotes(context.Context, string) (int, bool, error) {
	e.calls++
	if e.fail {
		return 0, false, errors.New("offline")
	}
	return 640, true, nil
}

func (e *votesFinderEnricher) ShowVotes(context.Context, string) (float64, int, bool, error) {
	e.calls++
	return 8.1, 900, true, nil
}

func (e *votesFinderEnricher) SeasonEpisodeVotes(context.Context, string, int) (map[int]int, error) {
	e.calls++
	return map[int]int{1: 14}, nil
}

func TestBackfillRatingVotesRetriesUntilClean(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.CreateLibrary(ctx, store.Library{ID: "lib", Name: "Lib", Kind: "movies", RootPath: "/media"}); err != nil {
		t.Fatal(err)
	}
	season, number := 1, 1
	for _, it := range []store.MediaItem{
		{ID: "m", Kind: "movie", FilePath: "/media/m.mkv", TMDBID: "10", Rating: 7.2},
		{ID: "e", Kind: "episode", FilePath: "/media/e.mkv", TMDBID: "20", Rating: 8.4, SeriesTitle: "Show", SeasonNumber: &season, EpisodeNumber: &number},
	} {
		it.LibraryID, it.Title, it.SortTitle = "lib", it.ID, it.ID
		if err := st.UpsertMediaItem(ctx, it); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.SetShowRating(ctx, "20", 8.1, nil); err != nil {
		t.Fatal(err)
	}
	finder := &votesFinderEnricher{fail: true}
	svc := NewService(st, nil, nil)
	svc.enricher = finder

	if _, err := svc.BackfillRatingVotes(ctx); err != nil {
		t.Fatalf("offline pass: %v", err)
	}
	if done, _ := st.GetSetting(ctx, ratingVotesBackfillKey); done != "" {
		t.Fatal("a pass with a failed lookup must not set the marker")
	}
	finder.fail = false
	if n, err := svc.BackfillRatingVotes(ctx); err != nil || n != 1 {
		t.Fatalf("retry: lookups=%d err=%v (only the movie should be left)", n, err)
	}
	m, _ := st.GetMediaItem(ctx, "m")
	e, _ := st.GetMediaItem(ctx, "e")
	_, showVotes, _ := st.GetShowRating(ctx, "20")
	if m.RatingVotes == nil || *m.RatingVotes != 640 || e.RatingVotes == nil || *e.RatingVotes != 14 || showVotes == nil || *showVotes != 900 {
		t.Fatalf("votes: movie=%v episode=%v show=%v", m.RatingVotes, e.RatingVotes, showVotes)
	}
	calls := finder.calls
	if _, err := svc.BackfillRatingVotes(ctx); err != nil || finder.calls != calls {
		t.Fatalf("after completion: calls=%d (was %d) err=%v", finder.calls, calls, err)
	}
}
