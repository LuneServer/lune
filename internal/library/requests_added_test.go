package library

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/LuneServer/lune/internal/store"
)

func TestMarkAddedRequests(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(st.CreateInitialAdmin(ctx, store.User{ID: "admin", Username: "admin", PasswordHash: "h"}))
	must(st.CreateUser(ctx, store.User{ID: "outside", Username: "cara", PasswordHash: "h", Role: "member"})) // no libraries
	must(st.CreateLibrary(ctx, store.Library{ID: "films", Name: "Films", Kind: "movies", RootPath: "/f"}))
	must(st.UpsertMediaItem(ctx, store.MediaItem{ID: "m1", LibraryID: "films", Kind: "movie", Title: "A", SortTitle: "a", FilePath: "/f/a.mkv", TMDBID: "1"}))
	must(st.UpsertMediaItem(ctx, store.MediaItem{ID: "m2", LibraryID: "films", Kind: "movie", Title: "B", SortTitle: "b", FilePath: "/f/b.mkv", TMDBID: "2"}))
	for _, r := range []store.MediaRequest{
		{ID: "failed", UserID: "admin", MediaType: "movie", TMDBID: 1, Status: store.RequestStatusFailed, StatusNote: "HTTP 503"},
		{ID: "approved", UserID: "admin", MediaType: "movie", TMDBID: 2, Status: store.RequestStatusApproved},
		{ID: "declined", UserID: "admin", MediaType: "movie", TMDBID: 2, Status: store.RequestStatusDeclined},
		{ID: "a-series", UserID: "admin", MediaType: "tv", TMDBID: 1, Status: store.RequestStatusFailed},
		{ID: "missing", UserID: "admin", MediaType: "movie", TMDBID: 3, Status: store.RequestStatusFailed},
		{ID: "cant-open", UserID: "outside", MediaType: "movie", TMDBID: 1, Status: store.RequestStatusPending},
	} {
		r.Title = r.ID
		must(st.CreateMediaRequest(ctx, r))
	}

	svc := NewService(st, nil, nil)
	told := map[string]int{}
	svc.SetRequestsAvailableHook(func(reqs []store.MediaRequestWithUser) {
		for _, r := range reqs {
			told[r.ID]++
		}
	})
	for run, want := range []int{2, 0} { // safe to run again
		if n, err := svc.MarkAddedRequests(ctx); err != nil || n != want {
			t.Fatalf("run %d: MarkAddedRequests = %d, %v; want %d", run+1, n, err, want)
		}
	}
	for id, want := range map[string]string{
		"failed": "available", "approved": "available", "declined": "declined",
		"a-series": "failed", "missing": "failed", "cant-open": "pending",
	} {
		if r, err := st.GetMediaRequest(ctx, id); err != nil || r.Status != want || (want == "available" && r.StatusNote != "") {
			t.Errorf("%s = %s %q, %v; want %s", id, r.Status, r.StatusNote, err, want)
		}
	}
	if len(told) != 2 || told["failed"] != 1 || told["approved"] != 1 {
		t.Errorf("told = %v", told)
	}
}
