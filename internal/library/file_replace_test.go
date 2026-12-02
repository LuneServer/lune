package library

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/store"
)

type fixedDurationProber struct {
	durationMS int64
	chapters   []metadata.ChapterInfo
}

func (p fixedDurationProber) Probe(_ context.Context, _ string) (metadata.ProbeResult, error) {
	return metadata.ProbeResult{
		Container:  "mkv",
		DurationMS: p.durationMS,
		VideoCodec: "hevc",
		Chapters:   p.chapters,
	}, nil
}

func seedUser(t *testing.T, db *store.Store) store.User {
	t.Helper()
	u := store.User{
		ID:           "u-1",
		Username:     "viewer",
		DisplayName:  "Viewer",
		PasswordHash: "hash",
		Role:         "admin",
		AllLibraries: true,
	}
	if err := db.CreateUser(context.Background(), u); err != nil {
		t.Fatalf("create user: %v", err)
	}
	return u
}

func TestScan_MovieSameScanReplacementPreservesIDProgressLocksAndTriggersHook(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	user := seedUser(t, db)

	root := t.TempDir()
	movieDir := filepath.Join(root, "Inception (2010)")
	if err := os.MkdirAll(movieDir, 0o755); err != nil {
		t.Fatal(err)
	}
	oldPath := filepath.Join(movieDir, "Inception (2010) 1080p.mkv")
	if err := os.WriteFile(oldPath, []byte("old-version"), 0o644); err != nil {
		t.Fatal(err)
	}

	prober := fixedDurationProber{
		durationMS: 8880000,
		chapters: []metadata.ChapterInfo{
			{Index: 0, Title: "Opening", StartMS: 0, EndMS: 600000},
			{Index: 1, Title: "Dream", StartMS: 600000, EndMS: 1200000},
		},
	}
	svc := NewService(db, prober, nil)
	var hookedIDs []string
	svc.SetMediaChangedHook(func(ids []string) { hookedIDs = append(hookedIDs, ids...) })

	lib, err := svc.CreateLibrary(ctx, "Movies", "movies", root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ScanSync(ctx, lib.ID, false); err != nil {
		t.Fatal(err)
	}

	items, _, err := db.ListMediaItems(ctx, store.MediaListFilter{LibraryID: lib.ID})
	if err != nil || len(items) != 1 {
		t.Fatalf("expected 1 movie, got %d, err=%v", len(items), err)
	}
	orig := items[0]

	// Record watch progress, marks, and an admin-locked overview.
	if _, err := db.UpsertPlaybackProgress(ctx, user.ID, orig.ID, 2400000, orig.DurationMS, nil); err != nil {
		t.Fatal(err)
	}
	if err := db.AddUserMediaMark(ctx, user.ID, orig.ID, store.MarkKindWatchlist); err != nil {
		t.Fatal(err)
	}
	if err := db.AddUserMediaMark(ctx, user.ID, orig.ID, store.MarkKindFavorite); err != nil {
		t.Fatal(err)
	}
	customOverview := "Custom locked overview"
	if _, err := svc.UpdateItemMetadata(ctx, orig.ID, MetadataEdit{Overview: &customOverview}); err != nil {
		t.Fatal(err)
	}

	// Replace the file with a new version under a new filename before the next scan.
	if err := os.Remove(oldPath); err != nil {
		t.Fatal(err)
	}
	newPath := filepath.Join(movieDir, "Inception (2010) 2160p Remux.mkv")
	if err := os.WriteFile(newPath, []byte("new-4k-version-data"), 0o644); err != nil {
		t.Fatal(err)
	}
	hookedIDs = nil

	st, err := svc.ScanSync(ctx, lib.ID, false)
	if err != nil {
		t.Fatal(err)
	}
	if st.Updated != 1 || st.Added != 0 || st.Removed != 0 {
		t.Fatalf("expected 1 updated / 0 added / 0 removed on same-scan replacement, got %+v", st)
	}

	items, _, err = db.ListMediaItems(ctx, store.MediaListFilter{LibraryID: lib.ID})
	if err != nil || len(items) != 1 {
		t.Fatalf("expected 1 movie after replacement, got %d, err=%v", len(items), err)
	}
	got := items[0]
	if got.ID != orig.ID {
		t.Fatalf("item ID changed from %s to %s", orig.ID, got.ID)
	}
	if got.FilePath != newPath {
		t.Fatalf("file_path = %q, want %q", got.FilePath, newPath)
	}
	if !got.CreatedAt.Equal(orig.CreatedAt) {
		t.Fatalf("created_at changed from %v to %v", orig.CreatedAt, got.CreatedAt)
	}
	if got.Overview != customOverview {
		t.Fatalf("locked overview lost: %q", got.Overview)
	}

	// Watch progress, Continue Watching, and marks must all survive.
	prog, err := db.GetPlaybackProgress(ctx, user.ID, got.ID)
	if err != nil || prog.PositionMS != 2400000 {
		t.Fatalf("progress lost or changed: %+v, err=%v", prog, err)
	}
	cw, err := db.ListContinueWatching(ctx, user.ID, 10, nil, false)
	if err != nil || len(cw) != 1 || cw[0].Item.ID != got.ID {
		t.Fatalf("item missing from Continue Watching: %+v, err=%v", cw, err)
	}
	inWatchlist, isFav, err := db.GetUserMediaMarksForItem(ctx, user.ID, got.ID)
	if err != nil || !inWatchlist || !isFav {
		t.Fatalf("marks lost: watchlist=%v fav=%v err=%v", inWatchlist, isFav, err)
	}

	// onMediaChanged must fire for the replaced item so chapter stills and trickplay regenerate.
	if len(hookedIDs) != 1 || hookedIDs[0] != got.ID {
		t.Fatalf("expected onMediaChanged for %s, got %v", got.ID, hookedIDs)
	}
}

func TestScan_MovieDeleteThenAddAcrossScansPreservesProgressAndContinueWatching(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	user := seedUser(t, db)

	root := t.TempDir()
	oldPath := filepath.Join(root, "Dune (2021) 1080p.mkv")
	if err := os.WriteFile(oldPath, []byte("v1"), 0o644); err != nil {
		t.Fatal(err)
	}

	svc := NewService(db, fixedDurationProber{durationMS: 9300000}, nil)
	lib, err := svc.CreateLibrary(ctx, "Movies", "movies", root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ScanSync(ctx, lib.ID, false); err != nil {
		t.Fatal(err)
	}

	items, _, _ := db.ListMediaItems(ctx, store.MediaListFilter{LibraryID: lib.ID})
	origID := items[0].ID
	if _, err := db.UpsertPlaybackProgress(ctx, user.ID, origID, 4200000, 9300000, nil); err != nil {
		t.Fatal(err)
	}
	if err := db.AddUserMediaMark(ctx, user.ID, origID, store.MarkKindFavorite); err != nil {
		t.Fatal(err)
	}

	// Scan 1: old file deleted while new version hasn't landed yet.
	if err := os.Remove(oldPath); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ScanSync(ctx, lib.ID, false); err != nil {
		t.Fatal(err)
	}

	// Scan 2: new version arrives later.
	newPath := filepath.Join(root, "Dune (2021) 2160p HDR10.mkv")
	if err := os.WriteFile(newPath, []byte("v2-hdr"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ScanSync(ctx, lib.ID, false); err != nil {
		t.Fatal(err)
	}

	items, _, _ = db.ListMediaItems(ctx, store.MediaListFilter{LibraryID: lib.ID})
	if len(items) != 1 {
		t.Fatalf("expected 1 movie, got %d", len(items))
	}
	newID := items[0].ID

	prog, err := db.GetPlaybackProgress(ctx, user.ID, newID)
	if err != nil || prog.PositionMS != 4200000 {
		t.Fatalf("watch progress not restored across scans: %+v, err=%v", prog, err)
	}
	cw, err := db.ListContinueWatching(ctx, user.ID, 10, nil, false)
	if err != nil || len(cw) != 1 || cw[0].Item.ID != newID {
		t.Fatalf("movie not back in Continue Watching: %+v, err=%v", cw, err)
	}
	_, isFav, err := db.GetUserMediaMarksForItem(ctx, user.ID, newID)
	if err != nil || !isFav {
		t.Fatalf("favorite not restored across scans: isFav=%v err=%v", isFav, err)
	}
}

func TestScan_EpisodeReplacementPreservesProgressAndNextUp(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	user := seedUser(t, db)

	root := t.TempDir()
	showDir := filepath.Join(root, "Severance", "Season 01")
	if err := os.MkdirAll(showDir, 0o755); err != nil {
		t.Fatal(err)
	}
	ep1Old := filepath.Join(showDir, "Severance S01E01 1080p.mkv")
	ep2Old := filepath.Join(showDir, "Severance S01E02 1080p.mkv")
	_ = os.WriteFile(ep1Old, []byte("e1-1080p"), 0o644)
	_ = os.WriteFile(ep2Old, []byte("e2-1080p"), 0o644)

	svc := NewService(db, fixedDurationProber{durationMS: 3000000}, nil)
	lib, err := svc.CreateLibrary(ctx, "Shows", "shows", root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ScanSync(ctx, lib.ID, false); err != nil {
		t.Fatal(err)
	}

	eps, err := db.ListSeriesEpisodes(ctx, lib.ID, "Severance", user.ID, nil, false)
	if err != nil || len(eps) != 2 {
		t.Fatalf("expected 2 episodes, got %d, err=%v", len(eps), err)
	}
	completed := true
	if _, err := db.UpsertPlaybackProgress(ctx, user.ID, eps[0].Item.ID, 3000000, 3000000, &completed); err != nil {
		t.Fatal(err)
	}
	// Episode 2 is partially watched (Continue Watching).
	time.Sleep(5 * time.Millisecond)
	if _, err := db.UpsertPlaybackProgress(ctx, user.ID, eps[1].Item.ID, 900000, 3000000, nil); err != nil {
		t.Fatal(err)
	}

	// Upgrade E01 in-place (same scan) and upgrade E02 across two scans (delete then add).
	_ = os.Remove(ep1Old)
	_ = os.WriteFile(filepath.Join(showDir, "Severance S01E01 2160p.mkv"), []byte("e1-4k"), 0o644)
	_ = os.Remove(ep2Old)
	if _, err := svc.ScanSync(ctx, lib.ID, false); err != nil {
		t.Fatal(err)
	}

	_ = os.WriteFile(filepath.Join(showDir, "Severance S01E02 2160p.mkv"), []byte("e2-4k"), 0o644)
	if _, err := svc.ScanSync(ctx, lib.ID, false); err != nil {
		t.Fatal(err)
	}

	epsAfter, err := db.ListSeriesEpisodes(ctx, lib.ID, "Severance", user.ID, nil, false)
	if err != nil || len(epsAfter) != 2 {
		t.Fatalf("expected 2 episodes after upgrades, got %d, err=%v", len(epsAfter), err)
	}
	if epsAfter[0].Item.ID != eps[0].Item.ID {
		t.Fatalf("E01 same-scan replacement changed ID: %s -> %s", eps[0].Item.ID, epsAfter[0].Item.ID)
	}
	if epsAfter[0].Progress == nil || !epsAfter[0].Progress.Completed {
		t.Fatalf("E01 completed state lost: %+v", epsAfter[0].Progress)
	}
	if epsAfter[1].Progress == nil || epsAfter[1].Progress.PositionMS != 900000 {
		t.Fatalf("E02 watch progress lost across scans: %+v", epsAfter[1].Progress)
	}
}
