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
	return metadata.EnrichedInfo{SeriesTitle: seriesTitle, Title: e.name, Overview: "show overview", TMDBID: "333"}, nil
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
