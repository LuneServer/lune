package library

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/store"
)

type noopProber struct{}

func (noopProber) Probe(context.Context, string) (metadata.ProbeResult, error) {
	return metadata.ProbeResult{DurationMS: 60000}, nil
}

func TestTargetedPathScanFolderFileSidecarDeleteAndTraversal(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	root := t.TempDir()
	movieA := filepath.Join(root, "Dune (2021)", "Dune (2021).mkv")
	movieB := filepath.Join(root, "Arrival (2016)", "Arrival (2016).mkv")
	for _, p := range []string{movieA, movieB} {
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("fake video"), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	svc := NewService(st, noopProber{}, nil)
	lib, err := svc.CreateLibrary(ctx, "Movies", "movies", root)
	if err != nil {
		t.Fatalf("CreateLibrary: %v", err)
	}

	var addedTotal int
	svc.SetMediaAddedHook(func(_ store.Library, items []store.MediaItem, total int) {
		addedTotal += total
		_ = items
	})

	// 1. Targeted subfolder scan (relative path) should index ONLY Dune, not Arrival.
	st1, err := svc.ScanPathSync(ctx, lib.ID, "Dune (2021)", false)
	if err != nil {
		t.Fatalf("ScanPathSync folder: %v", err)
	}
	if st1.Added != 1 || st1.TargetPath != filepath.Join(root, "Dune (2021)") {
		t.Fatalf("unexpected folder scan status: %+v", st1)
	}
	items, total, err := svc.ListItems(ctx, store.MediaListFilter{LibraryID: lib.ID})
	if err != nil || total != 1 || len(items) != 1 {
		t.Fatalf("expected 1 indexed item, got total=%d len=%d err=%v", total, len(items), err)
	}

	// 2. Targeted single-file scan (absolute path) should index Arrival without pruning Dune.
	st2, err := svc.ScanPathSync(ctx, lib.ID, movieB, false)
	if err != nil {
		t.Fatalf("ScanPathSync file: %v", err)
	}
	if st2.Added != 1 || st2.Removed != 0 {
		t.Fatalf("unexpected single-file scan status: %+v", st2)
	}
	_, total, _ = svc.ListItems(ctx, store.MediaListFilter{LibraryID: lib.ID})
	if total != 2 {
		t.Fatalf("expected 2 indexed items after single-file scan, got %d", total)
	}

	// 3. Targeted scan on a newly dropped subtitle file (Bazarr use case) re-indexes its sibling media file.
	subPath := filepath.Join(root, "Dune (2021)", "Dune (2021).en.srt")
	if err := os.WriteFile(subPath, []byte("1\n00:00:01,000 --> 00:00:02,000\nHello\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	st3, err := svc.ScanPathSync(ctx, lib.ID, subPath, false)
	if err != nil {
		t.Fatalf("ScanPathSync sidecar: %v", err)
	}
	if st3.Updated != 1 || st3.Added != 0 || st3.Removed != 0 {
		t.Fatalf("expected sidecar scan to update 1 item, got %+v", st3)
	}

	// 4. Targeted scan on a deleted file prunes ONLY that file, leaving Arrival intact.
	if err := os.Remove(movieA); err != nil {
		t.Fatal(err)
	}
	st4, err := svc.ScanPathSync(ctx, lib.ID, movieA, false)
	if err != nil {
		t.Fatalf("ScanPathSync deleted file: %v", err)
	}
	if st4.Removed != 1 {
		t.Fatalf("expected 1 removed item, got %+v", st4)
	}
	_, total, _ = svc.ListItems(ctx, store.MediaListFilter{LibraryID: lib.ID})
	if total != 1 {
		t.Fatalf("expected 1 remaining item, got %d", total)
	}

	// 5. Path traversal outside library root is rejected with ErrInvalidPath.
	outside := filepath.Join(filepath.Dir(root), "other.mkv")
	if _, err := svc.ScanPathSync(ctx, lib.ID, outside, false); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("expected ErrInvalidPath for outside path, got %v", err)
	}
	if _, err := svc.ScanPathSync(ctx, lib.ID, "../escape", false); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("expected ErrInvalidPath for relative traversal, got %v", err)
	}
	if addedTotal != 2 {
		t.Fatalf("expected onMediaAdded total=2, got %d", addedTotal)
	}
}

func TestTargetedPathScanMultiRootAndLuneignore(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	root1 := t.TempDir()
	root2 := t.TempDir()

	movie1 := filepath.Join(root1, "Dune (2021)", "Dune (2021).mkv")
	movie2 := filepath.Join(root2, "Arrival (2016)", "Arrival (2016).mkv")
	ignoredMovie := filepath.Join(root2, "Extras", "Bonus.mkv")
	for _, p := range []string{movie1, movie2, ignoredMovie} {
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("fake video"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(root2, ".luneignore"), []byte("Extras/\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	svc := NewService(st, noopProber{}, nil)
	lib, err := svc.CreateLibraryWithConfig(ctx, "Movies", "movies", []string{root1, root2}, nil)
	if err != nil {
		t.Fatalf("CreateLibraryWithConfig: %v", err)
	}

	// Targeted scan on a file inside the second root folder succeeds.
	st1, err := svc.ScanPathSync(ctx, lib.ID, movie2, false)
	if err != nil {
		t.Fatalf("ScanPathSync root2 movie: %v", err)
	}
	if st1.Added != 1 {
		t.Fatalf("expected 1 added from root2, got %+v", st1)
	}

	// Targeted scan on an ignored file/folder respects ancestor .luneignore.
	st2, err := svc.ScanPathSync(ctx, lib.ID, ignoredMovie, false)
	if err != nil {
		t.Fatalf("ScanPathSync ignored movie: %v", err)
	}
	if st2.Added != 0 {
		t.Fatalf("expected 0 added for .luneignore path, got %+v", st2)
	}

	// Targeted scan on the first root folder only indexes root1 without pruning root2.
	st3, err := svc.ScanPathSync(ctx, lib.ID, root1, false)
	if err != nil {
		t.Fatalf("ScanPathSync root1: %v", err)
	}
	if st3.Added != 1 || st3.Removed != 0 {
		t.Fatalf("unexpected root1 targeted scan: %+v", st3)
	}
	_, total, err := svc.ListItems(ctx, store.MediaListFilter{LibraryID: lib.ID})
	if err != nil || total != 2 {
		t.Fatalf("expected 2 total items across both roots, got total=%d err=%v", total, err)
	}
}
