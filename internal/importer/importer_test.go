package importer

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/store"
)

func intPtr(v int) *int { return &v }

type handlerRoundTripper struct {
	handler http.Handler
}

func (rt handlerRoundTripper) RoundTrip(req *http.Request) (*http.Response, error) {
	rec := httptest.NewRecorder()
	rt.handler.ServeHTTP(rec, req)
	return rec.Result(), nil
}

func newMockHTTPClient(h http.Handler) *http.Client {
	return &http.Client{Transport: handlerRoundTripper{handler: h}}
}

func setupTestStoreAndCatalog(t *testing.T) (*store.Store, store.User, store.User, string, string, map[string]store.MediaItem) {
	t.Helper()
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	libA := store.Library{ID: "lib-a", Name: "Movies & Shows", Kind: "movies", RootPath: "/media/a"}
	libB := store.Library{ID: "lib-b", Name: "Restricted Library", Kind: "movies", RootPath: "/media/b"}
	if err := db.CreateLibrary(ctx, libA); err != nil {
		t.Fatalf("CreateLibrary A: %v", err)
	}
	if err := db.CreateLibrary(ctx, libB); err != nil {
		t.Fatalf("CreateLibrary B: %v", err)
	}

	adminUser := store.User{
		ID:           "user-admin",
		Username:     "admin",
		DisplayName:  "Admin",
		PasswordHash: "hash",
		Role:         "admin",
		AllLibraries: true,
	}
	if err := db.CreateUserWithLibraries(ctx, adminUser, nil); err != nil {
		t.Fatalf("CreateUser admin: %v", err)
	}

	restrictedUser := store.User{
		ID:           "user-restricted",
		Username:     "member",
		DisplayName:  "Member",
		PasswordHash: "hash",
		Role:         "member",
		AllLibraries: false,
	}
	if err := db.CreateUserWithLibraries(ctx, restrictedUser, []string{libA.ID}); err != nil {
		t.Fatalf("CreateUser restricted: %v", err)
	}

	items := []store.MediaItem{
		{
			ID:         "item-matrix",
			LibraryID:  libA.ID,
			Kind:       "movie",
			Title:      "The Matrix",
			SortTitle:  "Matrix",
			Year:       intPtr(1999),
			FilePath:   "/media/a/The Matrix (1999).mkv",
			DurationMS: 8160000,
			TMDBID:     "603",
			IMDBID:     "tt0133093",
		},
		{
			ID:         "item-inception",
			LibraryID:  libA.ID,
			Kind:       "movie",
			Title:      "Inception",
			SortTitle:  "Inception",
			Year:       intPtr(2010),
			FilePath:   "/media/a/Inception (2010).mkv",
			DurationMS: 8880000,
			IMDBID:     "tt1375666",
		},
		{
			ID:            "item-bb-s01e01",
			LibraryID:     libA.ID,
			Kind:          "episode",
			Title:         "Pilot",
			SortTitle:     "Pilot",
			SeriesTitle:   "Breaking Bad",
			SeasonNumber:  intPtr(1),
			EpisodeNumber: intPtr(1),
			FilePath:      "/media/a/Breaking Bad/S01E01.mkv",
			DurationMS:    3480000,
			TMDBID:        "1396",
			IMDBID:        "tt0903747",
			EpisodeTMDBID: "62085",
			EpisodeIMDBID: "tt0959621",
		},
		{
			ID:         "item-secret",
			LibraryID:  libB.ID,
			Kind:       "movie",
			Title:      "Secret Film",
			SortTitle:  "Secret Film",
			Year:       intPtr(2022),
			FilePath:   "/media/b/Secret Film (2022).mkv",
			DurationMS: 6000000,
			TMDBID:     "99999",
		},
	}

	if err := db.UpsertMediaItemsBatch(ctx, items); err != nil {
		t.Fatalf("UpsertMediaItemsBatch: %v", err)
	}

	byID := make(map[string]store.MediaItem, len(items))
	for _, it := range items {
		byID[it.ID] = it
	}
	return db, adminUser, restrictedUser, libA.ID, libB.ID, byID
}

func TestPlexConnectionAndImport(t *testing.T) {
	ctx := context.Background()
	db, adminUser, _, _, _, _ := setupTestStoreAndCatalog(t)

	viewedAt := time.Date(2025, 11, 15, 20, 30, 0, 0, time.UTC)

	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Plex-Token") != "valid-plex-token" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if r.Header.Get("Accept") != "application/json" {
			t.Errorf("expected Accept: application/json, got %q", r.Header.Get("Accept"))
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"MediaContainer": map[string]any{
					"friendlyName": "Living Room Plex",
					"version":      "1.41.0.8994",
				},
			})
		case "/library/sections":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"MediaContainer": map[string]any{
					"Directory": []map[string]any{
						{"key": "1", "type": "movie", "title": "Movies"},
						{"key": "2", "type": "show", "title": "TV Shows"},
						{"key": "3", "type": "artist", "title": "Music"},
					},
				},
			})
		case "/library/sections/1/all":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"MediaContainer": map[string]any{
					"totalSize": 3,
					"Metadata": []map[string]any{
						{
							"ratingKey":    "101",
							"type":         "movie",
							"title":        "The Matrix",
							"year":         1999,
							"viewCount":    2,
							"viewOffset":   0,
							"duration":     8160000,
							"lastViewedAt": viewedAt.Unix(),
							"Guid":         []map[string]string{{"id": "tmdb://603"}, {"id": "imdb://tt0133093"}},
						},
						{
							"ratingKey":    "102",
							"type":         "movie",
							"title":        "Inception",
							"year":         2010,
							"viewCount":    0,
							"viewOffset":   1800000,
							"duration":     8880000,
							"lastViewedAt": viewedAt.Unix(),
							"guid":         "com.plexapp.agents.imdb://tt1375666?lang=en",
						},
						{
							"ratingKey": "103",
							"type":      "movie",
							"title":     "Unwatched Movie",
							"year":      2020,
							"viewCount": 0,
						},
					},
				},
			})
		case "/library/sections/2/all":
			if r.URL.Query().Get("type") == "2" {
				_ = json.NewEncoder(w).Encode(map[string]any{
					"MediaContainer": map[string]any{
						"totalSize": 1,
						"Metadata": []map[string]any{
							{
								"ratingKey": "200",
								"type":      "show",
								"title":     "Breaking Bad",
								"year":      2008,
								"Guid":      []map[string]string{{"id": "tmdb://1396"}, {"id": "imdb://tt0903747"}},
							},
						},
					},
				})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"MediaContainer": map[string]any{
					"totalSize": 2,
					"Metadata": []map[string]any{
						{
							"ratingKey":            "201",
							"grandparentRatingKey": "200",
							"grandparentTitle":     "Breaking Bad",
							"type":                 "episode",
							"title":                "Pilot",
							"parentIndex":          1,
							"index":                1,
							"viewCount":            1,
							"viewOffset":           0,
							"duration":             3480000,
							"lastViewedAt":         viewedAt.Unix(),
							"Guid":                 []map[string]string{{"id": "tmdb://62085"}},
						},
						{
							"ratingKey":            "202",
							"grandparentRatingKey": "200",
							"grandparentTitle":     "Breaking Bad",
							"type":                 "episode",
							"title":                "Cat's in the Bag...",
							"parentIndex":          1,
							"index":                2,
							"viewCount":            1,
							"duration":             2900000,
						},
					},
				},
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	})
	const plexURL = "http://plex.mock.local:32400"
	svc := NewService(db, nil)
	svc.SetHTTPClient(newMockHTTPClient(mux))

	// Invalid token fails with ErrUpstreamAuth.
	if _, err := svc.TestConnection(ctx, TestConnectionRequest{
		Source:    SourcePlex,
		ServerURL: plexURL,
		Token:     "bad-token",
	}); !errors.Is(err, ErrUpstreamAuth) {
		t.Fatalf("expected ErrUpstreamAuth, got %v", err)
	}

	// Valid connection test.
	testRes, err := svc.TestConnection(ctx, TestConnectionRequest{
		Source:    SourcePlex,
		ServerURL: plexURL,
		Token:     "valid-plex-token",
	})
	if err != nil {
		t.Fatalf("TestConnection: %v", err)
	}
	if !testRes.OK || testRes.ServerName != "Living Room Plex" || testRes.SectionCount != 2 {
		t.Fatalf("unexpected test result: %+v", testRes)
	}

	// Dry run computes matches without writing anything.
	dryRes, err := svc.ImportWatchState(ctx, adminUser, ImportRequest{
		Source:    SourcePlex,
		ServerURL: plexURL,
		Token:     "valid-plex-token",
		DryRun:    true,
	})
	if err != nil {
		t.Fatalf("dry run import: %v", err)
	}
	if dryRes.TotalSourceItems != 4 || dryRes.Matched != 3 || dryRes.Unmatched != 1 || dryRes.Applied != 3 {
		t.Fatalf("unexpected dry run counts: %+v", dryRes)
	}
	if _, err := db.GetPlaybackProgress(ctx, adminUser.ID, "item-matrix"); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("dry run should not persist progress, got err=%v", err)
	}

	// Pre-populate Inception progress to verify overwrite=false preservation.
	if _, err := db.UpsertPlaybackProgress(ctx, adminUser.ID, "item-inception", 420000, 8880000, nil); err != nil {
		t.Fatalf("seed progress: %v", err)
	}

	// Live import with overwrite=false.
	res, err := svc.ImportWatchState(ctx, adminUser, ImportRequest{
		Source:    SourcePlex,
		ServerURL: plexURL,
		Token:     "valid-plex-token",
		DryRun:    false,
		Overwrite: false,
	})
	if err != nil {
		t.Fatalf("live import: %v", err)
	}
	if res.Matched != 3 || res.Applied != 2 || res.Skipped != 1 || res.Unmatched != 1 {
		t.Fatalf("unexpected live import counts: %+v", res)
	}

	// Matrix should be completed with play_count=2 and preserved last_played_at.
	matrixProg, err := db.GetPlaybackProgress(ctx, adminUser.ID, "item-matrix")
	if err != nil {
		t.Fatalf("GetPlaybackProgress matrix: %v", err)
	}
	if !matrixProg.Completed || matrixProg.PlayCount != 2 || !matrixProg.LastPlayedAt.Equal(viewedAt) {
		t.Fatalf("unexpected matrix progress: %+v", matrixProg)
	}

	// Inception should preserve existing 420000ms position because overwrite=false.
	incProg, err := db.GetPlaybackProgress(ctx, adminUser.ID, "item-inception")
	if err != nil {
		t.Fatalf("GetPlaybackProgress inception: %v", err)
	}
	if incProg.PositionMS != 420000 {
		t.Fatalf("expected preserved position 420000, got %d", incProg.PositionMS)
	}

	// Episode S01E01 should be completed.
	epProg, err := db.GetPlaybackProgress(ctx, adminUser.ID, "item-bb-s01e01")
	if err != nil {
		t.Fatalf("GetPlaybackProgress ep: %v", err)
	}
	if !epProg.Completed || epProg.PlayCount != 1 {
		t.Fatalf("unexpected episode progress: %+v", epProg)
	}

	// Re-run with overwrite=true updates Inception to 1800000ms.
	overRes, err := svc.ImportWatchState(ctx, adminUser, ImportRequest{
		Source:    SourcePlex,
		ServerURL: plexURL,
		Token:     "valid-plex-token",
		Overwrite: true,
	})
	if err != nil {
		t.Fatalf("overwrite import: %v", err)
	}
	if overRes.Applied != 3 {
		t.Fatalf("expected 3 applied on overwrite=true, got %+v", overRes)
	}
	incProg, _ = db.GetPlaybackProgress(ctx, adminUser.ID, "item-inception")
	if incProg.PositionMS != 1800000 {
		t.Fatalf("expected overwritten position 1800000, got %d", incProg.PositionMS)
	}
}

func TestJellyfinAPIKeyAndEmbyPasswordImport(t *testing.T) {
	ctx := context.Background()
	db, adminUser, _, _, _, _ := setupTestStoreAndCatalog(t)

	lastPlayed := "2025-12-01T18:00:00Z"

	// 1. Jellyfin mock server with API key auth.
	jfHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Emby-Token") != "jf-api-key" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/System/Info/Public":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ServerName": "Home Jellyfin",
				"Version":    "10.10.3",
			})
		case "/Users":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"Id": "jf-u1", "Name": "Alice", "Policy": map[string]bool{"IsAdministrator": true}},
				{"Id": "jf-u2", "Name": "Bob", "Policy": map[string]bool{"IsAdministrator": false}},
			})
		case "/Users/jf-u1/Items":
			if r.URL.Query().Get("IncludeItemTypes") == "Series" {
				_ = json.NewEncoder(w).Encode(map[string]any{
					"TotalRecordCount": 1,
					"Items": []map[string]any{
						{
							"Id":          "series-bb",
							"Type":        "Series",
							"Name":        "Breaking Bad",
							"ProviderIds": map[string]string{"Tmdb": "1396", "Imdb": "tt0903747"},
						},
					},
				})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"TotalRecordCount": 2,
				"Items": []map[string]any{
					{
						"Id":             "jf-m1",
						"Type":           "Movie",
						"Name":           "The Matrix",
						"ProductionYear": 1999,
						"RunTimeTicks":   int64(8160000) * jellyfinTicksPerMS,
						"ProviderIds":    map[string]string{"Tmdb": "603"},
						"UserData": map[string]any{
							"Played":                true,
							"PlayCount":             3,
							"PlaybackPositionTicks": 0,
							"LastPlayedDate":        lastPlayed,
							"IsFavorite":            true,
						},
					},
					{
						"Id":                "jf-ep1",
						"Type":              "Episode",
						"Name":              "Pilot",
						"SeriesId":          "series-bb",
						"SeriesName":        "Breaking Bad",
						"ParentIndexNumber": 1,
						"IndexNumber":       1,
						"RunTimeTicks":      int64(3480000) * jellyfinTicksPerMS,
						"UserData": map[string]any{
							"Played":                false,
							"PlayCount":             0,
							"PlaybackPositionTicks": int64(900000) * jellyfinTicksPerMS,
							"LastPlayedDate":        lastPlayed,
							"IsFavorite":            false,
						},
					},
				},
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	})

	const jfURL = "http://jellyfin.mock.local:8096"
	svc := NewService(db, nil)
	svc.SetHTTPClient(newMockHTTPClient(jfHandler))

	jfTest, err := svc.TestConnection(ctx, TestConnectionRequest{
		Source:    SourceJellyfin,
		ServerURL: jfURL,
		Token:     "jf-api-key",
	})
	if err != nil {
		t.Fatalf("Jellyfin TestConnection: %v", err)
	}
	if !jfTest.OK || jfTest.ServerName != "Home Jellyfin" || len(jfTest.Users) != 2 {
		t.Fatalf("unexpected Jellyfin test result: %+v", jfTest)
	}

	jfRes, err := svc.ImportWatchState(ctx, adminUser, ImportRequest{
		Source:       SourceJellyfin,
		ServerURL:    jfURL,
		Token:        "jf-api-key",
		RemoteUserID: "jf-u1",
	})
	if err != nil {
		t.Fatalf("Jellyfin ImportWatchState: %v", err)
	}
	if jfRes.Matched != 2 || jfRes.Applied != 2 || jfRes.FavoritesAdded != 1 {
		t.Fatalf("unexpected Jellyfin import result: %+v", jfRes)
	}

	_, fav, err := db.GetUserMediaMarksForItem(ctx, adminUser.ID, "item-matrix")
	if err != nil || !fav {
		t.Fatalf("expected item-matrix to be favorited, fav=%v err=%v", fav, err)
	}
	epProg, err := db.GetPlaybackProgress(ctx, adminUser.ID, "item-bb-s01e01")
	if err != nil || epProg.PositionMS != 900000 || epProg.Completed {
		t.Fatalf("unexpected episode progress from Jellyfin: %+v err=%v", epProg, err)
	}

	// 2. Emby mock server with username/password auth (non-admin: /Users returns 403).
	embyHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/Users/AuthenticateByName":
			var creds struct {
				Username string `json:"Username"`
				Pw       string `json:"Pw"`
			}
			_ = json.NewDecoder(r.Body).Decode(&creds)
			if creds.Username != "embyuser" || creds.Pw != "embysecret" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"AccessToken": "emby-session-token",
				"User":        map[string]any{"Id": "emby-u9", "Name": "embyuser"},
			})
		case "/System/Info/Public":
			_ = json.NewEncoder(w).Encode(map[string]any{"ServerName": "My Emby", "Version": "4.8.10"})
		case "/Users":
			w.WriteHeader(http.StatusForbidden)
		case "/Users/emby-u9/Items":
			if !strings.Contains(r.Header.Get("Authorization"), "emby-session-token") && r.Header.Get("X-Emby-Token") != "emby-session-token" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			if r.URL.Query().Get("IncludeItemTypes") == "Series" {
				_ = json.NewEncoder(w).Encode(map[string]any{"TotalRecordCount": 0, "Items": []any{}})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"TotalRecordCount": 1,
				"Items": []map[string]any{
					{
						"Id":             "emby-m1",
						"Type":           "Movie",
						"Name":           "Inception",
						"ProductionYear": 2010,
						"RunTimeTicks":   int64(8880000) * jellyfinTicksPerMS,
						"ProviderIds":    map[string]string{"Imdb": "tt1375666"},
						"UserData": map[string]any{
							"Played":     true,
							"PlayCount":  1,
							"IsFavorite": true,
						},
					},
				},
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	})

	const embyURL = "http://emby.mock.local:8096"
	svc.SetHTTPClient(newMockHTTPClient(embyHandler))

	embyTest, err := svc.TestConnection(ctx, TestConnectionRequest{
		Source:    SourceEmby,
		ServerURL: embyURL,
		Username:  "embyuser",
		Password:  "embysecret",
	})
	if err != nil {
		t.Fatalf("Emby TestConnection: %v", err)
	}
	if !embyTest.OK || len(embyTest.Users) != 1 || embyTest.Users[0].ID != "emby-u9" {
		t.Fatalf("unexpected Emby test result: %+v", embyTest)
	}

	embyRes, err := svc.ImportWatchState(ctx, adminUser, ImportRequest{
		Source:    SourceEmby,
		ServerURL: embyURL,
		Username:  "embyuser",
		Password:  "embysecret",
	})
	if err != nil {
		t.Fatalf("Emby ImportWatchState: %v", err)
	}
	if embyRes.Matched != 1 || embyRes.Applied != 1 {
		t.Fatalf("unexpected Emby import result: %+v", embyRes)
	}
	incProg, err := db.GetPlaybackProgress(ctx, adminUser.ID, "item-inception")
	if err != nil || !incProg.Completed {
		t.Fatalf("expected Inception completed from Emby, got %+v err=%v", incProg, err)
	}
}

func TestExportReimportRoundTripAndACLEnforcement(t *testing.T) {
	ctx := context.Background()
	db, adminUser, restrictedUser, _, _, _ := setupTestStoreAndCatalog(t)
	svc := NewService(db, nil)

	// Seed admin user with progress & marks across BOTH libraries (A and B).
	completed := true
	if _, err := db.UpsertPlaybackProgress(ctx, adminUser.ID, "item-matrix", 0, 8160000, &completed); err != nil {
		t.Fatalf("seed matrix: %v", err)
	}
	if err := db.AddUserMediaMark(ctx, adminUser.ID, "item-matrix", store.MarkKindFavorite); err != nil {
		t.Fatalf("fav matrix: %v", err)
	}
	if _, err := db.UpsertPlaybackProgress(ctx, adminUser.ID, "item-bb-s01e01", 650000, 3480000, nil); err != nil {
		t.Fatalf("seed ep: %v", err)
	}
	if err := db.AddUserMediaMark(ctx, adminUser.ID, "item-inception", store.MarkKindWatchlist); err != nil {
		t.Fatalf("watchlist inception: %v", err)
	}
	if _, err := db.UpsertPlaybackProgress(ctx, adminUser.ID, "item-secret", 0, 6000000, &completed); err != nil {
		t.Fatalf("seed secret: %v", err)
	}

	// Export admin's watch state (sees all 4 items).
	exportDoc, err := svc.ExportWatchState(ctx, adminUser)
	if err != nil {
		t.Fatalf("ExportWatchState admin: %v", err)
	}
	if exportDoc.Version != ExportFormatVersion || len(exportDoc.Items) != 4 {
		t.Fatalf("expected 4 exported items for admin, got %+v", exportDoc)
	}

	// Import admin's full export into restrictedUser (who only has access to lib-a, NOT lib-b).
	res, err := svc.ImportWatchState(ctx, restrictedUser, ImportRequest{
		Source: SourceJSON,
		Data:   &exportDoc,
	})
	if err != nil {
		t.Fatalf("JSON import into restrictedUser: %v", err)
	}
	// item-secret in lib-b must be unmatched due to library ACL!
	if res.Matched != 3 || res.Unmatched != 1 || res.Applied != 3 || res.FavoritesAdded != 1 || res.WatchlistAdded != 1 {
		t.Fatalf("unexpected ACL-filtered JSON import result: %+v", res)
	}

	// Verify restrictedUser never got progress for item-secret.
	if _, err := db.GetPlaybackProgress(ctx, restrictedUser.ID, "item-secret"); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("restricted user should not have progress on inaccessible lib-b item, err=%v", err)
	}

	// Verify Matrix completed + favorite, Episode in-progress, Inception in watchlist.
	mProg, err := db.GetPlaybackProgress(ctx, restrictedUser.ID, "item-matrix")
	if err != nil || !mProg.Completed {
		t.Fatalf("expected restricted user matrix completed, got %+v err=%v", mProg, err)
	}
	_, mFav, _ := db.GetUserMediaMarksForItem(ctx, restrictedUser.ID, "item-matrix")
	if !mFav {
		t.Fatalf("expected restricted user matrix favorited")
	}
	epProg, err := db.GetPlaybackProgress(ctx, restrictedUser.ID, "item-bb-s01e01")
	if err != nil || epProg.PositionMS != 650000 || epProg.Completed {
		t.Fatalf("expected restricted user episode at 650000ms, got %+v err=%v", epProg, err)
	}
	incWL, _, _ := db.GetUserMediaMarksForItem(ctx, restrictedUser.ID, "item-inception")
	if !incWL {
		t.Fatalf("expected restricted user inception in watchlist")
	}

	// Export restrictedUser's watch state -> should only contain the 3 lib-a items.
	memberExport, err := svc.ExportWatchState(ctx, restrictedUser)
	if err != nil {
		t.Fatalf("ExportWatchState restrictedUser: %v", err)
	}
	if len(memberExport.Items) != 3 {
		t.Fatalf("expected 3 exported items for restricted user, got %d", len(memberExport.Items))
	}
}
