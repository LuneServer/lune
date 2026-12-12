package api

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/LuneServer/lune/internal/store"
)

func TestRequestActionPathOpensTheAvailableTitle(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	for _, u := range []store.User{
		{ID: "u-all", Username: "all", DisplayName: "All", PasswordHash: "hash", Role: "member", AllLibraries: true},
		{ID: "u-none", Username: "none", DisplayName: "None", PasswordHash: "hash", Role: "member"},
	} {
		if err := db.CreateUser(ctx, u); err != nil {
			t.Fatalf("CreateUser %s: %v", u.ID, err)
		}
	}
	for _, lib := range []store.Library{
		{ID: "lib-movies", Name: "Movies", Kind: "movies", RootPath: "/movies"},
		{ID: "lib-shows", Name: "Shows", Kind: "shows", RootPath: "/shows"},
	} {
		if err := db.CreateLibrary(ctx, lib); err != nil {
			t.Fatalf("CreateLibrary %s: %v", lib.ID, err)
		}
	}
	for _, it := range []store.MediaItem{
		{ID: "m-1", LibraryID: "lib-movies", Kind: "movie", Title: "Inception", SortTitle: "inception", FilePath: "/movies/Inception.mkv", TMDBID: "27205"},
		{ID: "e-1", LibraryID: "lib-shows", Kind: "episode", Title: "Pilot", SortTitle: "pilot", SeriesTitle: "Frieren: Beyond Journey's End", FilePath: "/shows/Frieren/S01E01.mkv", TMDBID: "209867"},
	} {
		if err := db.UpsertMediaItem(ctx, it); err != nil {
			t.Fatalf("UpsertMediaItem %s: %v", it.ID, err)
		}
	}

	req := func(userID, mediaType string, tmdbID int) store.MediaRequestWithUser {
		return store.MediaRequestWithUser{MediaRequest: store.MediaRequest{UserID: userID, MediaType: mediaType, TMDBID: tmdbID}}
	}
	cases := []struct {
		name string
		req  store.MediaRequestWithUser
		want string
	}{
		{"movie opens the item", req("u-all", "movie", 27205), "/items/m-1"},
		{"show opens the series", req("u-all", "tv", 209867), "/series/lib-shows/Frieren:%20Beyond%20Journey%27s%20End"},
		{"not in the catalog falls back", req("u-all", "movie", 1), "/requests"},
		{"type mismatch falls back", req("u-all", "tv", 27205), "/requests"},
		{"inaccessible library falls back", req("u-none", "movie", 27205), "/requests"},
		{"unknown user falls back", req("u-missing", "movie", 27205), "/requests"},
	}
	for _, tc := range cases {
		if got := requestActionPath(ctx, db, tc.req); got != tc.want {
			t.Errorf("%s: requestActionPath = %q, want %q", tc.name, got, tc.want)
		}
	}
}
