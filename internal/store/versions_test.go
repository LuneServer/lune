package store

import (
	"context"
	"path/filepath"
	"testing"
)

func TestMultiVersionDeduplicationAndSiblings(t *testing.T) {
	ctx := context.Background()
	s, err := Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer s.Close()

	if err := s.CreateLibrary(ctx, Library{ID: "lib-1", Name: "Movies", Kind: "movies", RootPath: "/media/movies"}); err != nil {
		t.Fatal(err)
	}
	if err := s.CreateLibrary(ctx, Library{ID: "lib-2", Name: "Movies 2", Kind: "movies", RootPath: "/media/movies2"}); err != nil {
		t.Fatal(err)
	}
	if err := s.CreateUser(ctx, User{
		ID: "u-1", Username: "viewer", DisplayName: "Viewer", PasswordHash: "hash", Role: "member", AllLibraries: true,
	}); err != nil {
		t.Fatal(err)
	}

	y1982 := 1982
	y2010 := 2010
	groupBR := "movie:tmdb:78"
	groupInc := "movie:tmdb:27205"

	items := []MediaItem{
		{
			ID: "br-1080p", LibraryID: "lib-1", Kind: "movie", Title: "Blade Runner", SortTitle: "Blade Runner",
			Year: &y1982, Edition: "Director's Cut", VersionGroupKey: groupBR,
			FilePath:   "/media/movies/Blade Runner (1982) [Director's Cut] 1080p.mkv",
			VideoWidth: 1920, VideoHeight: 1080, Bitrate: 10_000_000, DurationMS: 7_000_000, GenresJSON: `["Sci-Fi"]`,
		},
		{
			ID: "br-4k", LibraryID: "lib-1", Kind: "movie", Title: "Blade Runner", SortTitle: "Blade Runner",
			Year: &y1982, Edition: "Final Cut", VersionGroupKey: groupBR,
			FilePath:   "/media/movies/Blade Runner (1982) {edition-Final Cut} 2160p.mkv",
			VideoWidth: 3840, VideoHeight: 2160, Bitrate: 25_000_000, DurationMS: 7_000_000, GenresJSON: `["Sci-Fi"]`,
		},
		{
			ID: "br-theatrical", LibraryID: "lib-1", Kind: "movie", Title: "Blade Runner", SortTitle: "Blade Runner",
			Year: &y1982, Edition: "", VersionGroupKey: groupBR,
			FilePath:   "/media/movies/Blade Runner (1982) 1080p.mkv",
			VideoWidth: 1920, VideoHeight: 1080, Bitrate: 8_000_000, DurationMS: 7_000_000, GenresJSON: `["Sci-Fi"]`,
		},
		{
			// Same version_group_key in a different library must stay separate.
			ID: "br-lib2", LibraryID: "lib-2", Kind: "movie", Title: "Blade Runner", SortTitle: "Blade Runner",
			Year: &y1982, Edition: "", VersionGroupKey: groupBR,
			FilePath:   "/media/movies2/Blade Runner (1982).mkv",
			VideoWidth: 1920, VideoHeight: 1080, Bitrate: 9_000_000, DurationMS: 7_000_000, GenresJSON: `["Sci-Fi"]`,
		},
		{
			ID: "inception", LibraryID: "lib-1", Kind: "movie", Title: "Inception", SortTitle: "Inception",
			Year: &y2010, VersionGroupKey: groupInc,
			FilePath:   "/media/movies/Inception (2010).mkv",
			VideoWidth: 1920, VideoHeight: 1080, Bitrate: 12_000_000, DurationMS: 8_880_000, GenresJSON: `["Sci-Fi"]`,
		},
	}
	if err := s.UpsertMediaItemsBatch(ctx, items); err != nil {
		t.Fatalf("UpsertMediaItemsBatch: %v", err)
	}

	// 1. Listing lib-1 collapses the 3 Blade Runner versions into 1 entry with VersionCount=3, preferring 4K.
	got, total, err := s.ListMediaItems(ctx, MediaListFilter{LibraryID: "lib-1", UserID: "u-1"})
	if err != nil {
		t.Fatalf("ListMediaItems: %v", err)
	}
	if total != 2 || len(got) != 2 {
		t.Fatalf("expected total=2 len=2, got total=%d len=%d", total, len(got))
	}
	if got[0].ID != "br-4k" || got[0].VersionCount != 3 {
		t.Fatalf("expected br-4k with VersionCount=3, got id=%s count=%d", got[0].ID, got[0].VersionCount)
	}
	if got[1].ID != "inception" || got[1].VersionCount != 1 {
		t.Fatalf("expected inception with VersionCount=1, got id=%s count=%d", got[1].ID, got[1].VersionCount)
	}

	// 2. Listing across all libraries keeps lib-1 and lib-2 Blade Runner separate (total=3).
	allGot, allTotal, err := s.ListMediaItems(ctx, MediaListFilter{UserID: "u-1"})
	if err != nil {
		t.Fatalf("ListMediaItems all: %v", err)
	}
	if allTotal != 3 || len(allGot) != 3 {
		t.Fatalf("expected total=3 across libraries, got total=%d len=%d", allTotal, len(allGot))
	}

	// 3. Sibling versions ordered by edition (unlabelled first, then alphabetical) then resolution/bitrate desc.
	siblings, err := s.ListMediaItemVersions(ctx, "lib-1", groupBR)
	if err != nil {
		t.Fatalf("ListMediaItemVersions: %v", err)
	}
	if len(siblings) != 3 {
		t.Fatalf("expected 3 siblings, got %d", len(siblings))
	}
	wantOrder := []string{"br-theatrical", "br-1080p", "br-4k"}
	for i, wantID := range wantOrder {
		if siblings[i].ID != wantID {
			t.Fatalf("sibling[%d] = %s, want %s", i, siblings[i].ID, wantID)
		}
	}

	// 4. In-progress version is preferred as the representative for that user.
	if _, err := s.UpsertPlaybackProgress(ctx, "u-1", "br-1080p", 1_500_000, 7_000_000, nil); err != nil {
		t.Fatal(err)
	}
	got, _, err = s.ListMediaItems(ctx, MediaListFilter{LibraryID: "lib-1", UserID: "u-1"})
	if err != nil {
		t.Fatal(err)
	}
	if got[0].ID != "br-1080p" || got[0].VersionCount != 3 {
		t.Fatalf("expected in-progress br-1080p as representative, got id=%s count=%d", got[0].ID, got[0].VersionCount)
	}

	// 5. Continue Watching deduplicates multiple in-progress versions of the same group.
	// The most recently played one wins. Play times are stored to the millisecond, so age the
	// earlier play: two writes in the same millisecond would fall back to the ID tie-break.
	if _, err := s.db.ExecContext(ctx, `UPDATE playback_progress SET last_played_at = '2000-01-01T00:00:00.000Z' WHERE item_id = 'br-1080p'`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.UpsertPlaybackProgress(ctx, "u-1", "br-4k", 2_000_000, 7_000_000, nil); err != nil {
		t.Fatal(err)
	}
	cw, err := s.ListContinueWatching(ctx, "u-1", 10, nil, false)
	if err != nil {
		t.Fatalf("ListContinueWatching: %v", err)
	}
	if len(cw) != 1 || cw[0].Item.ID != "br-4k" {
		t.Fatalf("expected 1 deduplicated continue watching entry (br-4k), got %+v", cw)
	}

	// 6. Completing one version marks the group watched for watched/unwatched filters
	//    and clears the group from Continue Watching even if a sibling still has partial progress.
	completed := true
	if _, err := s.UpsertPlaybackProgress(ctx, "u-1", "br-4k", 7_000_000, 7_000_000, &completed); err != nil {
		t.Fatal(err)
	}
	cwAfterComplete, err := s.ListContinueWatching(ctx, "u-1", 10, nil, false)
	if err != nil {
		t.Fatalf("ListContinueWatching after completing br-4k: %v", err)
	}
	if len(cwAfterComplete) != 0 {
		t.Fatalf("expected 0 continue watching entries after completing sibling version, got %+v", cwAfterComplete)
	}
	watched, wTotal, err := s.ListMediaItems(ctx, MediaListFilter{LibraryID: "lib-1", UserID: "u-1", Watched: "watched"})
	if err != nil || wTotal != 1 || watched[0].VersionGroupKey != groupBR {
		t.Fatalf("expected Blade Runner in watched filter, got total=%d items=%+v err=%v", wTotal, watched, err)
	}
	unwatched, uTotal, err := s.ListMediaItems(ctx, MediaListFilter{LibraryID: "lib-1", UserID: "u-1", Watched: "unwatched"})
	if err != nil || uTotal != 1 || unwatched[0].ID != "inception" {
		t.Fatalf("expected only inception in unwatched filter, got total=%d items=%+v err=%v", uTotal, unwatched, err)
	}

	// 7. FindSimilarMedia excludes siblings of seed and deduplicates candidates.
	sim, _, err := s.FindSimilarMedia(ctx, items[4], nil, false, 10)
	if err != nil {
		t.Fatalf("FindSimilarMedia: %v", err)
	}
	// lib-1 Blade Runner collapses to 1, lib-2 Blade Runner is separate -> 2 total (not 4).
	if len(sim) != 2 {
		t.Fatalf("expected 2 deduplicated similar items (1 per library), got %d", len(sim))
	}
}
