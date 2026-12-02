package store

import (
	"context"
	"testing"
)

func intPtr(v int) *int { return &v }

func seedTestUserAndLib(t *testing.T, st *Store, libKind string) (User, Library) {
	t.Helper()
	ctx := context.Background()
	u := User{
		ID:           "user-1",
		Username:     "alice",
		DisplayName:  "Alice",
		PasswordHash: "hash",
		Role:         "admin",
		AllLibraries: true,
	}
	if err := st.CreateUser(ctx, u); err != nil {
		t.Fatalf("create user: %v", err)
	}
	lib := Library{
		ID:       "lib-1",
		Name:     "Test Library",
		Kind:     libKind,
		RootPath: "/media/" + libKind,
	}
	if err := st.CreateLibrary(ctx, lib); err != nil {
		t.Fatalf("create library: %v", err)
	}
	return u, lib
}

func TestMediaIdentityKeys(t *testing.T) {
	movie := MediaItem{
		Kind:   "movie",
		Title:  "The Matrix",
		Year:   intPtr(1999),
		TMDBID: "603",
		IMDBID: "TT0133093",
	}
	got := MediaIdentityKeys(movie)
	want := []string{"movie:tmdb:603", "movie:imdb:tt0133093", "movie:title:matrix:1999"}
	if len(got) != len(want) {
		t.Fatalf("movie keys = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("movie key[%d] = %q, want %q", i, got[i], want[i])
		}
	}

	ep := MediaItem{
		Kind:          "episode",
		SeriesTitle:   "The Bear",
		SeasonNumber:  intPtr(2),
		EpisodeNumber: intPtr(6),
		TMDBID:        "136315",
		EpisodeTMDBID: "444444",
		IMDBID:        "tt14452776",
	}
	gotEp := MediaIdentityKeys(ep)
	wantEp := []string{
		"episode:tmdb:136315:s2e6",
		"episode:etmdb:444444",
		"episode:imdb:tt14452776:s2e6",
		"episode:title:bear:s2e6",
	}
	if len(gotEp) != len(wantEp) {
		t.Fatalf("episode keys = %v, want %v", gotEp, wantEp)
	}
	for i := range wantEp {
		if gotEp[i] != wantEp[i] {
			t.Fatalf("episode key[%d] = %q, want %q", i, gotEp[i], wantEp[i])
		}
	}
}

func TestReplaceMediaItemByID_PreservesStateAndClampsPosition(t *testing.T) {
	ctx := context.Background()
	st := openTestStore(t)
	user, lib := seedTestUserAndLib(t, st, "movies")

	orig := MediaItem{
		ID:         "item-1",
		LibraryID:  lib.ID,
		Kind:       "movie",
		Title:      "Inception",
		SortTitle:  "Inception",
		Year:       intPtr(2010),
		TMDBID:     "27205",
		FilePath:   "/media/movies/Inception (2010)/Inception.1080p.mkv",
		DurationMS: 8880000,
	}
	if err := st.UpsertMediaItem(ctx, orig); err != nil {
		t.Fatal(err)
	}
	inProgress := false
	if _, err := st.UpsertPlaybackProgress(ctx, user.ID, orig.ID, 8800000, 8880000, &inProgress); err != nil {
		t.Fatal(err)
	}
	if err := st.AddUserMediaMark(ctx, user.ID, orig.ID, MarkKindFavorite); err != nil {
		t.Fatal(err)
	}

	// Replace with a slightly shorter cut (duration 8700000ms) under a new filename.
	replacement := orig
	replacement.FilePath = "/media/movies/Inception (2010)/Inception.2160p.Remux.mkv"
	replacement.DurationMS = 8700000
	if err := st.ReplaceMediaItemByID(ctx, replacement); err != nil {
		t.Fatalf("ReplaceMediaItemByID: %v", err)
	}

	gotItem, err := st.GetMediaItem(ctx, orig.ID)
	if err != nil {
		t.Fatal(err)
	}
	if gotItem.FilePath != replacement.FilePath {
		t.Fatalf("file_path = %q, want %q", gotItem.FilePath, replacement.FilePath)
	}

	prog, err := st.GetPlaybackProgress(ctx, user.ID, orig.ID)
	if err != nil {
		t.Fatalf("progress lost: %v", err)
	}
	if prog.DurationMS != 8700000 {
		t.Fatalf("duration_ms = %d, want 8700000", prog.DurationMS)
	}
	if prog.PositionMS != 8699000 {
		t.Fatalf("position_ms = %d, want clamped 8699000", prog.PositionMS)
	}

	_, isFav, err := st.GetUserMediaMarksForItem(ctx, user.ID, orig.ID)
	if err != nil || !isFav {
		t.Fatalf("favorite mark lost: isFav=%v, err=%v", isFav, err)
	}
}

func TestPruneAndRestoreArchivedUserState(t *testing.T) {
	ctx := context.Background()
	st := openTestStore(t)
	user, lib := seedTestUserAndLib(t, st, "movies")

	oldItem := MediaItem{
		ID:         "item-old",
		LibraryID:  lib.ID,
		Kind:       "movie",
		Title:      "Dune",
		SortTitle:  "Dune",
		Year:       intPtr(2021),
		TMDBID:     "438631",
		FilePath:   "/media/movies/Dune (2021)/Dune.1080p.mkv",
		DurationMS: 9300000,
	}
	if err := st.UpsertMediaItem(ctx, oldItem); err != nil {
		t.Fatal(err)
	}
	if _, err := st.UpsertPlaybackProgress(ctx, user.ID, oldItem.ID, 3600000, 9300000, nil); err != nil {
		t.Fatal(err)
	}
	if err := st.AddUserMediaMark(ctx, user.ID, oldItem.ID, MarkKindWatchlist); err != nil {
		t.Fatal(err)
	}
	if err := st.AddUserMediaMark(ctx, user.ID, oldItem.ID, MarkKindFavorite); err != nil {
		t.Fatal(err)
	}

	// Scan 1 prunes the deleted file; state should be archived.
	removed, err := st.PruneMediaItems(ctx, lib.ID, []string{oldItem.ID})
	if err != nil || removed != 1 {
		t.Fatalf("PruneMediaItems = %d, %v", removed, err)
	}

	// Scan 2 indexes the new file with a brand new ID.
	newItem := oldItem
	newItem.ID = "item-new"
	newItem.FilePath = "/media/movies/Dune (2021)/Dune.2160p.HDR.mkv"
	newItem.DurationMS = 9320000
	if err := st.UpsertMediaItem(ctx, newItem); err != nil {
		t.Fatal(err)
	}

	restored, err := st.RestoreArchivedUserState(ctx, lib.ID, []MediaItem{newItem})
	if err != nil {
		t.Fatalf("RestoreArchivedUserState: %v", err)
	}
	if restored != 3 { // 1 progress + 2 marks
		t.Fatalf("restored = %d, want 3", restored)
	}

	prog, err := st.GetPlaybackProgress(ctx, user.ID, newItem.ID)
	if err != nil {
		t.Fatalf("progress not restored: %v", err)
	}
	if prog.PositionMS != 3600000 || prog.DurationMS != 9320000 || prog.Completed {
		t.Fatalf("unexpected restored progress: %+v", prog)
	}

	cw, err := st.ListContinueWatching(ctx, user.ID, 10, nil, false)
	if err != nil || len(cw) != 1 || cw[0].Item.ID != newItem.ID {
		t.Fatalf("expected item in continue watching, got %+v, err=%v", cw, err)
	}

	inWatchlist, isFav, err := st.GetUserMediaMarksForItem(ctx, user.ID, newItem.ID)
	if err != nil || !inWatchlist || !isFav {
		t.Fatalf("marks not restored: watchlist=%v fav=%v err=%v", inWatchlist, isFav, err)
	}
}

func TestPruneMediaItems_MigratesToLiveSibling(t *testing.T) {
	ctx := context.Background()
	st := openTestStore(t)
	user, lib := seedTestUserAndLib(t, st, "movies")

	oldItem := MediaItem{
		ID:         "item-1080p",
		LibraryID:  lib.ID,
		Kind:       "movie",
		Title:      "Arrival",
		SortTitle:  "Arrival",
		Year:       intPtr(2016),
		TMDBID:     "329865",
		FilePath:   "/media/movies/Arrival (2016)/Arrival.1080p.mkv",
		DurationMS: 6960000,
	}
	newItem := oldItem
	newItem.ID = "item-2160p"
	newItem.FilePath = "/media/movies/Arrival (2016)/Arrival.2160p.mkv"
	newItem.DurationMS = 6980000

	if err := st.UpsertMediaItem(ctx, oldItem); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertMediaItem(ctx, newItem); err != nil {
		t.Fatal(err)
	}
	if _, err := st.UpsertPlaybackProgress(ctx, user.ID, oldItem.ID, 2400000, 6960000, nil); err != nil {
		t.Fatal(err)
	}
	if err := st.AddUserMediaMark(ctx, user.ID, oldItem.ID, MarkKindFavorite); err != nil {
		t.Fatal(err)
	}

	// Old file is deleted while new file is already indexed.
	if _, err := st.PruneMediaItems(ctx, lib.ID, []string{oldItem.ID}); err != nil {
		t.Fatalf("PruneMediaItems: %v", err)
	}

	prog, err := st.GetPlaybackProgress(ctx, user.ID, newItem.ID)
	if err != nil {
		t.Fatalf("progress not migrated to live sibling: %v", err)
	}
	if prog.PositionMS != 2400000 || prog.DurationMS != 6980000 {
		t.Fatalf("unexpected migrated progress: %+v", prog)
	}

	_, isFav, err := st.GetUserMediaMarksForItem(ctx, user.ID, newItem.ID)
	if err != nil || !isFav {
		t.Fatalf("marks not migrated: isFav=%v err=%v", isFav, err)
	}
}
