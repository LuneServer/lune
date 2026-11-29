package library

import (
	"context"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/metadata"
)

// namingEnricher answers every episode lookup with the current TMDB name.
type namingEnricher struct {
	mu    sync.Mutex
	name  string
	aired string // TMDB air_date, "" when unknown
	calls int
}

func (e *namingEnricher) setName(name string) {
	e.mu.Lock()
	e.name = name
	e.mu.Unlock()
}

func (e *namingEnricher) callCount() int {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.calls
}

func (e *namingEnricher) EnrichMovie(context.Context, string, string, *int) (metadata.EnrichedInfo, error) {
	return metadata.EnrichedInfo{}, nil
}

func (e *namingEnricher) EnrichEpisode(_ context.Context, _, seriesTitle string, _, _ int, _ *int) (metadata.EnrichedInfo, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.calls++
	return metadata.EnrichedInfo{SeriesTitle: seriesTitle, Title: e.name, Overview: "show overview", TMDBID: "333", ReleaseDate: e.aired}, nil
}

func TestUnannouncedEpisodeTitles(t *testing.T) {
	for _, title := range []string{"TBA", " tba ", "TBD", "TBC", "To Be Announced"} {
		if !isGenericEpisodeTitle(title) {
			t.Errorf("isGenericEpisodeTitle(%q) = false, want true", title)
		}
		if preferRemoteEpisodeTitle("S01E05", title, false) || preferRemoteEpisodeTitle("Fansub Title", title, false) {
			t.Errorf("TMDB name %q must never replace a local title", title)
		}
	}
	if isUnannouncedTitle("TBA Party") || isUnannouncedTitle("Tuba") {
		t.Error("real titles must not count as unannounced")
	}
	if !preferRemoteEpisodeTitle("TBA", "The Real Name", true) {
		t.Error(`a "TBA" .nfo title must give way to the TMDB name`)
	}
	five := 5
	if got := cleanEpisodeTitle("TBA", &five); got != "" {
		t.Errorf(`cleanEpisodeTitle("TBA") = %q, want ""`, got)
	}
}

func TestScanRechecksEpisodeUntilTMDBNamesIt(t *testing.T) {
	root := t.TempDir()
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	writeFileAt(t, filepath.Join(root, "Show", "Season 01", "Show - S01E05 - TBA.mkv"), "video", start)

	h := newSidecarScanHarness(t, "shows", root)
	enricher := &namingEnricher{name: "TBA"}
	h.svc.SetEnricher(enricher)
	now := time.Now().UTC()
	h.svc.now = func() time.Time { return now }

	h.scan()
	items := h.items()
	if len(items) != 1 {
		t.Fatalf("want 1 item, got %d", len(items))
	}
	if items[0].Title != "S01E05" {
		t.Fatalf(`title = %q, want the "S01E05" fallback instead of TBA`, items[0].Title)
	}
	if items[0].TitlePendingSince == nil {
		t.Fatal("episode matched without a name must be pending")
	}
	firstPending := *items[0].TitlePendingSince

	// Within the re-check interval an unchanged file is skipped.
	enricher.setName("The Real Name")
	h.scan()
	if got := enricher.callCount(); got != 1 {
		t.Fatalf("TMDB calls = %d, want 1 (re-check is throttled)", got)
	}

	// Once the interval has passed, the scan asks TMDB again; still TBA keeps it pending.
	enricher.setName("TBA")
	now = now.Add(titleRecheckInterval + time.Minute)
	h.scan()
	if got := enricher.callCount(); got != 2 {
		t.Fatalf("TMDB calls = %d, want 2", got)
	}
	items = h.items()
	if items[0].TitlePendingSince == nil || !items[0].TitlePendingSince.Equal(firstPending) {
		t.Fatalf("pending since = %v, want the first time %v kept", items[0].TitlePendingSince, firstPending)
	}

	// TMDB names it: the title updates and the item stops being pending.
	enricher.setName("The Real Name")
	now = now.Add(titleRecheckInterval + time.Minute)
	h.scan()
	items = h.items()
	if items[0].Title != "The Real Name" || items[0].TitlePendingSince != nil {
		t.Fatalf("title = %q pending = %v, want the TMDB name and not pending", items[0].Title, items[0].TitlePendingSince)
	}
	now = now.Add(titleRecheckInterval + time.Minute)
	h.scan()
	if got := enricher.callCount(); got != 3 {
		t.Fatalf("TMDB calls = %d, want 3 (named episodes are not re-checked)", got)
	}
}

func TestScanStopsRecheckingAfterWindow(t *testing.T) {
	root := t.TempDir()
	writeFileAt(t, filepath.Join(root, "Show", "Season 01", "Show - S01E06.mkv"), "video", time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC))

	h := newSidecarScanHarness(t, "shows", root)
	enricher := &namingEnricher{name: ""}
	h.svc.SetEnricher(enricher)
	now := time.Now().UTC()
	h.svc.now = func() time.Time { return now }

	h.scan()
	if h.items()[0].TitlePendingSince == nil {
		t.Fatal("episode with no TMDB name must be pending")
	}
	now = now.Add(titleRecheckWindow + time.Hour)
	h.scan()
	if got := enricher.callCount(); got != 1 {
		t.Fatalf("TMDB calls = %d, want 1 (no re-checks after the window)", got)
	}
}

func TestRefreshItemDropsTBATitle(t *testing.T) {
	root := t.TempDir()
	writeFileAt(t, filepath.Join(root, "Show", "Season 01", "Show - S01E07.mkv"), "video", time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC))

	h := newSidecarScanHarness(t, "shows", root)
	enricher := &namingEnricher{name: "TBA"}
	h.svc.SetEnricher(enricher)
	h.scan()
	id := h.items()[0].ID

	refreshed, err := h.svc.RefreshItem(h.ctx, id, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if refreshed.Title != "S01E07" || refreshed.TitlePendingSince == nil {
		t.Fatalf("title = %q pending = %v, want the filename fallback and pending", refreshed.Title, refreshed.TitlePendingSince)
	}
	enricher.setName("Named At Last")
	refreshed, err = h.svc.RefreshItem(h.ctx, id, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if refreshed.Title != "Named At Last" || refreshed.TitlePendingSince != nil {
		t.Fatalf("title = %q pending = %v, want the TMDB name and not pending", refreshed.Title, refreshed.TitlePendingSince)
	}
}

func TestNamedEpisodesAreNotPendingWithoutTMDBName(t *testing.T) {
	root := t.TempDir()
	mtime := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	season := filepath.Join(root, "Boss", "Season 02")
	// Named by its .nfo (Sonarr's TVDB name) while TMDB has no such season.
	writeFileAt(t, filepath.Join(season, "Boss - S02E10.mkv"), "video", mtime)
	writeFileAt(t, filepath.Join(season, "Boss - S02E10.nfo"), `<episodedetails><title>The Goddess Pawn Appeared!</title></episodedetails>`, mtime)
	// Named by its filename.
	writeFileAt(t, filepath.Join(season, "Boss - S02E11 - A Name From The Filename.mkv"), "video", mtime)
	// No name anywhere: the only one that waits for TMDB.
	writeFileAt(t, filepath.Join(season, "Boss - S02E12 - TBA.mkv"), "video", mtime)

	h := newSidecarScanHarness(t, "shows", root)
	enricher := &namingEnricher{name: ""}
	h.svc.SetEnricher(enricher)
	now := time.Now().UTC()
	h.svc.now = func() time.Time { return now }
	h.scan()

	pending := map[string]bool{}
	for _, it := range h.items() {
		pending[it.Title] = it.TitlePendingSince != nil
	}
	want := map[string]bool{"The Goddess Pawn Appeared!": false, "A Name From The Filename": false, "S02E12": true}
	for title, wantPending := range want {
		got, ok := pending[title]
		if !ok {
			t.Fatalf("no item titled %q in %v", title, pending)
		}
		if got != wantPending {
			t.Errorf("%q pending = %v, want %v", title, got, wantPending)
		}
	}

	// Only the unnamed episode is re-checked.
	calls := enricher.callCount()
	now = now.Add(titleRecheckInterval + time.Minute)
	h.scan()
	if got := enricher.callCount() - calls; got != 1 {
		t.Fatalf("TMDB calls on re-check = %d, want 1", got)
	}
}

func TestPendingClearsWhenSidecarNamesEpisode(t *testing.T) {
	root := t.TempDir()
	mtime := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	video := filepath.Join(root, "Show", "Season 01", "Show - S01E09.mkv")
	writeFileAt(t, video, "video", mtime)

	h := newSidecarScanHarness(t, "shows", root)
	h.svc.SetEnricher(&namingEnricher{name: "TBA"})
	h.scan()
	if h.items()[0].TitlePendingSince == nil {
		t.Fatal("unnamed episode must be pending")
	}

	writeFileAt(t, filepath.Join(root, "Show", "Season 01", "Show - S01E09.nfo"), `<episodedetails><title>Named By Sonarr</title></episodedetails>`, mtime.Add(time.Hour))
	h.scan()
	it := h.items()[0]
	if it.Title != "Named By Sonarr" || it.TitlePendingSince != nil {
		t.Fatalf("title = %q pending = %v, want the .nfo name and not pending", it.Title, it.TitlePendingSince)
	}
}

func TestAirDateDecidesWhetherUnnamedEpisodesWait(t *testing.T) {
	now := time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC)
	cases := []struct {
		aired       string
		wantPending bool
	}{
		{"2019-04-06", false}, // back catalogue TMDB never named
		{"2026-10-01", false}, // aired just over the window ago
		{"2026-11-20", true},  // aired last week
		{"2026-12-15", true},  // not aired yet
		{"", true},            // no air date: still re-checked
	}
	for _, tc := range cases {
		root := t.TempDir()
		writeFileAt(t, filepath.Join(root, "Show", "Season 01", "Show - S01E01.mkv"), "video", now.Add(-time.Hour))
		h := newSidecarScanHarness(t, "shows", root)
		h.svc.SetEnricher(&namingEnricher{name: "Episode 1", aired: tc.aired})
		h.svc.now = func() time.Time { return now }
		h.scan()
		if got := h.items()[0].TitlePendingSince != nil; got != tc.wantPending {
			t.Errorf("aired %q: pending = %v, want %v", tc.aired, got, tc.wantPending)
		}
	}
	if airedLongAgo("not a date", now) || airedLongAgo("2026", now) {
		t.Error("unreadable dates must not count as long ago")
	}
}

func TestOldPendingEpisodeClearsOnRecheck(t *testing.T) {
	root := t.TempDir()
	writeFileAt(t, filepath.Join(root, "Show", "Season 01", "Show - S01E02.mkv"), "video", time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC))
	h := newSidecarScanHarness(t, "shows", root)
	// updated_at comes from SQLite's own clock, so this test's clock starts at the real time.
	now := time.Now().UTC()
	enricher := &namingEnricher{name: "TBA", aired: now.AddDate(0, 0, -4).Format("2006-01-02")}
	h.svc.SetEnricher(enricher)
	h.svc.now = func() time.Time { return now }
	h.scan()
	if h.items()[0].TitlePendingSince == nil {
		t.Fatal("recently aired unnamed episode must be pending")
	}
	// TMDB moves the air date back (or the episode was marked by migration 022 long after it
	// aired): the next re-check clears it, and no more follow.
	enricher.mu.Lock()
	enricher.aired = "2025-01-01"
	enricher.mu.Unlock()
	now = now.Add(titleRecheckInterval + time.Minute)
	h.scan()
	if h.items()[0].TitlePendingSince != nil {
		t.Fatal("episode that aired long ago must stop being pending")
	}
	calls := enricher.callCount()
	now = now.Add(titleRecheckInterval + time.Minute)
	h.scan()
	if enricher.callCount() != calls {
		t.Fatal("no re-checks once cleared")
	}
}

func TestNumericEpisodeNames(t *testing.T) {
	four, twenty := 4, 20
	cases := []struct {
		title string
		nums  []*int
		want  bool
	}{
		{"222", []*int{&four}, false},             // Squid Game S03E04
		{"1984", []*int{&four}, false},            // a year-like name
		{"4", []*int{&four}, true},                // the episode's own number
		{"004", []*int{&four}, true},              // padded
		{"20", []*int{&four, nil, &twenty}, true}, // TMDB-mapped number
		{"222", nil, true},                        // no numbers known: old rule
		{"Episode 4", []*int{&four}, true},
		{"TBA", []*int{&four}, true},
		{"Humans Are...", []*int{&four}, false},
	}
	for _, tc := range cases {
		if got := isPlaceholderTitle(tc.title, tc.nums...); got != tc.want {
			t.Errorf("isPlaceholderTitle(%q) = %v, want %v", tc.title, got, tc.want)
		}
	}
	if !preferRemoteEpisodeTitle("Fansub Title", "222", false, &four) {
		t.Error(`TMDB's "222" must replace a filename title`)
	}
	if preferRemoteEpisodeTitle("Fansub Title", "4", false, &four) {
		t.Error(`TMDB's "4" for episode 4 is a placeholder`)
	}
}

func TestNumericTMDBNameIsATitle(t *testing.T) {
	for _, aired := range []string{"2025-06-27", time.Now().UTC().AddDate(0, 0, -2).Format("2006-01-02")} {
		root := t.TempDir()
		writeFileAt(t, filepath.Join(root, "Squid Game", "Season 03", "Squid Game - S03E04 - TBA.mkv"), "video", time.Now().Add(-time.Hour))
		h := newSidecarScanHarness(t, "shows", root)
		h.svc.SetEnricher(&namingEnricher{name: "222", aired: aired})
		h.scan()
		it := h.items()[0]
		if it.Title != "222" || it.TitlePendingSince != nil {
			t.Errorf("aired %s: title = %q pending = %v, want \"222\" and not pending", aired, it.Title, it.TitlePendingSince)
		}
	}
}
