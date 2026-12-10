package library

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/fsnotify/fsnotify"

	"github.com/LuneServer/lune/internal/store"
)

func TestMultiRootScanAndSidecarBoundaries(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	// Create two roots under a shared parent that has decoy artwork/NFO outside the roots.
	outer := t.TempDir()
	_ = os.WriteFile(filepath.Join(outer, "poster.jpg"), []byte("decoy-outer-poster"), 0o644)
	_ = os.WriteFile(filepath.Join(outer, "tvshow.nfo"), []byte("<tvshow><title>Wrong Outer Show</title></tvshow>"), 0o644)

	root1 := filepath.Join(outer, "shows-disk1")
	root2 := filepath.Join(outer, "shows-disk2")

	// Show 1 in root1 with tvshow.nfo and poster.jpg.
	show1Dir := filepath.Join(root1, "Andor", "Season 01")
	_ = os.MkdirAll(show1Dir, 0o755)
	_ = os.WriteFile(filepath.Join(root1, "Andor", "poster.jpg"), []byte("andor-poster"), 0o644)
	_ = os.WriteFile(filepath.Join(root1, "Andor", "tvshow.nfo"), []byte("<tvshow><title>Andor</title><tmdbid>83867</tmdbid></tvshow>"), 0o644)
	_ = os.WriteFile(filepath.Join(show1Dir, "Andor - S01E01 - Kassa.mkv"), []byte("ep1"), 0o644)

	// Show 2 in root2: episode directly in root2's child folder (parent is root2; outer/poster.jpg MUST NOT leak).
	show2Dir := filepath.Join(root2, "Severance", "Season 01")
	_ = os.MkdirAll(show2Dir, 0o755)
	_ = os.WriteFile(filepath.Join(root2, "Severance", "poster.jpg"), []byte("severance-poster"), 0o644)
	_ = os.WriteFile(filepath.Join(root2, "Severance", "tvshow.nfo"), []byte("<tvshow><title>Severance</title><tmdbid>95396</tmdbid></tvshow>"), 0o644)
	ep2Path := filepath.Join(show2Dir, "Severance - S01E01 - Good News About Hell.mkv")
	_ = os.WriteFile(ep2Path, []byte("ep2"), 0o644)

	// Top-level episode directly inside root2 (no poster in root2; outer/poster.jpg MUST NOT be picked up).
	topEpPath := filepath.Join(root2, "Standalone - S01E01.mkv")
	_ = os.WriteFile(topEpPath, []byte("ep-top"), 0o644)

	svc := NewService(db, noopMatchProber{}, nil)
	lib, err := svc.CreateLibraryWithConfig(ctx, "TV Shows", "shows", []string{root1, root2}, nil)
	if err != nil {
		t.Fatalf("CreateLibraryWithConfig: %v", err)
	}
	if len(lib.AllPaths()) != 2 || lib.RootPath != root1 || lib.AdditionalPaths[0] != root2 {
		t.Fatalf("unexpected library paths: root=%q add=%v all=%v", lib.RootPath, lib.AdditionalPaths, lib.AllPaths())
	}

	st, err := svc.ScanSync(ctx, lib.ID, false)
	if err != nil {
		t.Fatalf("ScanSync: %v", err)
	}
	if st.Added != 3 || st.Errors != 0 {
		t.Fatalf("unexpected scan status: %+v", st)
	}

	items, _, err := db.ListMediaItems(ctx, store.MediaListFilter{LibraryID: lib.ID, Limit: 20})
	if err != nil {
		t.Fatalf("ListMediaItems: %v", err)
	}
	byPath := map[string]store.MediaItem{}
	for _, it := range items {
		byPath[it.FilePath] = it
	}

	ep2 := byPath[ep2Path]
	if ep2.TMDBID != "95396" {
		t.Fatalf("secondary root episode missed tvshow.nfo TMDB ID: got %q", ep2.TMDBID)
	}
	if ep2.PosterPath != filepath.Join(root2, "Severance", "poster.jpg") {
		t.Fatalf("secondary root episode poster = %q, want Severance poster", ep2.PosterPath)
	}

	topEp := byPath[topEpPath]
	if topEp.PosterPath != "" {
		t.Fatalf("top-level secondary root item leaked outer poster %q", topEp.PosterPath)
	}
	if topEp.SeriesTitle == "Wrong Outer Show" {
		t.Fatalf("top-level secondary root item leaked outer tvshow.nfo")
	}

	// RefreshItem on secondary-root item must also stay within root2.
	refreshed, err := svc.RefreshItem(ctx, ep2.ID, "", nil)
	if err != nil {
		t.Fatalf("RefreshItem: %v", err)
	}
	if refreshed.PosterPath != filepath.Join(root2, "Severance", "poster.jpg") {
		t.Fatalf("RefreshItem secondary root poster = %q", refreshed.PosterPath)
	}
}

func TestMultiRootValidation(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	svc := NewService(db, noopMatchProber{}, nil)

	parent := t.TempDir()
	child := filepath.Join(parent, "4k")
	other := t.TempDir()
	_ = os.MkdirAll(child, 0o755)

	// Reject nested/overlapping roots within the same library.
	if _, err := svc.CreateLibraryWithConfig(ctx, "Movies", "movies", []string{parent, child}, nil); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("expected ErrInvalidPath for nested roots, got %v", err)
	}
	if _, err := svc.CreateLibraryWithConfig(ctx, "Movies", "movies", []string{child, parent}, nil); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("expected ErrInvalidPath for reversed nested roots, got %v", err)
	}

	// Reject relative path.
	if _, err := svc.CreateLibraryWithConfig(ctx, "Movies", "movies", []string{"relative/movies"}, nil); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("expected ErrInvalidPath for relative path, got %v", err)
	}

	// Deduplicate identical roots while preserving order.
	lib1, err := svc.CreateLibraryWithConfig(ctx, "Movies", "movies", []string{parent, other, parent}, nil)
	if err != nil {
		t.Fatalf("CreateLibraryWithConfig: %v", err)
	}
	if got := lib1.AllPaths(); len(got) != 2 || got[0] != parent || got[1] != other {
		t.Fatalf("deduplicated paths = %v", got)
	}

	// Reject creating another library using lib1's secondary root.
	if _, err := svc.CreateLibraryWithConfig(ctx, "Movies 2", "movies", []string{other}, nil); !errors.Is(err, ErrAlreadyExists) {
		t.Fatalf("expected ErrAlreadyExists for secondary root conflict, got %v", err)
	}

	// Reject too many ignore patterns.
	tooMany := make([]string, MaxLibraryIgnorePatterns+1)
	for i := range tooMany {
		tooMany[i] = "*.tmp"
	}
	if _, err := svc.UpdateLibrary(ctx, lib1.ID, lib1.Name, lib1.AllPaths(), tooMany); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("expected ErrInvalidPath for too many ignore patterns, got %v", err)
	}
}

func TestMultiRootUnavailablePreservesItemsAndRemovedRootPrunes(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	base := t.TempDir()
	root1 := filepath.Join(base, "disk1")
	root2 := filepath.Join(base, "disk2")
	_ = os.MkdirAll(root1, 0o755)
	_ = os.MkdirAll(root2, 0o755)

	keepIn1 := filepath.Join(root1, "Arrival (2016).mkv")
	dropIn1 := filepath.Join(root1, "Removed (2020).mkv")
	itemIn2 := filepath.Join(root2, "Dune (2021).mkv")
	_ = os.WriteFile(keepIn1, []byte("a"), 0o644)
	_ = os.WriteFile(dropIn1, []byte("b"), 0o644)
	_ = os.WriteFile(itemIn2, []byte("c"), 0o644)

	svc := NewService(db, noopMatchProber{}, nil)
	lib, err := svc.CreateLibraryWithConfig(ctx, "Movies", "movies", []string{root1, root2}, nil)
	if err != nil {
		t.Fatalf("CreateLibraryWithConfig: %v", err)
	}
	st, err := svc.ScanSync(ctx, lib.ID, false)
	if err != nil || st.Added != 3 {
		t.Fatalf("initial scan: st=%+v err=%v", st, err)
	}

	// Simulate root2 going offline (unmounted) while deleting one file in healthy root1.
	if err := os.RemoveAll(root2); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(dropIn1); err != nil {
		t.Fatal(err)
	}

	st, err = svc.ScanSync(ctx, lib.ID, false)
	if err != nil {
		t.Fatalf("scan with unavailable root2: %v", err)
	}
	if st.Errors == 0 {
		t.Fatalf("expected scan error recorded for unavailable root2, got %+v", st)
	}
	if st.Removed != 1 {
		t.Fatalf("expected only healthy root1's deleted file to be pruned (Removed=1), got %+v", st)
	}

	items, _, err := db.ListMediaItems(ctx, store.MediaListFilter{LibraryID: lib.ID, Limit: 20})
	if err != nil {
		t.Fatalf("ListMediaItems: %v", err)
	}
	if len(items) != 2 {
		t.Fatalf("expected 2 remaining items (root1 kept + root2 preserved), got %d", len(items))
	}

	// Now explicitly remove root2 from the library via UpdateLibrary -> next scan MUST prune root2's item!
	if _, err := svc.UpdateLibrary(ctx, lib.ID, "Movies", []string{root1}, nil); err != nil {
		t.Fatalf("UpdateLibrary: %v", err)
	}
	st, err = svc.ScanSync(ctx, lib.ID, false)
	if err != nil {
		t.Fatalf("scan after removing root2: %v", err)
	}
	if st.Removed != 1 || st.Errors != 0 {
		t.Fatalf("expected removed root2's item to be pruned cleanly, got %+v", st)
	}
	items, _, _ = db.ListMediaItems(ctx, store.MediaListFilter{LibraryID: lib.ID, Limit: 20})
	if len(items) != 1 || items[0].FilePath != keepIn1 {
		t.Fatalf("expected only %s left, got %+v", keepIn1, items)
	}
}

func TestScanLuneignorePrunesAndReindexes(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	root := t.TempDir()
	_ = os.MkdirAll(filepath.Join(root, "Extras"), 0o755)
	mainMovie := filepath.Join(root, "Inception (2010).mkv")
	extraClip := filepath.Join(root, "Extras", "Making Of.mkv")
	trailer := filepath.Join(root, "Inception-Trailer.mkv")
	keptTrailer := filepath.Join(root, "Special-Trailer.mkv")
	for _, f := range []string{mainMovie, extraClip, trailer, keptTrailer} {
		_ = os.WriteFile(f, []byte("video"), 0o644)
	}

	svc := NewService(db, noopMatchProber{}, nil)
	lib, err := svc.CreateLibraryWithConfig(ctx, "Movies", "movies", []string{root}, nil)
	if err != nil {
		t.Fatal(err)
	}

	// 1. Initial scan indexes all 4 files.
	st, err := svc.ScanSync(ctx, lib.ID, false)
	if err != nil || st.Added != 4 {
		t.Fatalf("initial scan: st=%+v err=%v", st, err)
	}

	// 2. Add .luneignore ignoring Extras/ and *trailer* except !Special-Trailer.mkv.
	ignorePath := filepath.Join(root, IgnoreFileName)
	if err := os.WriteFile(ignorePath, []byte("extras/\n*trailer*\n!Special-Trailer.mkv\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	st, err = svc.ScanSync(ctx, lib.ID, false)
	if err != nil {
		t.Fatalf("scan with .luneignore: %v", err)
	}
	if st.Removed != 2 {
		t.Fatalf("expected 2 newly ignored items pruned, got %+v", st)
	}
	items, _, _ := db.ListMediaItems(ctx, store.MediaListFilter{LibraryID: lib.ID, Limit: 20})
	if len(items) != 2 {
		t.Fatalf("expected 2 items (main + negated trailer), got %d", len(items))
	}
	for _, it := range items {
		if filepath.Base(it.FilePath) == IgnoreFileName {
			t.Fatal(".luneignore must never be indexed as media")
		}
	}

	// 3. Remove .luneignore -> previously ignored files are re-indexed.
	if err := os.Remove(ignorePath); err != nil {
		t.Fatal(err)
	}
	st, err = svc.ScanSync(ctx, lib.ID, false)
	if err != nil {
		t.Fatalf("scan after removing .luneignore: %v", err)
	}
	if st.Added != 2 {
		t.Fatalf("expected 2 previously ignored files re-indexed, got %+v", st)
	}
}

func TestWatcherMultiRootStaleCleanupAndLuneignore(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	root1 := t.TempDir()
	root2 := t.TempDir()
	extrasDir := filepath.Join(root1, "Extras")
	normalDir := filepath.Join(root1, "Movies")
	_ = os.MkdirAll(extrasDir, 0o755)
	_ = os.MkdirAll(normalDir, 0o755)

	svc := NewService(db, noopMatchProber{}, nil)
	w := NewWatcher(svc, 0)
	w.debounce = 50 * time.Millisecond
	svc.SetWatcher(w)

	fsw, err := fsnotify.NewWatcher()
	if err != nil {
		t.Skipf("fsnotify unavailable: %v", err)
	}
	defer fsw.Close()
	w.mu.Lock()
	w.fsw = fsw
	w.mu.Unlock()

	lib, err := svc.CreateLibraryWithConfig(ctx, "Movies", "movies", []string{root1, root2}, []string{"Extras/"})
	if err != nil {
		t.Fatal(err)
	}

	// syncWatches should watch root1, root1/Movies, and root2, but NOT root1/Extras.
	w.syncWatches(ctx)
	snap := w.watchedDirsSnapshot()
	if snap[root1] != lib.ID || snap[normalDir] != lib.ID || snap[root2] != lib.ID {
		t.Fatalf("expected root1, normalDir, root2 watched; got %v", snap)
	}
	if _, watched := snap[extrasDir]; watched {
		t.Fatalf("ignored Extras dir must not be watched; got %v", snap)
	}

	// Removing root2 via UpdateLibrary + syncWatches removes stale watch on root2.
	if _, err := svc.UpdateLibrary(ctx, lib.ID, "Movies", []string{root1}, []string{"Extras/"}); err != nil {
		t.Fatal(err)
	}
	w.syncWatches(ctx)
	snap = w.watchedDirsSnapshot()
	if _, stillWatched := snap[root2]; stillWatched {
		t.Fatalf("stale root2 watch was not removed: %v", snap)
	}

	// Event for an ignored file must NOT schedule a scan.
	w.handleEvent(ctx, fsnotify.Event{Name: filepath.Join(extrasDir, "clip.mkv"), Op: fsnotify.Create})
	w.mu.Lock()
	_, scheduledIgnored := w.timers[lib.ID]
	w.mu.Unlock()
	if scheduledIgnored {
		t.Fatal("event inside ignored directory should not schedule scan")
	}

	// Event for .luneignore MUST schedule a scan and refresh watches!
	ignoreFile := filepath.Join(root1, IgnoreFileName)
	_ = os.WriteFile(ignoreFile, []byte("Movies/\n"), 0o644)
	w.handleEvent(ctx, fsnotify.Event{Name: ignoreFile, Op: fsnotify.Create})
	w.mu.Lock()
	_, scheduledIgnoreFile := w.timers[lib.ID]
	w.mu.Unlock()
	if !scheduledIgnoreFile {
		t.Fatal("creating .luneignore must schedule a library scan")
	}
	snap = w.watchedDirsSnapshot()
	if _, watched := snap[normalDir]; watched {
		t.Fatal("creating .luneignore ignoring Movies/ should drop watch on Movies/")
	}
	w.stopTimers()
}
