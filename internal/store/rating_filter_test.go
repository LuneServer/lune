package store

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
)

// Vote counts are stored and exposed for display only: a series reports its show's own count,
// and rating filters stay strict on the primary source whatever the counts are.
func TestRatingVotesStoredForDisplay(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.CreateLibrary(ctx, Library{ID: "tv", Name: "TV", Kind: "shows", RootPath: "/tv"}); err != nil {
		t.Fatal(err)
	}
	n := func(v int) *int { return &v }
	season := 1
	for i, ep := range []struct {
		series, tmdb string
		votes        int
	}{{"Big", "100", 10}, {"Big", "100", 9}, {"Small", "200", 40}} {
		number := i + 1
		if err := st.UpsertMediaItem(ctx, MediaItem{
			ID: "e" + string(rune('1'+i)), LibraryID: "tv", Kind: "episode", FilePath: "/tv/" + string(rune('1'+i)) + ".mkv",
			Title: "Ep", SortTitle: "ep" + string(rune('1'+i)), SeriesTitle: ep.series, SeasonNumber: &season, EpisodeNumber: &number,
			TMDBID: ep.tmdb, Rating: 8, RatingVotes: n(ep.votes),
		}); err != nil {
			t.Fatal(err)
		}
	}
	if got, err := st.GetMediaItem(ctx, "e2"); err != nil || got.RatingVotes == nil || *got.RatingVotes != 9 {
		t.Fatalf("rating_votes round trip: %v err=%v", got.RatingVotes, err)
	}
	if err := st.SetShowRating(ctx, "100", 7.9, n(1200)); err != nil {
		t.Fatal(err)
	}
	// A nil count never erases a stored one.
	if err := st.SetShowRating(ctx, "100", 7.9, nil); err != nil {
		t.Fatal(err)
	}
	if r, v, err := st.GetShowRating(ctx, "100"); err != nil || r != 7.9 || v == nil || *v != 1200 {
		t.Fatalf("show rating = %v %v %v", r, v, err)
	}

	series, err := st.ListSeriesFiltered(ctx, SeriesListFilter{LibraryID: "tv"})
	if err != nil {
		t.Fatal(err)
	}
	votes := map[string]int{}
	for _, s := range series {
		if s.RatingVotes != nil {
			votes[s.Title] = *s.RatingVotes
		}
	}
	if votes["Big"] != 1200 || votes["Small"] != 40 {
		t.Fatalf("series votes = %v, want Big 1200 (show), Small 40 (episodes)", votes)
	}

	// Strict: with IMDb primary and no IMDb scores, min_rating keeps nothing, however many
	// TMDB votes a title has.
	items, _, err := st.ListMediaItems(ctx, MediaListFilter{LibraryID: "tv", Kind: "episode", MinRating: 7, RatingSource: "imdb", Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 0 {
		t.Fatalf("strict imdb filter kept %d episodes", len(items))
	}
}

func TestRatingVotesBackfillQueries(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.CreateLibrary(ctx, Library{ID: "m", Name: "M", Kind: "movies", RootPath: "/m"}); err != nil {
		t.Fatal(err)
	}
	season, number := 2, 3
	for _, it := range []MediaItem{
		{ID: "m1", Kind: "movie", FilePath: "/m/1.mkv", TMDBID: "1", Rating: 7},
		{ID: "m2", Kind: "movie", FilePath: "/m/2.mkv", TMDBID: "2"}, // no score: nothing to count
		{ID: "e1", Kind: "episode", FilePath: "/m/e1.mkv", TMDBID: "9", Rating: 8, SeriesTitle: "S", SeasonNumber: &season, EpisodeNumber: &number},
	} {
		it.LibraryID, it.Title, it.SortTitle = "m", it.ID, it.ID
		if err := st.UpsertMediaItem(ctx, it); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.SetShowRating(ctx, "9", 8.2, nil); err != nil {
		t.Fatal(err)
	}
	movies, _ := st.ListMoviesMissingRatingVotes(ctx)
	shows, _ := st.ListShowsMissingRatingVotes(ctx)
	seasons, _ := st.ListSeasonsMissingRatingVotes(ctx)
	if strings.Join(movies, ",") != "1" || strings.Join(shows, ",") != "9" || len(seasons) != 1 || seasons[0] != (RatingVotesSeason{"9", 2}) {
		t.Fatalf("missing: movies=%v shows=%v seasons=%v", movies, shows, seasons)
	}
	if err := st.SetMovieRatingVotes(ctx, "1", 321); err != nil {
		t.Fatal(err)
	}
	if err := st.SetShowRatingVotes(ctx, "9", 77); err != nil {
		t.Fatal(err)
	}
	if err := st.SetSeasonRatingVotes(ctx, "9", 2, map[int]int{3: 15, 4: 1}); err != nil {
		t.Fatal(err)
	}
	m1, _ := st.GetMediaItem(ctx, "m1")
	e1, _ := st.GetMediaItem(ctx, "e1")
	_, sv, _ := st.GetShowRating(ctx, "9")
	if m1.RatingVotes == nil || *m1.RatingVotes != 321 || e1.RatingVotes == nil || *e1.RatingVotes != 15 || sv == nil || *sv != 77 {
		t.Fatalf("votes: movie=%v episode=%v show=%v", m1.RatingVotes, e1.RatingVotes, sv)
	}
	movies, _ = st.ListMoviesMissingRatingVotes(ctx)
	seasons, _ = st.ListSeasonsMissingRatingVotes(ctx)
	if len(movies) != 0 || len(seasons) != 0 {
		t.Fatalf("still missing: %v %v", movies, seasons)
	}

	// A rescan with the same TMDB score keeps the count; an admin edit of the score drops it.
	m1.RatingVotes = nil
	if err := st.UpsertMediaItem(ctx, m1); err != nil {
		t.Fatal(err)
	}
	if again, _ := st.GetMediaItem(ctx, "m1"); again.RatingVotes == nil || *again.RatingVotes != 321 {
		t.Fatalf("rescan lost the vote count: %v", again.RatingVotes)
	}
	m1.Rating = 9
	if err := st.UpdateMediaItemMetadata(ctx, m1); err != nil {
		t.Fatal(err)
	}
	if edited, _ := st.GetMediaItem(ctx, "m1"); edited.RatingVotes != nil {
		t.Fatalf("hand-set score kept TMDB's vote count: %v", *edited.RatingVotes)
	}
}
