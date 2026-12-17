package store

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"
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

func TestVersionGroupWatchedFilterAndIndexPlan(t *testing.T) {
	ctx := context.Background()
	s, err := Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer s.Close()

	if err := s.CreateLibrary(ctx, Library{ID: "lib-movies", Name: "Movies", Kind: "movies", RootPath: "/media/movies"}); err != nil {
		t.Fatal(err)
	}
	if err := s.CreateLibrary(ctx, Library{ID: "lib-tv", Name: "TV", Kind: "shows", RootPath: "/media/tv"}); err != nil {
		t.Fatal(err)
	}
	if err := s.CreateUser(ctx, User{
		ID: "u-1", Username: "viewer", DisplayName: "Viewer", PasswordHash: "hash", Role: "member", AllLibraries: true,
	}); err != nil {
		t.Fatal(err)
	}

	// Bulk-insert 400 movies (with version_group_key, plus one ungrouped watched/unwatched pair)
	// and 400 completed episodes so any O(M*P*N) regression blows past the latency budget.
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	insItem, err := tx.PrepareContext(ctx, `
		INSERT INTO media_items (
			id, library_id, kind, title, sort_title, year, version_group_key, file_path, rating
		) VALUES (?, ?, ?, ?, ?, 2024, ?, ?, ?)
	`)
	if err != nil {
		t.Fatal(err)
	}
	insProg, err := tx.PrepareContext(ctx, `
		INSERT INTO playback_progress (user_id, item_id, position_ms, duration_ms, completed, play_count)
		VALUES ('u-1', ?, 1000, 1000, 1, 1)
	`)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 400; i++ {
		id := fmt.Sprintf("m-%03d", i)
		if _, err := insItem.ExecContext(ctx, id, "lib-movies", "movie", id, id, fmt.Sprintf("movie:tmdb:%d", i), "/media/movies/"+id+".mkv", float64(i%10)); err != nil {
			t.Fatal(err)
		}
	}
	// Sibling pair where only one version is completed, plus ungrouped watched/unwatched items.
	for _, row := range []struct {
		id, vg string
	}{
		{"sib-a", "movie:tmdb:9999"},
		{"sib-b", "movie:tmdb:9999"},
		{"solo-watched", ""},
		{"solo-unwatched", ""},
	} {
		if _, err := insItem.ExecContext(ctx, row.id, "lib-movies", "movie", row.id, row.id, row.vg, "/media/movies/"+row.id+".mkv", 8.5); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := insProg.ExecContext(ctx, "sib-a"); err != nil {
		t.Fatal(err)
	}
	if _, err := insProg.ExecContext(ctx, "solo-watched"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 400; i++ {
		id := fmt.Sprintf("ep-%03d", i)
		if _, err := insItem.ExecContext(ctx, id, "lib-tv", "episode", id, id, fmt.Sprintf("ep:tmdb:%d", i), "/media/tv/"+id+".mkv", 7.0); err != nil {
			t.Fatal(err)
		}
		if _, err := insProg.ExecContext(ctx, id); err != nil {
			t.Fatal(err)
		}
	}
	_ = insItem.Close()
	_ = insProg.Close()
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}

	// Verify CompletedItemIDs picks up direct and sibling-version completion.
	done, err := s.CompletedItemIDs(ctx, "u-1", []string{"sib-a", "sib-b", "solo-watched", "solo-unwatched", "m-000"})
	if err != nil {
		t.Fatalf("CompletedItemIDs: %v", err)
	}
	if !done["sib-a"] || !done["sib-b"] || !done["solo-watched"] || done["solo-unwatched"] || done["m-000"] {
		t.Fatalf("unexpected CompletedItemIDs result: %+v", done)
	}

	// Verify ListMediaItems watched/unwatched correctness and speed (was >15s before partial-index fix).
	start := time.Now()
	unwatched, uTotal, err := s.ListMediaItems(ctx, MediaListFilter{
		Kind: "movie", UserID: "u-1", Watched: "unwatched", Sort: "rating", Limit: 30,
	})
	elapsed := time.Since(start)
	if err != nil {
		t.Fatalf("ListMediaItems(unwatched): %v", err)
	}
	if uTotal != 401 || len(unwatched) != 30 {
		t.Fatalf("unwatched expected total=401 len=30, got total=%d len=%d", uTotal, len(unwatched))
	}
	if elapsed > 2*time.Second {
		t.Fatalf("ListMediaItems(unwatched) took %v; expected indexed query under 2s", elapsed)
	}

	watched, wTotal, err := s.ListMediaItems(ctx, MediaListFilter{
		Kind: "movie", UserID: "u-1", Watched: "watched", Limit: 30,
	})
	if err != nil {
		t.Fatalf("ListMediaItems(watched): %v", err)
	}
	if wTotal != 2 || len(watched) != 2 {
		t.Fatalf("watched expected total=2 len=2 (sib group + solo-watched), got total=%d len=%d", wTotal, len(watched))
	}

	// Verify SQLite uses idx_media_items_version_group for ListMediaItemVersions and sibling lookups.
	explainPlan := func(query string, args ...any) string {
		t.Helper()
		rows, err := s.reader.QueryContext(ctx, "EXPLAIN QUERY PLAN "+query, args...)
		if err != nil {
			t.Fatalf("EXPLAIN QUERY PLAN failed: %v", err)
		}
		defer rows.Close()
		var lines []string
		for rows.Next() {
			var id, parent, notused int
			var detail string
			if err := rows.Scan(&id, &parent, &notused, &detail); err != nil {
				t.Fatal(err)
			}
			lines = append(lines, detail)
		}
		return strings.Join(lines, "\n")
	}

	versionsPlan := explainPlan(`SELECT id FROM media_items WHERE library_id = ? AND version_group_key = ? AND version_group_key != ''`, "lib-movies", "movie:tmdb:9999")
	if !strings.Contains(versionsPlan, "idx_media_items_version_group") {
		t.Fatalf("ListMediaItemVersions plan missed idx_media_items_version_group:\n%s", versionsPlan)
	}
	siblingPlan := explainPlan(`
		SELECT m.id FROM media_items m
		WHERE m.kind = 'movie' AND (
			m.version_group_key = '' OR NOT EXISTS (
				SELECT 1 FROM media_items s
				CROSS JOIN playback_progress p
				WHERE s.library_id = m.library_id
				  AND s.version_group_key = m.version_group_key
				  AND s.version_group_key != ''
				  AND p.user_id = ? AND p.item_id = s.id AND p.completed = 1
			)
		)
	`, "u-1")
	if !strings.Contains(siblingPlan, "idx_media_items_version_group") {
		t.Fatalf("unwatched sibling plan missed idx_media_items_version_group:\n%s", siblingPlan)
	}
}
