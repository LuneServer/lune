package store

import (
	"context"
	"fmt"
	"slices"
	"testing"
	"time"
)

// historyViewerStore has two libraries and a user who has played everything in items.
func historyViewerStore(t *testing.T, items []MediaItem) *Store {
	t.Helper()
	ctx := context.Background()
	s := openTestStore(t)
	for _, id := range []string{"open", "closed"} {
		if err := s.CreateLibrary(ctx, Library{ID: id, Name: id, Kind: "movies", RootPath: "/media/" + id}); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.CreateUser(ctx, User{ID: "u", Username: "viewer", PasswordHash: "hash", Role: "member", AllLibraries: true}); err != nil {
		t.Fatal(err)
	}
	if err := s.UpsertMediaItemsBatch(ctx, items); err != nil {
		t.Fatal(err)
	}
	start := time.Date(2026, 12, 1, 20, 0, 0, 0, time.UTC)
	for i, item := range items {
		for beat := range 7 {
			if err := s.RecordHistoryHeartbeat(ctx, HistoryHeartbeat{SessionID: "s-" + item.ID, UserID: "u", Item: item, ClientName: "On " + item.ID,
				PositionMS: int64(beat) * 10_000, At: start.Add(time.Duration(i)*time.Hour + time.Duration(beat)*10*time.Second)}); err != nil {
				t.Fatal(err)
			}
		}
	}
	return s
}

func histFilm(id, lib, title, rating string) MediaItem {
	year := 1979
	return MediaItem{ID: id, LibraryID: lib, Kind: "movie", Title: title, SortTitle: title, Year: &year, ContentRating: rating,
		FilePath: "/media/" + lib + "/" + id + ".mkv", DurationMS: 6_000_000}
}

func histEpisode(id, lib, series, rating string, n int) MediaItem {
	season := 1
	return MediaItem{ID: id, LibraryID: lib, Kind: "episode", Title: "Ep " + id, SortTitle: series, SeriesTitle: series, SeasonNumber: &season, EpisodeNumber: &n,
		ContentRating: rating, FilePath: "/media/" + lib + "/" + id + ".mkv", DurationMS: 1_800_000}
}

func TestHiddenHistoryItems(t *testing.T) {
	ctx := context.Background()
	s := historyViewerStore(t, []MediaItem{
		histFilm("ok", "open", "Paddington", "PG"),
		histFilm("adult", "open", "Alien", "R"),
		histFilm("unrated", "open", "Home Video", ""),
		histFilm("moved", "open", "Moved Film", "PG"),
		// Deleted below. Another copy, the rest of a series or a locked rating can outlive them.
		histFilm("gone", "open", "Gone", "R"),
		histFilm("old-copy", "open", "Heat", "R"),
		histFilm("ok-copy", "open", "Up", "PG"),
		histEpisode("adult-ep", "open", "Dark Show", "TV-MA", 1),
		histEpisode("ok-ep", "open", "Kind Show", "TV-G", 1),
		histEpisode("locked-ep", "open", "Locked Show", "TV-G", 1),
		histEpisode("shifted-ep", "open", "Shifted Show", "TV-G", 1),
	})
	if _, err := s.DeleteMediaItemsByIDs(ctx, []string{"gone", "old-copy", "ok-copy", "adult-ep", "ok-ep", "locked-ep", "shifted-ep"}); err != nil {
		t.Fatal(err)
	}
	moved := histFilm("moved", "closed", "Moved Film", "PG")
	moved.FilePath = "/media/open/moved.mkv"
	if err := s.UpsertMediaItemsBatch(ctx, []MediaItem{
		moved,
		histFilm("new-copy", "open", "heat", "R"),
		histFilm("up-adult-cut", "open", "Up", "R"),
		histFilm("up-again", "open", "Up", "PG"),
		histEpisode("adult-ep2", "open", "dark show", "TV-MA", 2),
		histEpisode("ok-ep2", "open", "Kind Show", "TV-G", 2),
		histEpisode("shifted-ep2", "closed", "Shifted Show", "TV-G", 1),
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SaveSeriesOverride(ctx, SeriesOverride{ID: "o", LibraryID: "open", SeriesTitle: "Locked Show", ContentRating: "TV-MA", LockedFields: []string{"content_rating"}}); err != nil {
		t.Fatal(err)
	}

	for _, c := range []struct {
		name   string
		viewer HistoryViewer
		want   []string
	}{
		{"no limits", HistoryViewer{UserID: "u"}, nil},
		{"age limit", HistoryViewer{UserID: "u", MaxContentRating: "PG"}, []string{"adult", "adult-ep", "locked-ep", "old-copy", "unrated"}},
		{"one library", HistoryViewer{UserID: "u", RestrictLibraries: true, LibraryIDs: []string{"open"}}, []string{"moved", "shifted-ep"}},
		{"another user", HistoryViewer{UserID: "someone", MaxContentRating: "G"}, nil},
	} {
		got, err := s.HiddenHistoryItems(ctx, c.viewer)
		slices.Sort(got)
		if err != nil || !slices.Equal(got, c.want) {
			t.Errorf("%s: hidden = %v, want %v (%v)", c.name, got, c.want, err)
		}
	}
}

// A deleted film is matched to what is left by kind, title and year, folding only A to Z.
func TestHiddenHistoryMatchesDeletedFilms(t *testing.T) {
	ctx := context.Background()
	film := func(id, title string, year int) MediaItem {
		f := histFilm(id, "open", title, "R")
		f.Year = nil
		if year != 0 {
			f.Year = &year
		}
		return f
	}
	gone := []MediaItem{
		film("same-year", "Solaris", 1972), film("other-year", "Dune", 1984), film("no-year", "Ran", 0),
		film("left-no-year", "Heat", 1995), film("accent", "ÉLAN", 0), film("nothing-left", "Alone", 1990),
	}
	s := historyViewerStore(t, gone)
	var ids []string
	for _, g := range gone {
		ids = append(ids, g.ID)
	}
	if _, err := s.DeleteMediaItemsByIDs(ctx, ids); err != nil {
		t.Fatal(err)
	}
	if err := s.UpsertMediaItemsBatch(ctx, []MediaItem{
		film("a", "SOLARIS", 1972), film("b", "Dune", 2021), film("c", "ran", 1985), film("d", "Heat", 0), film("e", "élan", 0),
	}); err != nil {
		t.Fatal(err)
	}
	got, err := s.HiddenHistoryItems(ctx, HistoryViewer{UserID: "u", MaxContentRating: "PG"})
	slices.Sort(got)
	if want := []string{"left-no-year", "no-year", "same-year"}; err != nil || !slices.Equal(got, want) {
		t.Errorf("hidden = %v, want %v (%v)", got, want, err)
	}
}

// The time taken must not grow with deleted films times films in the catalog: compared pair by pair,
// this many take far longer than the deadline.
func TestHiddenHistoryItemsInALargeLibrary(t *testing.T) {
	ctx := context.Background()
	const films, deleted = 6000, 1500
	var old, left []MediaItem
	var ids []string
	for i := range films {
		title := fmt.Sprintf("Film %d", i)
		if i < deleted {
			old = append(old, histFilm(fmt.Sprintf("old%d", i), "open", title, "R"))
			ids = append(ids, old[i].ID)
		}
		left = append(left, histFilm(fmt.Sprintf("new%d", i), "open", title, "R"))
	}
	s := historyViewerStore(t, old)
	if _, err := s.DeleteMediaItemsByIDs(ctx, ids); err != nil {
		t.Fatal(err)
	}
	if err := s.UpsertMediaItemsBatch(ctx, left); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	got, err := s.HiddenHistoryItems(ctx, HistoryViewer{UserID: "u", MaxContentRating: "PG"})
	if err != nil || len(got) != deleted {
		t.Errorf("hidden %d of %d (%v)", len(got), deleted, err)
	}
}

// Every figure leaves hidden titles out, and nothing is lost for when access returns.
func TestHistoryFilterHidesItemsEverywhere(t *testing.T) {
	ctx := context.Background()
	s := historyViewerStore(t, []MediaItem{histFilm("ok", "open", "Paddington", "PG"), histFilm("adult", "open", "Alien", "R")})
	f := HistoryFilter{UserID: "u", HiddenItemIDs: []string{"adult"}}
	if list, total, err := s.ListPlaybackHistory(ctx, f, HistorySort{}, 10, 0); err != nil || total != 1 || len(list) != 1 || list[0].ItemID != "ok" {
		t.Fatalf("list = %+v total %d (%v)", list, total, err)
	}
	search := f
	search.Search = "alien"
	if _, total, _ := s.ListPlaybackHistory(ctx, search, HistorySort{}, 10, 0); total != 0 {
		t.Fatalf("search found %d hidden plays", total)
	}
	st, err := s.PlaybackHistoryStats(ctx, f, false)
	if err != nil || st.Plays != 1 || st.UniqueItems != 1 || len(st.TopTitles) != 1 || len(st.ByClient) != 1 {
		t.Fatalf("stats = %+v (%v)", st, err)
	}
	inDays, inHeatmap := 0, 0
	for _, d := range st.Daily {
		inDays += d.Plays
	}
	for _, day := range st.Heatmap {
		for _, n := range day {
			inHeatmap += n
		}
	}
	if inDays != 1 || inHeatmap != 1 {
		t.Fatalf("days hold %d plays and the heatmap %d, want 1", inDays, inHeatmap)
	}
	if opts, err := s.PlaybackHistoryOptions(ctx, f, false); err != nil || !slices.Equal(opts.Clients, []string{"On ok"}) {
		t.Fatalf("clients = %v (%v)", opts.Clients, err)
	}
	if _, total, _ := s.ListPlaybackHistory(ctx, HistoryFilter{UserID: "u"}, HistorySort{}, 10, 0); total != 2 {
		t.Fatalf("plays kept = %d, want 2", total)
	}
}

// India is 5½ hours ahead: a play just after midnight belongs to the new day there.
func TestHistoryDaysInHalfHourZones(t *testing.T) {
	kolkata, err := time.LoadLocation("Asia/Kolkata")
	if err != nil {
		t.Skipf("no tzdata: %v", err)
	}
	ctx := context.Background()
	s := historyViewerStore(t, nil)
	start := time.Date(2026, 12, 10, 0, 5, 0, 0, kolkata)
	for i := range 7 {
		if err := s.RecordHistoryHeartbeat(ctx, HistoryHeartbeat{SessionID: "s", UserID: "u", Item: histFilm("m", "open", "Heat", "R"),
			PositionMS: int64(i) * 10_000, At: start.Add(time.Duration(i) * 10 * time.Second)}); err != nil {
			t.Fatal(err)
		}
	}
	st, err := s.PlaybackHistoryStats(ctx, HistoryFilter{UserID: "u", Location: kolkata, Until: start.Add(time.Hour)}, false)
	if err != nil || len(st.Daily) != 1 || st.Daily[0].Day != "2026-12-10" || st.Heatmap[time.Thursday][0] != 1 {
		t.Fatalf("daily = %+v, Thursday = %v (%v)", st.Daily, st.Heatmap[time.Thursday], err)
	}
}
