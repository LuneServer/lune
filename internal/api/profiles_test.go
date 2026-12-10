package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/library"
	"github.com/LuneServer/lune/internal/store"
	"github.com/LuneServer/lune/internal/stream"
)

func doReq(h http.Handler, method, path, body string, cookie *http.Cookie, bearer string) *httptest.ResponseRecorder {
	var buf *bytes.Buffer
	if body != "" {
		buf = bytes.NewBufferString(body)
	} else {
		buf = &bytes.Buffer{}
	}
	req := httptest.NewRequest(method, path, buf)
	setupFromLAN(req)
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if cookie != nil {
		req.AddCookie(cookie)
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func findCookie(rec *httptest.ResponseRecorder, name string) *http.Cookie {
	for _, c := range rec.Result().Cookies() {
		if c.Name == name {
			return c
		}
	}
	return nil
}

func TestHouseholdProfilesParentalControlsPINAndSwitching(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	authSvc := auth.NewService(db, nil)
	libSvc := library.NewService(db, nil, nil)
	streamSvc, err := stream.NewService(ctx, db, dataDir, nil)
	if err != nil {
		t.Fatalf("stream.NewService: %v", err)
	}
	defer streamSvc.Shutdown()

	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeLocal, DataDir: dataDir},
		Store:     db,
		Auth:      authSvc,
		Library:   libSvc,
		Stream:    streamSvc,
		StartedAt: time.Now(),
	})

	// 1. Create initial admin.
	setupRec := doReq(h, http.MethodPost, "/api/v1/setup", `{"username":"parent","display_name":"Parent","password":"parent-password-123"}`, nil, "")
	if setupRec.Code != http.StatusCreated {
		t.Fatalf("setup status=%d body=%s", setupRec.Code, setupRec.Body.String())
	}
	var setupResp struct {
		User UserDTO `json:"user"`
	}
	_ = json.Unmarshal(setupRec.Body.Bytes(), &setupResp)
	adminCookie := findCookie(setupRec, sessionCookieName)
	if adminCookie == nil {
		t.Fatalf("expected session cookie from setup")
	}
	if !setupResp.User.HouseholdVisible || setupResp.User.HasPIN || setupResp.User.IsKids {
		t.Fatalf("unexpected initial admin profile flags: %+v", setupResp.User)
	}

	// 2. Kids profile cannot have admin role -> 422.
	badKidsRec := doReq(h, http.MethodPost, "/api/v1/admin/users", `{"username":"badkid","password":"kid-password-123","role":"admin","is_kids":true}`, adminCookie, "")
	if badKidsRec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for kids+admin, got %d body=%s", badKidsRec.Code, badKidsRec.Body.String())
	}

	// 3. Create Kids managed profile in Parent's household (omitting max_content_rating -> defaults to PG).
	kidRec := doReq(h, http.MethodPost, "/api/v1/profiles", `{"display_name":"Kiddo","is_kids":true}`, adminCookie, "")
	if kidRec.Code != http.StatusCreated {
		t.Fatalf("create kids profile status=%d body=%s", kidRec.Code, kidRec.Body.String())
	}
	var kidProfile ProfileSummaryDTO
	_ = json.Unmarshal(kidRec.Body.Bytes(), &kidProfile)
	if !kidProfile.IsKids || !kidProfile.IsManaged || kidProfile.MaxContentRating != "PG" {
		t.Fatalf("unexpected kids profile DTO: %+v", kidProfile)
	}

	// Verify admin user view exposes is_managed, owner_id, and can_request=false for the managed profile.
	kidAdminRec := doReq(h, http.MethodGet, "/api/v1/admin/users/"+kidProfile.ID, "", adminCookie, "")
	if kidAdminRec.Code != http.StatusOK {
		t.Fatalf("admin get managed profile status=%d body=%s", kidAdminRec.Code, kidAdminRec.Body.String())
	}
	var kidUser AdminUserDTO
	_ = json.Unmarshal(kidAdminRec.Body.Bytes(), &kidUser)
	if !kidUser.IsKids || !kidUser.IsManaged || kidUser.OwnerID != setupResp.User.ID || kidUser.MaxContentRating != "PG" || kidUser.CanRequest || !kidUser.HouseholdVisible {
		t.Fatalf("unexpected kids user DTO: %+v", kidUser)
	}

	// 4. Create separate top-level member (different household, also household_visible=false).
	hiddenRec := doReq(h, http.MethodPost, "/api/v1/admin/users", `{"username":"guest","display_name":"Guest","password":"guest-password-123","role":"member","household_visible":false}`, adminCookie, "")
	if hiddenRec.Code != http.StatusCreated {
		t.Fatalf("create hidden user status=%d body=%s", hiddenRec.Code, hiddenRec.Body.String())
	}
	var hiddenUser AdminUserDTO
	_ = json.Unmarshal(hiddenRec.Body.Bytes(), &hiddenUser)
	if hiddenUser.HouseholdVisible || hiddenUser.IsManaged {
		t.Fatalf("unexpected guest user DTO: %+v", hiddenUser)
	}

	// 5. Seed movies, series, and collections across rating tiers.
	mediaDir := t.TempDir()
	gFile := filepath.Join(mediaDir, "cartoon.mp4")
	rFile := filepath.Join(mediaDir, "thriller.mp4")
	_ = os.WriteFile(gFile, []byte("fake-mp4-g"), 0o644)
	_ = os.WriteFile(rFile, []byte("fake-mp4-r"), 0o644)

	if err := db.CreateLibrary(ctx, store.Library{ID: "lib-mov", Name: "Movies", Kind: "movies", RootPath: mediaDir}); err != nil {
		t.Fatalf("CreateLibrary: %v", err)
	}
	tvDir := t.TempDir()
	if err := db.CreateLibrary(ctx, store.Library{ID: "lib-tv", Name: "Shows", Kind: "shows", RootPath: tvDir}); err != nil {
		t.Fatalf("CreateLibrary tv: %v", err)
	}
	epGFile := filepath.Join(tvDir, "kidsshow-s01e01.mp4")
	epMAFile := filepath.Join(tvDir, "adultshow-s01e01.mp4")
	_ = os.WriteFile(epGFile, []byte("fake-mp4-ep-g"), 0o644)
	_ = os.WriteFile(epMAFile, []byte("fake-mp4-ep-ma"), 0o644)
	if err := db.UpsertMediaItem(ctx, store.MediaItem{ID: "item-g", LibraryID: "lib-mov", Kind: "movie", Title: "Cartoon", SortTitle: "Cartoon", FilePath: gFile, Container: "mp4", VideoCodec: "h264", AudioCodec: "aac", ContentRating: "G", GenresJSON: `["Family"]`}); err != nil {
		t.Fatalf("UpsertMediaItem item-g: %v", err)
	}
	if err := db.UpsertMediaItem(ctx, store.MediaItem{ID: "item-r", LibraryID: "lib-mov", Kind: "movie", Title: "Thriller", SortTitle: "Thriller", FilePath: rFile, Container: "mp4", VideoCodec: "h264", AudioCodec: "aac", ContentRating: "R", GenresJSON: `["Family"]`}); err != nil {
		t.Fatalf("UpsertMediaItem item-r: %v", err)
	}
	s1, e1 := 1, 1
	if err := db.UpsertMediaItem(ctx, store.MediaItem{ID: "ep-g", LibraryID: "lib-tv", Kind: "episode", Title: "Pilot", SortTitle: "Pilot", SeriesTitle: "Kids Show", SeasonNumber: &s1, EpisodeNumber: &e1, FilePath: epGFile, ContentRating: "TV-Y7"}); err != nil {
		t.Fatalf("UpsertMediaItem ep-g: %v", err)
	}
	if err := db.UpsertMediaItem(ctx, store.MediaItem{ID: "ep-ma", LibraryID: "lib-tv", Kind: "episode", Title: "Pilot", SortTitle: "Pilot", SeriesTitle: "Adult Show", SeasonNumber: &s1, EpisodeNumber: &e1, FilePath: epMAFile, ContentRating: "TV-MA"}); err != nil {
		t.Fatalf("UpsertMediaItem ep-ma: %v", err)
	}

	// Enable collections and create one mixed + one R-only collection.
	_ = db.SaveCollectionsConfig(ctx, store.CollectionsConfig{Enabled: true, AutoTMDBCollections: false})
	mixCol, _ := db.CreateCollection(ctx, store.Collection{ID: "col-mix", Name: "Mixed"})
	_ = db.AddItemsToCollection(ctx, mixCol.ID, []string{"item-g", "item-r"})
	rCol, _ := db.CreateCollection(ctx, store.Collection{ID: "col-r", Name: "R Only"})
	_ = db.AddItemsToCollection(ctx, rCol.ID, []string{"item-r"})

	// 6. Parent sets a 4-digit PIN via PUT /api/v1/users/me/pin.
	badPinRec := doReq(h, http.MethodPut, "/api/v1/users/me/pin", `{"pin":"12"}`, adminCookie, "")
	if badPinRec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for 2-digit PIN, got %d", badPinRec.Code)
	}
	nonDigitPinRec := doReq(h, http.MethodPut, "/api/v1/users/me/pin", `{"pin":"12ab"}`, adminCookie, "")
	if nonDigitPinRec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for non-digit PIN, got %d", nonDigitPinRec.Code)
	}
	setPinRec := doReq(h, http.MethodPut, "/api/v1/users/me/pin", `{"pin":"4829"}`, adminCookie, "")
	if setPinRec.Code != http.StatusOK {
		t.Fatalf("set PIN status=%d body=%s", setPinRec.Code, setPinRec.Body.String())
	}
	var pinResp struct {
		HasPIN bool `json:"has_pin"`
	}
	_ = json.Unmarshal(setPinRec.Body.Bytes(), &pinResp)
	if !pinResp.HasPIN {
		t.Fatalf("expected has_pin=true")
	}

	// 7. GET /api/v1/profiles returns Parent (has_pin=true, current=true) and Kiddo (is_kids=true), hiding Guest.
	profRec := doReq(h, http.MethodGet, "/api/v1/profiles", "", adminCookie, "")
	if profRec.Code != http.StatusOK {
		t.Fatalf("list profiles status=%d body=%s", profRec.Code, profRec.Body.String())
	}
	if strings.Contains(profRec.Body.String(), "pin_hash") || strings.Contains(profRec.Body.String(), "argon2id") {
		t.Fatalf("profiles response leaked PIN hash: %s", profRec.Body.String())
	}
	var profResp struct {
		Profiles []ProfileSummaryDTO `json:"profiles"`
	}
	_ = json.Unmarshal(profRec.Body.Bytes(), &profResp)
	if len(profResp.Profiles) != 2 {
		t.Fatalf("expected 2 household profiles (Parent + Kiddo), got %d: %+v", len(profResp.Profiles), profResp.Profiles)
	}
	if !profResp.Profiles[0].HasPIN || !profResp.Profiles[0].Current || !profResp.Profiles[1].IsKids {
		t.Fatalf("unexpected profiles payload: %+v", profResp.Profiles)
	}

	// 8. Switch from Parent to Kiddo (no PIN required) via web cookie.
	switchToKidRec := doReq(h, http.MethodPost, "/api/v1/profiles/switch", `{"profile_id":"`+kidUser.ID+`"}`, adminCookie, "")
	if switchToKidRec.Code != http.StatusOK {
		t.Fatalf("switch to kids status=%d body=%s", switchToKidRec.Code, switchToKidRec.Body.String())
	}
	kidCookie := findCookie(switchToKidRec, sessionCookieName)
	if kidCookie == nil {
		t.Fatalf("expected new session cookie after web profile switch")
	}
	// Old parent cookie must be revoked.
	oldMeRec := doReq(h, http.MethodGet, "/api/v1/auth/me", "", adminCookie, "")
	if oldMeRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected old session revoked after switch, got %d", oldMeRec.Code)
	}

	// 9. Verify Kiddo's parental controls across catalog, detail, similar, collections, and playback!
	itemsRec := doReq(h, http.MethodGet, "/api/v1/items?library_id=lib-mov", "", kidCookie, "")
	if itemsRec.Code != http.StatusOK {
		t.Fatalf("kids list items status=%d", itemsRec.Code)
	}
	var itemsResp struct {
		Items []MediaItemSummaryDTO `json:"items"`
		Total int                   `json:"total"`
	}
	_ = json.Unmarshal(itemsRec.Body.Bytes(), &itemsResp)
	if itemsResp.Total != 1 || len(itemsResp.Items) != 1 || itemsResp.Items[0].ID != "item-g" {
		t.Fatalf("expected only item-g for kids profile, got %+v", itemsResp)
	}

	// Direct item access to R-rated movie -> 403.
	rItemRec := doReq(h, http.MethodGet, "/api/v1/items/item-r", "", kidCookie, "")
	if rItemRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for R-rated item detail, got %d", rItemRec.Code)
	}
	// Similar items for G movie must not include R movie.
	simRec := doReq(h, http.MethodGet, "/api/v1/items/item-g/similar", "", kidCookie, "")
	if simRec.Code != http.StatusOK {
		t.Fatalf("similar status=%d", simRec.Code)
	}
	if strings.Contains(simRec.Body.String(), "item-r") {
		t.Fatalf("similar items leaked R-rated item: %s", simRec.Body.String())
	}

	// Series list & detail: Kids Show allowed, Adult Show hidden/blocked.
	serRec := doReq(h, http.MethodGet, "/api/v1/series", "", kidCookie, "")
	if serRec.Code != http.StatusOK || strings.Contains(serRec.Body.String(), "Adult Show") || !strings.Contains(serRec.Body.String(), "Kids Show") {
		t.Fatalf("unexpected kids series response (%d): %s", serRec.Code, serRec.Body.String())
	}
	maDetailRec := doReq(h, http.MethodGet, "/api/v1/series/detail?library_id=lib-tv&title=Adult+Show", "", kidCookie, "")
	if maDetailRec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for TV-MA series detail under kids profile, got %d", maDetailRec.Code)
	}

	// Collections: R-only hidden, Mixed shows only item-g.
	colsRec := doReq(h, http.MethodGet, "/api/v1/collections", "", kidCookie, "")
	if colsRec.Code != http.StatusOK || strings.Contains(colsRec.Body.String(), rCol.ID) || !strings.Contains(colsRec.Body.String(), mixCol.ID) {
		t.Fatalf("unexpected kids collections response (%d): %s", colsRec.Code, colsRec.Body.String())
	}
	rColDetailRec := doReq(h, http.MethodGet, "/api/v1/collections/"+rCol.ID, "", kidCookie, "")
	if rColDetailRec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for R-only collection detail, got %d", rColDetailRec.Code)
	}

	// Playback negotiation: R-rated movie -> 403, G-rated movie -> 200.
	rPlayRec := doReq(h, http.MethodPost, "/api/v1/items/item-r/playback", `{"containers":["mp4"],"video_codecs":["h264"],"audio_codecs":["aac"]}`, kidCookie, "")
	if rPlayRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for R-rated playback negotiation, got %d body=%s", rPlayRec.Code, rPlayRec.Body.String())
	}
	gPlayRec := doReq(h, http.MethodPost, "/api/v1/items/item-g/playback", `{"containers":["mp4"],"video_codecs":["h264"],"audio_codecs":["aac"]}`, kidCookie, "")
	if gPlayRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for G-rated playback negotiation, got %d body=%s", gPlayRec.Code, gPlayRec.Body.String())
	}

	// 10. Kids profile restrictions: cannot change password, PIN, or TOTP.
	if rec := doReq(h, http.MethodPost, "/api/v1/users/me/password", `{"current_password":"kid-password-123","new_password":"new-password-123"}`, kidCookie, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for kids password change, got %d", rec.Code)
	}
	if rec := doReq(h, http.MethodPut, "/api/v1/users/me/pin", `{"pin":"1234"}`, kidCookie, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for kids PIN change, got %d", rec.Code)
	}
	if rec := doReq(h, http.MethodPost, "/api/v1/users/me/totp/setup", "", kidCookie, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for kids TOTP setup, got %d", rec.Code)
	}

	// 11. Cannot switch to hidden profile -> 403.
	hidSwitchRec := doReq(h, http.MethodPost, "/api/v1/profiles/switch", `{"profile_id":"`+hiddenUser.ID+`"}`, kidCookie, "")
	if hidSwitchRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 switching to hidden profile, got %d", hidSwitchRec.Code)
	}

	// 12. Switch to PIN-protected Parent profile without PIN -> 401 + X-Lune-PIN-Required: true.
	noPinRec := doReq(h, http.MethodPost, "/api/v1/profiles/switch", `{"profile_id":"`+setupResp.User.ID+`"}`, kidCookie, "")
	if noPinRec.Code != http.StatusUnauthorized || noPinRec.Header().Get("X-Lune-PIN-Required") != "true" {
		t.Fatalf("expected 401 + X-Lune-PIN-Required=true, got %d header=%q", noPinRec.Code, noPinRec.Header().Get("X-Lune-PIN-Required"))
	}

	// 13. Wrong PIN repeated attempts trigger AuthRateLimiter -> 429 with Retry-After.
	gotRateLimited := false
	for i := 0; i < 8; i++ {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/profiles/switch", bytes.NewBufferString(`{"profile_id":"`+setupResp.User.ID+`","pin":"0000"}`))
		req.Header.Set("Content-Type", "application/json")
		req.RemoteAddr = "198.51.100.10:12345"
		req.AddCookie(kidCookie)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code == http.StatusTooManyRequests {
			if rec.Header().Get("Retry-After") == "" {
				t.Fatalf("expected Retry-After header on 429")
			}
			gotRateLimited = true
			break
		}
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("attempt %d: expected 401 or 429, got %d", i, rec.Code)
		}
	}
	if !gotRateLimited {
		t.Fatalf("expected rate limiting after repeated wrong PIN attempts")
	}

	// 14. App client switch with correct PIN (using a separate IP/user or fresh limiter) issues access + refresh tokens.
	// Use a fresh auth service/handler to test app token switch & PIN clear without waiting out the 30s lockout.
	authSvc2 := auth.NewService(db, nil)
	h2 := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeLocal, DataDir: dataDir},
		Store:     db,
		Auth:      authSvc2,
		Library:   libSvc,
		Stream:    streamSvc,
		StartedAt: time.Now(),
	})
	appSwitchRec := doReq(h2, http.MethodPost, "/api/v1/profiles/switch", `{"profile_id":"`+setupResp.User.ID+`","pin":"4829","client_kind":"app","client_name":"Apple TV"}`, kidCookie, "")
	if appSwitchRec.Code != http.StatusOK {
		t.Fatalf("app switch with valid PIN status=%d body=%s", appSwitchRec.Code, appSwitchRec.Body.String())
	}
	var appAuth struct {
		User         UserDTO `json:"user"`
		AccessToken  string  `json:"access_token"`
		RefreshToken string  `json:"refresh_token"`
	}
	_ = json.Unmarshal(appSwitchRec.Body.Bytes(), &appAuth)
	if appAuth.User.ID != setupResp.User.ID || appAuth.AccessToken == "" || appAuth.RefreshToken == "" {
		t.Fatalf("expected app tokens for parent profile, got %+v", appAuth)
	}

	// 15. Verify current_pin mismatch is rejected, then clear PIN with valid current_pin.
	wrongCurPinRec := doReq(h2, http.MethodPut, "/api/v1/users/me/pin", `{"pin":"","current_pin":"9999"}`, nil, appAuth.AccessToken)
	if wrongCurPinRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for wrong current_pin, got %d", wrongCurPinRec.Code)
	}
	clearPinRec := doReq(h2, http.MethodPut, "/api/v1/users/me/pin", `{"pin":"","current_pin":"4829"}`, nil, appAuth.AccessToken)
	if clearPinRec.Code != http.StatusOK {
		t.Fatalf("clear PIN status=%d body=%s", clearPinRec.Code, clearPinRec.Body.String())
	}
	_ = json.Unmarshal(clearPinRec.Body.Bytes(), &pinResp)
	if pinResp.HasPIN {
		t.Fatalf("expected has_pin=false after clearing PIN")
	}

	// 16. Audit events should include auth.profile_switched, auth.pin_set, auth.pin_failed, auth.pin_cleared.
	events, err := db.ListAuditEvents(ctx, 50)
	if err != nil {
		t.Fatalf("ListAuditEvents: %v", err)
	}
	seen := map[string]bool{}
	for _, ev := range events {
		seen[ev.EventType] = true
	}
	for _, want := range []string{"auth.pin_set", "auth.pin_failed", "auth.profile_switched", "auth.pin_cleared"} {
		if !seen[want] {
			t.Errorf("expected audit event %q, got %v", want, seen)
		}
	}
}

func TestHouseholdScopedManagedProfiles(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	authSvc := auth.NewService(db, nil)
	libSvc := library.NewService(db, nil, nil)
	streamSvc, err := stream.NewService(ctx, db, dataDir, nil)
	if err != nil {
		t.Fatalf("stream.NewService: %v", err)
	}
	defer streamSvc.Shutdown()

	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeLocal, DataDir: dataDir},
		Store:     db,
		Auth:      authSvc,
		Library:   libSvc,
		Stream:    streamSvc,
		StartedAt: time.Now(),
	})

	// Seed two libraries: lib-a and lib-b.
	libADir := t.TempDir()
	libBDir := t.TempDir()
	if err := db.CreateLibrary(ctx, store.Library{ID: "lib-a", Name: "Family Movies", Kind: "movies", RootPath: libADir}); err != nil {
		t.Fatalf("CreateLibrary lib-a: %v", err)
	}
	if err := db.CreateLibrary(ctx, store.Library{ID: "lib-b", Name: "Admin Vault", Kind: "movies", RootPath: libBDir}); err != nil {
		t.Fatalf("CreateLibrary lib-b: %v", err)
	}

	// 1. Setup admin.
	setupRec := doReq(h, http.MethodPost, "/api/v1/setup", `{"username":"admin","display_name":"Admin","password":"admin-password-123"}`, nil, "")
	if setupRec.Code != http.StatusCreated {
		t.Fatalf("setup status=%d body=%s", setupRec.Code, setupRec.Body.String())
	}
	var adminAuth struct {
		User UserDTO `json:"user"`
	}
	_ = json.Unmarshal(setupRec.Body.Bytes(), &adminAuth)
	adminCookie := findCookie(setupRec, sessionCookieName)

	// 2. Invite User A restricted to lib-a only, and create User B as another household.
	invRec := doReq(h, http.MethodPost, "/api/v1/admin/invites", `{"label":"Alice Household","role":"member","all_libraries":false,"library_ids":["lib-a"]}`, adminCookie, "")
	if invRec.Code != http.StatusCreated {
		t.Fatalf("create invite status=%d body=%s", invRec.Code, invRec.Body.String())
	}
	var invResp struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(invRec.Body.Bytes(), &invResp)

	acceptRec := doReq(h, http.MethodPost, "/api/v1/invites/"+invResp.Token+"/accept", `{"username":"alice","display_name":"Alice","password":"alice-password-123"}`, nil, "")
	if acceptRec.Code != http.StatusCreated {
		t.Fatalf("accept invite status=%d body=%s", acceptRec.Code, acceptRec.Body.String())
	}
	var aliceAuth struct {
		User UserDTO `json:"user"`
	}
	_ = json.Unmarshal(acceptRec.Body.Bytes(), &aliceAuth)
	aliceCookie := findCookie(acceptRec, sessionCookieName)

	// Admin sets a PG-13 rating cap on Alice so we can verify managed profiles cannot exceed it.
	capRec := doReq(h, http.MethodPatch, "/api/v1/admin/users/"+aliceAuth.User.ID, `{"max_content_rating":"PG-13"}`, adminCookie, "")
	if capRec.Code != http.StatusOK {
		t.Fatalf("set alice cap status=%d body=%s", capRec.Code, capRec.Body.String())
	}

	// Create User B.
	bobRec := doReq(h, http.MethodPost, "/api/v1/admin/users", `{"username":"bob","display_name":"Bob","password":"bob-password-123","role":"member"}`, adminCookie, "")
	if bobRec.Code != http.StatusCreated {
		t.Fatalf("create bob status=%d body=%s", bobRec.Code, bobRec.Body.String())
	}
	var bobUser AdminUserDTO
	_ = json.Unmarshal(bobRec.Body.Bytes(), &bobUser)
	bobLoginRec := doReq(h, http.MethodPost, "/api/v1/auth/login", `{"username":"bob","password":"bob-password-123"}`, nil, "")
	if bobLoginRec.Code != http.StatusOK {
		t.Fatalf("bob login status=%d", bobLoginRec.Code)
	}
	bobCookie := findCookie(bobLoginRec, sessionCookieName)

	// 3. Household isolation on GET /api/v1/profiles and POST /api/v1/profiles/switch.
	for _, tc := range []struct {
		name   string
		cookie *http.Cookie
		wantID string
	}{
		{"admin", adminCookie, adminAuth.User.ID},
		{"alice", aliceCookie, aliceAuth.User.ID},
		{"bob", bobCookie, bobUser.ID},
	} {
		rec := doReq(h, http.MethodGet, "/api/v1/profiles", "", tc.cookie, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("%s list profiles status=%d", tc.name, rec.Code)
		}
		var resp struct {
			Profiles []ProfileSummaryDTO `json:"profiles"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &resp)
		if len(resp.Profiles) != 1 || resp.Profiles[0].ID != tc.wantID || resp.Profiles[0].IsManaged {
			t.Fatalf("%s expected only own profile %s, got %+v", tc.name, tc.wantID, resp.Profiles)
		}
	}

	// Cross-household switch attempts must return 403.
	if rec := doReq(h, http.MethodPost, "/api/v1/profiles/switch", `{"profile_id":"`+adminAuth.User.ID+`"}`, aliceCookie, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("alice switching to admin: expected 403, got %d body=%s", rec.Code, rec.Body.String())
	}
	if rec := doReq(h, http.MethodPost, "/api/v1/profiles/switch", `{"profile_id":"`+bobUser.ID+`"}`, aliceCookie, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("alice switching to bob: expected 403, got %d body=%s", rec.Code, rec.Body.String())
	}
	if rec := doReq(h, http.MethodPost, "/api/v1/profiles/switch", `{"profile_id":"`+aliceAuth.User.ID+`"}`, adminCookie, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("admin switching to alice: expected 403, got %d body=%s", rec.Code, rec.Body.String())
	}

	// 4. Alice cannot create a managed profile that exceeds her rating cap (R > PG-13) or library ACL (lib-b or all_libraries=true).
	if rec := doReq(h, http.MethodPost, "/api/v1/profiles", `{"display_name":"TooMature","max_content_rating":"R"}`, aliceCookie, ""); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 exceeding owner rating cap, got %d body=%s", rec.Code, rec.Body.String())
	}
	if rec := doReq(h, http.MethodPost, "/api/v1/profiles", `{"display_name":"BadLib","library_ids":["lib-b"]}`, aliceCookie, ""); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 exceeding owner library ACL, got %d body=%s", rec.Code, rec.Body.String())
	}
	if rec := doReq(h, http.MethodPost, "/api/v1/profiles", `{"display_name":"AllLibs","all_libraries":true}`, aliceCookie, ""); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for all_libraries=true under restricted owner, got %d body=%s", rec.Code, rec.Body.String())
	}

	// 5. Alice creates a regular managed profile ("Zara", inherits PG-13 and lib-a) and a Kids profile ("Leo", defaults to PG).
	zaraRec := doReq(h, http.MethodPost, "/api/v1/profiles", `{"display_name":"Zara"}`, aliceCookie, "")
	if zaraRec.Code != http.StatusCreated {
		t.Fatalf("create Zara status=%d body=%s", zaraRec.Code, zaraRec.Body.String())
	}
	var zara ProfileSummaryDTO
	_ = json.Unmarshal(zaraRec.Body.Bytes(), &zara)
	if !zara.IsManaged || zara.IsKids || zara.MaxContentRating != "PG-13" {
		t.Fatalf("unexpected Zara DTO: %+v", zara)
	}

	leoRec := doReq(h, http.MethodPost, "/api/v1/profiles", `{"display_name":"Leo","is_kids":true}`, aliceCookie, "")
	if leoRec.Code != http.StatusCreated {
		t.Fatalf("create Leo status=%d body=%s", leoRec.Code, leoRec.Body.String())
	}
	var leo ProfileSummaryDTO
	_ = json.Unmarshal(leoRec.Body.Bytes(), &leo)
	if !leo.IsManaged || !leo.IsKids || leo.MaxContentRating != "PG" {
		t.Fatalf("unexpected Leo DTO: %+v", leo)
	}

	// Alice sees [Alice (owner first), Leo, Zara] (display_name COLLATE NOCASE).
	listRec := doReq(h, http.MethodGet, "/api/v1/profiles", "", aliceCookie, "")
	var aliceProfiles struct {
		Profiles []ProfileSummaryDTO `json:"profiles"`
	}
	_ = json.Unmarshal(listRec.Body.Bytes(), &aliceProfiles)
	if len(aliceProfiles.Profiles) != 3 ||
		aliceProfiles.Profiles[0].ID != aliceAuth.User.ID ||
		aliceProfiles.Profiles[1].ID != leo.ID ||
		aliceProfiles.Profiles[2].ID != zara.ID {
		t.Fatalf("unexpected profile order/list for Alice: %+v", aliceProfiles.Profiles)
	}

	// Bob still cannot see Alice's managed profiles or edit/delete them.
	bobListRec := doReq(h, http.MethodGet, "/api/v1/profiles", "", bobCookie, "")
	if strings.Contains(bobListRec.Body.String(), zara.ID) || strings.Contains(bobListRec.Body.String(), leo.ID) {
		t.Fatalf("bob saw alice's managed profiles: %s", bobListRec.Body.String())
	}
	if rec := doReq(h, http.MethodPatch, "/api/v1/profiles/"+zara.ID, `{"display_name":"Hacked"}`, bobCookie, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("bob editing alice's profile: expected 403, got %d", rec.Code)
	}
	if rec := doReq(h, http.MethodDelete, "/api/v1/profiles/"+zara.ID, "", bobCookie, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("bob deleting alice's profile: expected 403, got %d", rec.Code)
	}

	// 6. Managed profile cannot log in via /api/v1/auth/login.
	zaraStored, err := db.GetUserByID(ctx, zara.ID)
	if err != nil {
		t.Fatalf("GetUserByID zara: %v", err)
	}
	if rec := doReq(h, http.MethodPost, "/api/v1/auth/login", `{"username":"`+zaraStored.Username+`","password":"any-password"}`, nil, ""); rec.Code != http.StatusUnauthorized {
		t.Fatalf("managed profile password login: expected 401, got %d", rec.Code)
	}

	// 7. Alice sets a PIN, switches into Zara, verifies Zara's restrictions, then switches back to Alice with PIN.
	if rec := doReq(h, http.MethodPut, "/api/v1/users/me/pin", `{"pin":"7391"}`, aliceCookie, ""); rec.Code != http.StatusOK {
		t.Fatalf("alice set PIN status=%d body=%s", rec.Code, rec.Body.String())
	}
	switchZaraRec := doReq(h, http.MethodPost, "/api/v1/profiles/switch", `{"profile_id":"`+zara.ID+`"}`, aliceCookie, "")
	if switchZaraRec.Code != http.StatusOK {
		t.Fatalf("switch to Zara status=%d body=%s", switchZaraRec.Code, switchZaraRec.Body.String())
	}
	zaraCookie := findCookie(switchZaraRec, sessionCookieName)

	// Zara's /api/v1/users/me reports is_managed=true and only lib-a.
	zaraMeRec := doReq(h, http.MethodGet, "/api/v1/users/me", "", zaraCookie, "")
	if zaraMeRec.Code != http.StatusOK {
		t.Fatalf("zara /users/me status=%d", zaraMeRec.Code)
	}
	var zaraMe UserProfileDTO
	_ = json.Unmarshal(zaraMeRec.Body.Bytes(), &zaraMe)
	if !zaraMe.IsManaged || zaraMe.AllLibraries || len(zaraMe.LibraryIDs) != 1 || zaraMe.LibraryIDs[0] != "lib-a" {
		t.Fatalf("unexpected zara /users/me: %+v", zaraMe)
	}

	// Managed profile cannot create, edit, or delete profiles (403).
	if rec := doReq(h, http.MethodPost, "/api/v1/profiles", `{"display_name":"SubProfile"}`, zaraCookie, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("managed profile creating profile: expected 403, got %d", rec.Code)
	}
	if rec := doReq(h, http.MethodPatch, "/api/v1/profiles/"+leo.ID, `{"display_name":"Nope"}`, zaraCookie, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("managed profile editing profile: expected 403, got %d", rec.Code)
	}
	if rec := doReq(h, http.MethodDelete, "/api/v1/profiles/"+leo.ID, "", zaraCookie, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("managed profile deleting profile: expected 403, got %d", rec.Code)
	}

	// Switch back to Alice requires PIN, succeeds with 7391.
	if rec := doReq(h, http.MethodPost, "/api/v1/profiles/switch", `{"profile_id":"`+aliceAuth.User.ID+`"}`, zaraCookie, ""); rec.Code != http.StatusUnauthorized {
		t.Fatalf("switch back to Alice without PIN: expected 401, got %d", rec.Code)
	}
	switchAliceRec := doReq(h, http.MethodPost, "/api/v1/profiles/switch", `{"profile_id":"`+aliceAuth.User.ID+`","pin":"7391"}`, zaraCookie, "")
	if switchAliceRec.Code != http.StatusOK {
		t.Fatalf("switch back to Alice with PIN status=%d body=%s", switchAliceRec.Code, switchAliceRec.Body.String())
	}
	aliceCookie = findCookie(switchAliceRec, sessionCookieName)

	// 8. Alice edits Zara (display_name, PIN, max_content_rating within cap) and deletes Leo.
	if rec := doReq(h, http.MethodPatch, "/api/v1/profiles/"+zara.ID, `{"max_content_rating":"R"}`, aliceCookie, ""); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("edit Zara exceeding owner cap: expected 422, got %d", rec.Code)
	}
	editZaraRec := doReq(h, http.MethodPatch, "/api/v1/profiles/"+zara.ID, `{"display_name":"Zara M","max_content_rating":"PG","pin":"1234"}`, aliceCookie, "")
	if editZaraRec.Code != http.StatusOK {
		t.Fatalf("edit Zara status=%d body=%s", editZaraRec.Code, editZaraRec.Body.String())
	}
	var editedZara ProfileSummaryDTO
	_ = json.Unmarshal(editZaraRec.Body.Bytes(), &editedZara)
	if editedZara.DisplayName != "Zara M" || editedZara.MaxContentRating != "PG" || !editedZara.HasPIN {
		t.Fatalf("unexpected edited Zara: %+v", editedZara)
	}

	delLeoRec := doReq(h, http.MethodDelete, "/api/v1/profiles/"+leo.ID, "", aliceCookie, "")
	if delLeoRec.Code != http.StatusNoContent {
		t.Fatalf("delete Leo status=%d body=%s", delLeoRec.Code, delLeoRec.Body.String())
	}

	// 9. Disabling owner Alice blocks Zara's active session.
	switchZara2Rec := doReq(h, http.MethodPost, "/api/v1/profiles/switch", `{"profile_id":"`+zara.ID+`","pin":"1234"}`, aliceCookie, "")
	if switchZara2Rec.Code != http.StatusOK {
		t.Fatalf("switch to Zara with PIN status=%d body=%s", switchZara2Rec.Code, switchZara2Rec.Body.String())
	}
	zaraCookie2 := findCookie(switchZara2Rec, sessionCookieName)

	if rec := doReq(h, http.MethodPatch, "/api/v1/admin/users/"+aliceAuth.User.ID, `{"disabled":true}`, adminCookie, ""); rec.Code != http.StatusOK {
		t.Fatalf("disable Alice status=%d body=%s", rec.Code, rec.Body.String())
	}
	if rec := doReq(h, http.MethodGet, "/api/v1/auth/me", "", zaraCookie2, ""); rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for managed profile when owner is disabled, got %d", rec.Code)
	}

	// 10. Deleting owner Alice cascades and deletes Zara.
	if rec := doReq(h, http.MethodDelete, "/api/v1/admin/users/"+aliceAuth.User.ID, "", adminCookie, ""); rec.Code != http.StatusNoContent {
		t.Fatalf("delete Alice status=%d body=%s", rec.Code, rec.Body.String())
	}
	if _, err := db.GetUserByID(ctx, zara.ID); err != store.ErrNotFound {
		t.Fatalf("expected Zara to be cascade-deleted with Alice, got err=%v", err)
	}
}

func TestProfileIconsAndManagedProfileAvatars(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	authSvc := auth.NewService(db, nil)
	libSvc := library.NewService(db, nil, nil)
	streamSvc, err := stream.NewService(ctx, db, dataDir, nil)
	if err != nil {
		t.Fatalf("stream.NewService: %v", err)
	}
	defer streamSvc.Shutdown()

	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeLocal, DataDir: dataDir},
		Store:     db,
		Auth:      authSvc,
		Library:   libSvc,
		Stream:    streamSvc,
		StartedAt: time.Now(),
	})

	// 1. Setup admin (Household A) and create Bob (Household B).
	setupRec := doReq(h, http.MethodPost, "/api/v1/setup", `{"username":"alice","display_name":"Alice","password":"alice-password-123"}`, nil, "")
	if setupRec.Code != http.StatusCreated {
		t.Fatalf("setup status=%d body=%s", setupRec.Code, setupRec.Body.String())
	}
	var aliceAuth struct {
		User UserDTO `json:"user"`
	}
	_ = json.Unmarshal(setupRec.Body.Bytes(), &aliceAuth)
	aliceCookie := findCookie(setupRec, sessionCookieName)
	if aliceAuth.User.AvatarIcon != store.DefaultAvatarIcon {
		t.Fatalf("expected default avatar_icon=%q on new setup user, got %q", store.DefaultAvatarIcon, aliceAuth.User.AvatarIcon)
	}

	bobRec := doReq(h, http.MethodPost, "/api/v1/admin/users", `{"username":"bob","display_name":"Bob","password":"bob-password-123","role":"member"}`, aliceCookie, "")
	if bobRec.Code != http.StatusCreated {
		t.Fatalf("create bob status=%d body=%s", bobRec.Code, bobRec.Body.String())
	}
	var bobUser AdminUserDTO
	_ = json.Unmarshal(bobRec.Body.Bytes(), &bobUser)
	if bobUser.AvatarIcon != store.DefaultAvatarIcon {
		t.Fatalf("expected default avatar_icon=%q on new admin-created user, got %q", store.DefaultAvatarIcon, bobUser.AvatarIcon)
	}
	bobLoginRec := doReq(h, http.MethodPost, "/api/v1/auth/login", `{"username":"bob","password":"bob-password-123"}`, nil, "")
	if bobLoginRec.Code != http.StatusOK {
		t.Fatalf("bob login status=%d", bobLoginRec.Code)
	}
	bobCookie := findCookie(bobLoginRec, sessionCookieName)

	// Verify existing accounts without an explicit icon (or legacy icon) return "lunar_horizon" across DTOs.
	profListRec := doReq(h, http.MethodGet, "/api/v1/profiles", "", aliceCookie, "")
	if profListRec.Code != http.StatusOK {
		t.Fatalf("list profiles status=%d body=%s", profListRec.Code, profListRec.Body.String())
	}
	var profListResp struct {
		Profiles []ProfileSummaryDTO `json:"profiles"`
	}
	_ = json.Unmarshal(profListRec.Body.Bytes(), &profListResp)
	if len(profListResp.Profiles) != 1 || profListResp.Profiles[0].AvatarIcon != store.DefaultAvatarIcon {
		t.Fatalf("expected default avatar_icon=%q on ProfileSummaryDTO, got %+v", store.DefaultAvatarIcon, profListResp.Profiles)
	}

	// 2. Preset avatar_icon set/reset on self (PATCH /api/v1/users/me) + invalid icon 422.
	if rec := doReq(h, http.MethodPatch, "/api/v1/users/me", `{"avatar_icon":"rocket"}`, aliceCookie, ""); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for invalid avatar_icon on self, got %d body=%s", rec.Code, rec.Body.String())
	}
	setSelfIconRec := doReq(h, http.MethodPatch, "/api/v1/users/me", `{"avatar_icon":"eclipse"}`, aliceCookie, "")
	if setSelfIconRec.Code != http.StatusOK {
		t.Fatalf("set self avatar_icon status=%d body=%s", setSelfIconRec.Code, setSelfIconRec.Body.String())
	}
	var aliceProf UserProfileDTO
	_ = json.Unmarshal(setSelfIconRec.Body.Bytes(), &aliceProf)
	if aliceProf.AvatarIcon != "eclipse" {
		t.Fatalf("expected avatar_icon=eclipse on UserProfileDTO, got %q", aliceProf.AvatarIcon)
	}
	// Verify UserDTO (/api/v1/auth/me) and AdminUserDTO (/api/v1/admin/users/{id}) expose avatar_icon.
	meRec := doReq(h, http.MethodGet, "/api/v1/auth/me", "", aliceCookie, "")
	var meResp struct {
		User UserDTO `json:"user"`
	}
	_ = json.Unmarshal(meRec.Body.Bytes(), &meResp)
	if meResp.User.AvatarIcon != "eclipse" {
		t.Fatalf("expected avatar_icon=eclipse on UserDTO, got %q", meResp.User.AvatarIcon)
	}
	adminGetRec := doReq(h, http.MethodGet, "/api/v1/admin/users/"+aliceAuth.User.ID, "", aliceCookie, "")
	var aliceAdmin AdminUserDTO
	_ = json.Unmarshal(adminGetRec.Body.Bytes(), &aliceAdmin)
	if aliceAdmin.AvatarIcon != "eclipse" {
		t.Fatalf("expected avatar_icon=eclipse on AdminUserDTO, got %q", aliceAdmin.AvatarIcon)
	}

	// Clearing self avatar_icon with "" normalizes back to default "lunar_horizon".
	clearSelfIconRec := doReq(h, http.MethodPatch, "/api/v1/users/me", `{"avatar_icon":""}`, aliceCookie, "")
	if clearSelfIconRec.Code != http.StatusOK {
		t.Fatalf("clear self avatar_icon status=%d body=%s", clearSelfIconRec.Code, clearSelfIconRec.Body.String())
	}
	var clearedAliceProf UserProfileDTO
	_ = json.Unmarshal(clearSelfIconRec.Body.Bytes(), &clearedAliceProf)
	if clearedAliceProf.AvatarIcon != store.DefaultAvatarIcon {
		t.Fatalf("expected default avatar_icon=%q after clear, got %q", store.DefaultAvatarIcon, clearedAliceProf.AvatarIcon)
	}

	// 3. Create managed profile with default and explicit preset avatar_icon + reject invalid icon (422).
	if rec := doReq(h, http.MethodPost, "/api/v1/profiles", `{"display_name":"BadIcon","avatar_icon":"dragon"}`, aliceCookie, ""); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for invalid avatar_icon on create profile, got %d body=%s", rec.Code, rec.Body.String())
	}
	defaultManagedRec := doReq(h, http.MethodPost, "/api/v1/profiles", `{"display_name":"DefaultKid","is_kids":true}`, aliceCookie, "")
	if defaultManagedRec.Code != http.StatusCreated {
		t.Fatalf("create default kids profile status=%d body=%s", defaultManagedRec.Code, defaultManagedRec.Body.String())
	}
	var defaultManagedProf ProfileSummaryDTO
	_ = json.Unmarshal(defaultManagedRec.Body.Bytes(), &defaultManagedProf)
	if defaultManagedProf.AvatarIcon != store.DefaultAvatarIcon {
		t.Fatalf("expected default avatar_icon=%q on managed profile without explicit icon, got %q", store.DefaultAvatarIcon, defaultManagedProf.AvatarIcon)
	}
	kidRec := doReq(h, http.MethodPost, "/api/v1/profiles", `{"display_name":"Kiddo","is_kids":true,"avatar_icon":"cosmic_cat"}`, aliceCookie, "")
	if kidRec.Code != http.StatusCreated {
		t.Fatalf("create kids profile with icon status=%d body=%s", kidRec.Code, kidRec.Body.String())
	}
	var kidProf ProfileSummaryDTO
	_ = json.Unmarshal(kidRec.Body.Bytes(), &kidProf)
	if kidProf.AvatarIcon != "cosmic_cat" {
		t.Fatalf("expected avatar_icon=cosmic_cat on created ProfileSummaryDTO, got %q", kidProf.AvatarIcon)
	}

	// Update managed profile icon via PATCH /api/v1/profiles/{id}, reject invalid (422).
	if rec := doReq(h, http.MethodPatch, "/api/v1/profiles/"+kidProf.ID, `{"avatar_icon":"invalid"}`, aliceCookie, ""); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for invalid avatar_icon on update profile, got %d body=%s", rec.Code, rec.Body.String())
	}
	updKidRec := doReq(h, http.MethodPatch, "/api/v1/profiles/"+kidProf.ID, `{"avatar_icon":"astronaut"}`, aliceCookie, "")
	if updKidRec.Code != http.StatusOK {
		t.Fatalf("update kids profile icon status=%d body=%s", updKidRec.Code, updKidRec.Body.String())
	}
	_ = json.Unmarshal(updKidRec.Body.Bytes(), &kidProf)
	if kidProf.AvatarIcon != "astronaut" {
		t.Fatalf("expected avatar_icon=astronaut, got %q", kidProf.AvatarIcon)
	}

	// Admin PATCH /api/v1/admin/users/{id} can also set/validate avatar_icon.
	if rec := doReq(h, http.MethodPatch, "/api/v1/admin/users/"+bobUser.ID, `{"avatar_icon":"nope"}`, aliceCookie, ""); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for invalid avatar_icon on admin update, got %d body=%s", rec.Code, rec.Body.String())
	}
	adminUpdBobRec := doReq(h, http.MethodPatch, "/api/v1/admin/users/"+bobUser.ID, `{"avatar_icon":"starlight_fox"}`, aliceCookie, "")
	if adminUpdBobRec.Code != http.StatusOK {
		t.Fatalf("admin update bob avatar_icon status=%d body=%s", adminUpdBobRec.Code, adminUpdBobRec.Body.String())
	}
	_ = json.Unmarshal(adminUpdBobRec.Body.Bytes(), &bobUser)
	if bobUser.AvatarIcon != "starlight_fox" {
		t.Fatalf("expected bob avatar_icon=starlight_fox, got %q", bobUser.AvatarIcon)
	}

	// 4. Managed profile custom avatar upload/fetch/delete by household owner + cross-household 403.
	pngBytes := makeTestPNG(t)

	// Upload Alice's own avatar so we can verify a managed profile can fetch the owner's avatar too.
	ownerUpReq := httptest.NewRequest(http.MethodPut, "/api/v1/users/me/avatar", bytes.NewReader(pngBytes))
	ownerUpReq.Header.Set("Content-Type", "image/png")
	ownerUpReq.AddCookie(aliceCookie)
	ownerUpRec := httptest.NewRecorder()
	h.ServeHTTP(ownerUpRec, ownerUpReq)
	if ownerUpRec.Code != http.StatusOK {
		t.Fatalf("owner avatar upload status=%d body=%s", ownerUpRec.Code, ownerUpRec.Body.String())
	}

	// Cross-household upload by Bob -> 403.
	crossUpReq := httptest.NewRequest(http.MethodPut, "/api/v1/profiles/"+kidProf.ID+"/avatar", bytes.NewReader(pngBytes))
	crossUpReq.Header.Set("Content-Type", "image/png")
	crossUpReq.AddCookie(bobCookie)
	crossUpRec := httptest.NewRecorder()
	h.ServeHTTP(crossUpRec, crossUpReq)
	if crossUpRec.Code != http.StatusForbidden {
		t.Fatalf("cross-household profile avatar upload: expected 403, got %d body=%s", crossUpRec.Code, crossUpRec.Body.String())
	}

	// Owner uploads avatar for managed profile Kiddo -> 200 with avatar_url populated.
	kidUpReq := httptest.NewRequest(http.MethodPut, "/api/v1/profiles/"+kidProf.ID+"/avatar", bytes.NewReader(pngBytes))
	kidUpReq.Header.Set("Content-Type", "image/png")
	kidUpReq.AddCookie(aliceCookie)
	kidUpRec := httptest.NewRecorder()
	h.ServeHTTP(kidUpRec, kidUpReq)
	if kidUpRec.Code != http.StatusOK {
		t.Fatalf("managed profile avatar upload status=%d body=%s", kidUpRec.Code, kidUpRec.Body.String())
	}
	_ = json.Unmarshal(kidUpRec.Body.Bytes(), &kidProf)
	if kidProf.AvatarURL != "/api/v1/users/"+kidProf.ID+"/avatar" {
		t.Fatalf("unexpected managed profile avatar_url: %q", kidProf.AvatarURL)
	}

	// Owner fetches Kiddo's avatar -> 200.
	ownerGetKidAv := doReq(h, http.MethodGet, kidProf.AvatarURL, "", aliceCookie, "")
	if ownerGetKidAv.Code != http.StatusOK || !bytes.Equal(ownerGetKidAv.Body.Bytes(), pngBytes) {
		t.Fatalf("owner fetch managed avatar status=%d len=%d", ownerGetKidAv.Code, ownerGetKidAv.Body.Len())
	}

	// Cross-household fetch by Bob -> 403.
	bobGetKidAv := doReq(h, http.MethodGet, kidProf.AvatarURL, "", bobCookie, "")
	if bobGetKidAv.Code != http.StatusForbidden {
		t.Fatalf("cross-household avatar fetch: expected 403, got %d", bobGetKidAv.Code)
	}

	// Cross-household delete by Bob -> 403.
	if rec := doReq(h, http.MethodDelete, "/api/v1/profiles/"+kidProf.ID+"/avatar", "", bobCookie, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("cross-household profile avatar delete: expected 403, got %d body=%s", rec.Code, rec.Body.String())
	}

	// 5. Switch into managed/Kids profile Kiddo:
	//    - Kiddo can pick/clear their own avatar_icon via PATCH /api/v1/users/me.
	//    - Kiddo can fetch owner Alice's avatar (same household) -> 200.
	//    - Kiddo cannot fetch Bob's avatar (different household) -> 403.
	switchKidRec := doReq(h, http.MethodPost, "/api/v1/profiles/switch", `{"profile_id":"`+kidProf.ID+`"}`, aliceCookie, "")
	if switchKidRec.Code != http.StatusOK {
		t.Fatalf("switch to Kiddo status=%d body=%s", switchKidRec.Code, switchKidRec.Body.String())
	}
	kidCookie := findCookie(switchKidRec, sessionCookieName)

	kidSelfIconRec := doReq(h, http.MethodPatch, "/api/v1/users/me", `{"avatar_icon":"aurora"}`, kidCookie, "")
	if kidSelfIconRec.Code != http.StatusOK {
		t.Fatalf("kids self avatar_icon update status=%d body=%s", kidSelfIconRec.Code, kidSelfIconRec.Body.String())
	}
	var kidSelfProf UserProfileDTO
	_ = json.Unmarshal(kidSelfIconRec.Body.Bytes(), &kidSelfProf)
	if kidSelfProf.AvatarIcon != "aurora" {
		t.Fatalf("expected kids self avatar_icon=aurora, got %q", kidSelfProf.AvatarIcon)
	}

	kidGetOwnerAv := doReq(h, http.MethodGet, "/api/v1/users/"+aliceAuth.User.ID+"/avatar", "", kidCookie, "")
	if kidGetOwnerAv.Code != http.StatusOK || !bytes.Equal(kidGetOwnerAv.Body.Bytes(), pngBytes) {
		t.Fatalf("household member fetch owner avatar status=%d len=%d", kidGetOwnerAv.Code, kidGetOwnerAv.Body.Len())
	}

	kidGetBobAv := doReq(h, http.MethodGet, "/api/v1/users/"+bobUser.ID+"/avatar", "", kidCookie, "")
	if kidGetBobAv.Code != http.StatusForbidden {
		t.Fatalf("household member fetch cross-household avatar: expected 403, got %d", kidGetBobAv.Code)
	}

	// 6. Switch back to owner Alice and delete Kiddo's custom avatar -> avatar_url cleared, GET returns 404.
	// Leaving a managed Kids profile for the owner needs the owner's approval (no PIN set -> password).
	if rec := doReq(h, http.MethodPost, "/api/v1/profiles/switch", `{"profile_id":"`+aliceAuth.User.ID+`"}`, kidCookie, ""); rec.Code != http.StatusUnauthorized || rec.Header().Get("X-Lune-Owner-Auth-Required") != "password" {
		t.Fatalf("switch back to Alice without owner password: expected 401 + owner password header, got %d %v", rec.Code, rec.Header())
	}
	switchAliceRec := doReq(h, http.MethodPost, "/api/v1/profiles/switch", `{"profile_id":"`+aliceAuth.User.ID+`","password":"alice-password-123"}`, kidCookie, "")
	if switchAliceRec.Code != http.StatusOK {
		t.Fatalf("switch back to Alice status=%d body=%s", switchAliceRec.Code, switchAliceRec.Body.String())
	}
	aliceCookie = findCookie(switchAliceRec, sessionCookieName)

	delKidAvRec := doReq(h, http.MethodDelete, "/api/v1/profiles/"+kidProf.ID+"/avatar", "", aliceCookie, "")
	if delKidAvRec.Code != http.StatusOK {
		t.Fatalf("delete managed profile avatar status=%d body=%s", delKidAvRec.Code, delKidAvRec.Body.String())
	}
	var deletedKidProf ProfileSummaryDTO
	_ = json.Unmarshal(delKidAvRec.Body.Bytes(), &deletedKidProf)
	if deletedKidProf.AvatarURL != "" {
		t.Fatalf("expected empty avatar_url after delete, got %q", deletedKidProf.AvatarURL)
	}
	afterDelGet := doReq(h, http.MethodGet, "/api/v1/users/"+kidProf.ID+"/avatar", "", aliceCookie, "")
	if afterDelGet.Code != http.StatusNotFound {
		t.Fatalf("expected 404 after deleting managed profile avatar, got %d", afterDelGet.Code)
	}
}
