package api

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/events"
	"github.com/LuneServer/lune/internal/library"
	"github.com/LuneServer/lune/internal/store"
	"github.com/LuneServer/lune/internal/together"
)

type rawSSEFrame struct {
	Event string
	Data  string
}

func readRawSSE(r *bufio.Scanner, out chan<- rawSSEFrame) {
	defer close(out)
	var name string
	for r.Scan() {
		line := r.Text()
		switch {
		case strings.HasPrefix(line, "event:"):
			name = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
		case strings.HasPrefix(line, "data:"):
			out <- rawSSEFrame{Event: name, Data: strings.TrimSpace(strings.TrimPrefix(line, "data:"))}
			name = ""
		}
	}
}

type togetherTestEnv struct {
	h     http.Handler
	db    *store.Store
	hub   *events.Hub
	mgr   *together.Manager
	alex  *http.Cookie
	libA  store.Library
	libB  store.Library
	login func(username string, libraryIDs []string) *http.Cookie
}

func newTogetherTestEnv(t *testing.T) togetherTestEnv {
	t.Helper()
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	authSvc := auth.NewService(db, nil)
	libSvc := library.NewService(db, stubProber{}, nil)
	hub := events.NewHub(ctx)
	mgr := NewTogetherManager(ctx, db, hub)
	t.Cleanup(mgr.Close)
	h := NewHandler(Dependencies{
		// The people tests make ~40 quick requests from doJSON's single address, more than the
		// edge rate limiter's burst allows, so that address is allowlisted here.
		Config: config.Config{
			EdgeMode:    config.EdgeModeDev,
			IPAllowlist: []netip.Prefix{netip.MustParsePrefix("198.51.100.77/32")},
		},
		Store:     db,
		Auth:      authSvc,
		Library:   libSvc,
		Together:  mgr,
		Events:    hub,
		StartedAt: time.Now(),
	})

	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{"username": "alex", "password": "orbit-secret-99"}, nil, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("setup status = %d", rec.Code)
	}
	alex := rec.Result().Cookies()[0]

	libA, err := libSvc.CreateLibrary(ctx, "Movies", "movies", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	libB, err := libSvc.CreateLibrary(ctx, "Vault", "movies", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, it := range []store.MediaItem{
		{ID: "item-a", LibraryID: libA.ID, Kind: "movie", Title: "Arrival", SortTitle: "Arrival", FilePath: "/media/a.mkv", DurationMS: 600_000},
		{ID: "item-b", LibraryID: libB.ID, Kind: "movie", Title: "Vault", SortTitle: "Vault", FilePath: "/media/b.mkv", DurationMS: 900_000},
	} {
		if err := db.UpsertMediaItem(ctx, it); err != nil {
			t.Fatalf("UpsertMediaItem: %v", err)
		}
	}

	login := func(username string, libraryIDs []string) *http.Cookie {
		t.Helper()
		body := map[string]any{"username": username, "password": username + "-secret-99", "role": "member", "all_libraries": libraryIDs == nil}
		if libraryIDs != nil {
			body["library_ids"] = libraryIDs
		}
		if rec := doJSON(t, h, http.MethodPost, "/api/v1/admin/users", body, alex, ""); rec.Code != http.StatusCreated {
			t.Fatalf("create %s = %d %s", username, rec.Code, rec.Body.String())
		}
		rec := doJSON(t, h, http.MethodPost, "/api/v1/auth/login", map[string]any{"username": username, "password": username + "-secret-99"}, nil, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("login %s = %d", username, rec.Code)
		}
		return rec.Result().Cookies()[0]
	}
	return togetherTestEnv{h: h, db: db, hub: hub, mgr: mgr, alex: alex, libA: libA, libB: libB, login: login}
}

func TestWatchTogetherEndToEnd(t *testing.T) {
	ctx := context.Background()
	env := newTogetherTestEnv(t)
	h, db, alex, libA, login := env.h, env.db, env.alex, env.libA, env.login
	sam := login("sam", nil)
	maya := login("maya", []string{libA.ID})

	decodeRoom := func(rec *httptest.ResponseRecorder) TogetherRoomResponseBody {
		t.Helper()
		var out TogetherRoomResponseBody
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatalf("decode room: %v (%s)", err, rec.Body.String())
		}
		return out
	}

	if rec := doJSON(t, h, http.MethodPost, "/api/v1/together", map[string]any{"item_id": "item-a"}, nil, ""); rec.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous create = %d, want 401", rec.Code)
	}
	if rec := doJSON(t, h, http.MethodPost, "/api/v1/together", map[string]any{"item_id": "item-b"}, maya, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("maya creating a room for a library she can't see = %d, want 403", rec.Code)
	}

	rec := doJSON(t, h, http.MethodPost, "/api/v1/together", map[string]any{"item_id": "item-a", "start_position_ms": 30_000}, alex, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create room = %d %s", rec.Code, rec.Body.String())
	}
	created := decodeRoom(rec)
	roomID := created.Room.ID
	if created.Room.State != together.StateLobby || created.Room.PositionMS != 30_000 || created.MemberID == "" {
		t.Fatalf("unexpected room: %+v", created)
	}

	if rec := doJSON(t, h, http.MethodPost, "/api/v1/together/join", map[string]any{"code": "ZZZZZZ"}, sam, ""); rec.Code != http.StatusNotFound {
		t.Fatalf("bad code = %d, want 404", rec.Code)
	}
	rec = doJSON(t, h, http.MethodPost, "/api/v1/together/join", map[string]any{"code": strings.ToLower(created.Room.Code)}, sam, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("sam join = %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSON(t, h, http.MethodPost, "/api/v1/together/join", map[string]any{"code": created.Room.Code}, maya, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("maya join = %d %s", rec.Code, rec.Body.String())
	}
	mayaMember := decodeRoom(rec).MemberID

	// Alex follows the room over SSE.
	streamCtx, cancelStream := context.WithCancel(ctx)
	defer cancelStream()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/together/"+roomID+"/events", nil).WithContext(streamCtx)
	req.AddCookie(alex)
	req.Header.Set("Accept-Encoding", "gzip")
	pw, pr := newPipeResponseWriter()
	go func() {
		h.ServeHTTP(pw, req)
		_ = pw.pw.Close()
	}()
	select {
	case <-pw.wroteHeader:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for SSE headers")
	}
	if pw.code != http.StatusOK {
		t.Fatalf("SSE status = %d", pw.code)
	}
	if ce := pw.Header().Get("Content-Encoding"); ce != "" {
		t.Fatalf("room SSE must not be compressed, got Content-Encoding=%q", ce)
	}
	frames := make(chan rawSSEFrame, 64)
	go readRawSSE(bufio.NewScanner(pr), frames)
	defer pr.Close()
	waitFor := func(desc string, match func(rawSSEFrame) bool) rawSSEFrame {
		t.Helper()
		deadline := time.After(3 * time.Second)
		for {
			select {
			case f, ok := <-frames:
				if !ok {
					t.Fatalf("stream closed waiting for %s", desc)
				}
				if match(f) {
					return f
				}
			case <-deadline:
				t.Fatalf("timed out waiting for %s", desc)
			}
		}
	}
	stateIs := func(state string) func(rawSSEFrame) bool {
		return func(f rawSSEFrame) bool {
			var s together.RoomState
			return f.Event == "together.state" && json.Unmarshal([]byte(f.Data), &s) == nil && s.State == state
		}
	}
	waitFor("initial lobby state", stateIs(together.StateLobby))

	// Everyone's media is ready; the room starts once everyone has pressed Start.
	for _, c := range []*http.Cookie{alex, sam, maya} {
		rec := doJSON(t, h, http.MethodPost, "/api/v1/together/"+roomID+"/heartbeat", map[string]any{"status": "ready", "position_ms": 30_000, "epoch": 0}, c, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("heartbeat = %d %s", rec.Code, rec.Body.String())
		}
		var hb together.HeartbeatAck
		_ = json.Unmarshal(rec.Body.Bytes(), &hb)
		if hb.ServerTimeMS == 0 {
			t.Fatalf("heartbeat missing server time: %s", rec.Body.String())
		}
	}
	if rec := doJSON(t, h, http.MethodPost, "/api/v1/together/"+roomID+"/control", map[string]any{"action": "start"}, sam, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("sam start = %d, want 403 (host only)", rec.Code)
	}
	for _, vote := range []struct {
		c      *http.Cookie
		action string
	}{{sam, "play"}, {alex, "ready"}, {maya, "ready"}} {
		if rec := doJSON(t, h, http.MethodPost, "/api/v1/together/"+roomID+"/control", map[string]any{"action": vote.action}, vote.c, ""); rec.Code != http.StatusOK {
			t.Fatalf("vote %s = %d %s", vote.action, rec.Code, rec.Body.String())
		}
	}
	waitFor("playing state", stateIs(together.StatePlaying))

	// Everyone can control by default.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/together/"+roomID+"/control", map[string]any{"action": "pause"}, maya, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("maya pause = %d %s", rec.Code, rec.Body.String())
	}
	waitFor("paused by maya", func(f rawSSEFrame) bool {
		var s together.RoomState
		return json.Unmarshal([]byte(f.Data), &s) == nil && s.State == together.StatePaused &&
			s.LastAction != nil && s.LastAction.DisplayName == "maya"
	})

	// Only the host changes settings.
	if rec := doJSON(t, h, http.MethodPatch, "/api/v1/together/"+roomID, map[string]any{"control_mode": "host"}, sam, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("sam settings = %d, want 403", rec.Code)
	}

	// Switching to an item in a library maya can't see: she stays in the room but can't watch,
	// and the room never reveals more than the item ID to her.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/together/"+roomID+"/control", map[string]any{"action": "set_item", "item_id": "item-b"}, alex, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("set_item = %d %s", rec.Code, rec.Body.String())
	}
	var afterSet together.RoomState
	_ = json.Unmarshal(rec.Body.Bytes(), &afterSet)
	for _, mb := range afterSet.Members {
		if mb.CanWatch != (mb.ID != mayaMember) {
			t.Fatalf("member %s can_watch = %v", mb.DisplayName, mb.CanWatch)
		}
	}
	if rec := doJSON(t, h, http.MethodPost, "/api/v1/together/"+roomID+"/control", map[string]any{"action": "set_item", "item_id": "item-a", "base_seq": 1}, maya, ""); rec.Code != http.StatusConflict {
		t.Fatalf("stale set_item = %d, want 409", rec.Code)
	}

	rec = doJSON(t, h, http.MethodGet, "/api/v1/together", nil, maya, "")
	var overview TogetherOverviewResponse
	_ = json.Unmarshal(rec.Body.Bytes(), &overview.Body)
	if rec.Code != http.StatusOK || overview.Body.Current == nil || overview.Body.Current.Room.ID != roomID {
		t.Fatalf("maya overview = %d %s", rec.Code, rec.Body.String())
	}

	// Sam leaves; the room carries on.
	if rec := doJSON(t, h, http.MethodDelete, "/api/v1/together/"+roomID+"/members/me", nil, sam, ""); rec.Code != http.StatusNoContent {
		t.Fatalf("sam leave = %d", rec.Code)
	}
	if rec := doJSON(t, h, http.MethodGet, "/api/v1/together/"+roomID, nil, sam, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("sam get after leaving = %d, want 403", rec.Code)
	}

	// Admin view, then turning the feature off ends the room for everyone.
	if rec := doJSON(t, h, http.MethodGet, "/api/v1/admin/together", nil, maya, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("member admin view = %d, want 403", rec.Code)
	}
	rec = doJSON(t, h, http.MethodGet, "/api/v1/admin/together", nil, alex, "")
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), roomID) {
		t.Fatalf("admin view = %d %s", rec.Code, rec.Body.String())
	}
	if rec := doJSON(t, h, http.MethodPut, "/api/v1/admin/together/config", map[string]any{"enabled": true, "max_participants": 40}, alex, ""); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("invalid config = %d, want 422", rec.Code)
	}
	if rec := doJSON(t, h, http.MethodPut, "/api/v1/admin/together/config", map[string]any{"enabled": false, "max_participants": 8}, alex, ""); rec.Code != http.StatusOK {
		t.Fatalf("disable = %d %s", rec.Code, rec.Body.String())
	}
	closed := waitFor("closed event", func(f rawSSEFrame) bool { return f.Event == "together.closed" })
	if !strings.Contains(closed.Data, together.CloseRoomEnded) {
		t.Fatalf("closed payload = %s", closed.Data)
	}

	rec = doJSON(t, h, http.MethodGet, "/api/v1/system/info", nil, nil, "")
	if !strings.Contains(rec.Body.String(), `"watch_together_enabled":false`) {
		t.Fatalf("system info should report Watch Together off: %s", rec.Body.String())
	}
	if raw, err := db.GetSetting(ctx, watchTogetherConfigKey); err != nil || !strings.Contains(raw, `"enabled":false`) {
		t.Fatalf("config not persisted: %q %v", raw, err)
	}
	if rec := doJSON(t, h, http.MethodPost, "/api/v1/together", map[string]any{"item_id": "item-a"}, alex, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("create while disabled = %d, want 403", rec.Code)
	}
}

func TestWatchTogetherInvitesAndPeople(t *testing.T) {
	ctx := context.Background()
	env := newTogetherTestEnv(t)
	h, db, alex := env.h, env.db, env.alex
	sam := env.login("sam", nil)
	env.login("maya", []string{env.libA.ID})
	jo := env.login("jo", nil)
	lee := env.login("lee", nil)
	userID := func(name string) string {
		t.Helper()
		u, err := db.GetUserByUsername(ctx, name)
		if err != nil {
			t.Fatalf("GetUserByUsername(%s): %v", name, err)
		}
		return u.ID
	}
	samID, mayaID, joID := userID("sam"), userID("maya"), userID("jo")

	type inviteResult struct {
		Name   string `json:"name"`
		UserID string `json:"user_id"`
		Status string `json:"status"`
	}
	invite := func(cookie *http.Cookie, roomID string, body map[string]any, want int) map[string]inviteResult {
		t.Helper()
		rec := doJSON(t, h, http.MethodPost, "/api/v1/together/"+roomID+"/invites", body, cookie, "")
		if rec.Code != want {
			t.Fatalf("invite %v = %d %s, want %d", body, rec.Code, rec.Body.String(), want)
		}
		var out struct {
			Results []inviteResult `json:"results"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		byName := map[string]inviteResult{}
		for _, r := range out.Results {
			byName[r.Name] = r
		}
		return byName
	}
	overviewInvites := func(cookie *http.Cookie) []together.Invite {
		t.Helper()
		rec := doJSON(t, h, http.MethodGet, "/api/v1/together", nil, cookie, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("overview = %d %s", rec.Code, rec.Body.String())
		}
		var out struct {
			Invites []together.Invite `json:"invites"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out.Invites
	}
	people := func(cookie *http.Cookie) map[string]TogetherPersonDTO {
		t.Helper()
		rec := doJSON(t, h, http.MethodGet, "/api/v1/together/people", nil, cookie, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("people = %d %s", rec.Code, rec.Body.String())
		}
		var out struct {
			People []TogetherPersonDTO `json:"people"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		byName := map[string]TogetherPersonDTO{}
		for _, p := range out.People {
			byName[p.Username] = p
		}
		return byName
	}

	// Jo accepts invites from nobody.
	if rec := doJSON(t, h, http.MethodPut, "/api/v1/together/settings", map[string]any{"invite_policy": "nobody", "for_user_id": samID}, jo, ""); rec.Code != http.StatusConflict {
		t.Fatalf("settings meant for sam = %d %s", rec.Code, rec.Body.String())
	}
	if rec := doJSON(t, h, http.MethodPut, "/api/v1/together/settings", map[string]any{"invite_policy": "nobody"}, jo, ""); rec.Code != http.StatusNoContent {
		t.Fatalf("jo settings = %d %s", rec.Code, rec.Body.String())
	}

	// Alex opens a locked room for a title Maya's account can't see.
	rec := doJSON(t, h, http.MethodPost, "/api/v1/together", map[string]any{"item_id": "item-b"}, alex, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	var created TogetherRoomResponseBody
	_ = json.Unmarshal(rec.Body.Bytes(), &created)
	roomID := created.Room.ID
	if created.Room.State != together.StateLobby {
		t.Fatalf("new room state = %q, want lobby", created.Room.State)
	}
	if rec := doJSON(t, h, http.MethodPatch, "/api/v1/together/"+roomID, map[string]any{"locked": true}, alex, ""); rec.Code != http.StatusOK {
		t.Fatalf("lock = %d %s", rec.Code, rec.Body.String())
	}

	samEvents := env.hub.Subscribe(samID)
	defer samEvents.Close()

	results := invite(alex, roomID, map[string]any{"usernames": []string{"SAM", "nobody-here", "JO", "maya"}}, http.StatusOK)
	if r := results["sam"]; r.Status != "invited" || r.UserID != samID {
		t.Fatalf("sam result = %+v (all %+v)", r, results)
	}
	for _, typed := range []string{"nobody-here", "JO", "maya"} {
		// Unknown accounts, people refusing invites, and strangers who can't watch the title are
		// indistinguishable, and only echo back what was typed.
		if r := results[typed]; r.Status != "unavailable" || r.UserID != "" {
			t.Fatalf("%s result = %+v (all %+v)", typed, r, results)
		}
	}

	select {
	case ev := <-samEvents.Events():
		if ev.Type != events.TypeTogetherInvites {
			t.Fatalf("sam event = %q", ev.Type)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("sam never got a together.invites event")
	}
	invites := overviewInvites(sam)
	if len(invites) != 1 || invites[0].RoomID != roomID || invites[0].FromUserID != userID("alex") || invites[0].ItemID != "item-b" {
		t.Fatalf("sam invites = %+v", invites)
	}

	// The room is locked: the code alone isn't enough, but the invite is.
	if rec := doJSON(t, h, http.MethodPost, "/api/v1/together/join", map[string]any{"code": created.Room.Code}, sam, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("sam join by code into locked room = %d, want 403", rec.Code)
	}
	rec = doJSON(t, h, http.MethodPost, "/api/v1/together/invites/"+roomID+"/accept", nil, sam, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("sam accept = %d %s", rec.Code, rec.Body.String())
	}
	var joined TogetherRoomResponseBody
	_ = json.Unmarshal(rec.Body.Bytes(), &joined)
	if len(joined.Room.Members) != 2 || len(joined.Room.Invited) != 0 {
		t.Fatalf("after accept: members=%d invited=%+v", len(joined.Room.Members), joined.Room.Invited)
	}
	if len(overviewInvites(sam)) != 0 {
		t.Fatal("sam's invite should be gone once accepted")
	}

	// Only the host may invite into a locked room; and Sam is already here.
	invite(sam, roomID, map[string]any{"usernames": []string{"lee"}}, http.StatusForbidden)
	if r := invite(alex, roomID, map[string]any{"user_ids": []string{samID}}, http.StatusOK); len(r) != 1 || firstResult(r).Status != "already_here" {
		t.Fatalf("re-invite sam = %+v", r)
	}

	// Watching together makes you each other's people.
	if p, ok := people(alex)["sam"]; !ok || p.LastWatchedAt == nil {
		t.Fatalf("alex's people should include sam with a last-watched time: %+v", people(alex))
	}
	if _, ok := people(sam)["alex"]; !ok {
		t.Fatalf("sam's people should include alex: %+v", people(sam))
	}

	// Adding by exact username makes a favourite; misses are 404s.
	if rec := doJSON(t, h, http.MethodPost, "/api/v1/together/people", map[string]any{"username": "Maya"}, alex, ""); rec.Code != http.StatusCreated {
		t.Fatalf("add maya = %d %s", rec.Code, rec.Body.String())
	}
	if rec := doJSON(t, h, http.MethodPost, "/api/v1/together/people", map[string]any{"username": "nobody-here"}, alex, ""); rec.Code != http.StatusNotFound {
		t.Fatalf("add unknown = %d, want 404", rec.Code)
	}
	if p := people(alex)["maya"]; !p.Favourite {
		t.Fatalf("maya should be a favourite: %+v", p)
	}
	// Now that Maya is one of Alex's people, Alex is told why she can't come.
	if r := invite(alex, roomID, map[string]any{"user_ids": []string{mayaID}}, http.StatusOK); len(r) != 1 || firstResult(r).Status != "cant_watch" {
		t.Fatalf("invite known maya = %+v", r)
	}
	// IDs that aren't in your list are refused without saying why.
	if r := invite(alex, roomID, map[string]any{"user_ids": []string{joID}}, http.StatusOK); len(r) != 1 || firstResult(r).Status != "unavailable" || firstResult(r).UserID != "" {
		t.Fatalf("invite unknown id = %+v", r)
	}

	// Groups only hold people from your list.
	if rec := doJSON(t, h, http.MethodPost, "/api/v1/together/groups", map[string]any{"name": "Film club", "member_ids": []string{samID, joID}}, alex, ""); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("group with a stranger = %d, want 422", rec.Code)
	}
	rec = doJSON(t, h, http.MethodPost, "/api/v1/together/groups", map[string]any{"name": "Film club", "member_ids": []string{samID, mayaID}}, alex, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create group = %d %s", rec.Code, rec.Body.String())
	}
	var group TogetherGroupDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &group)
	if len(group.Members) != 2 {
		t.Fatalf("group = %+v", group)
	}
	if r := invite(alex, roomID, map[string]any{"group_ids": []string{group.ID}}, http.StatusOK); len(r) != 2 {
		t.Fatalf("group invite = %+v", r)
	} else {
		for _, res := range r {
			if want := map[string]string{samID: "already_here", mayaID: "cant_watch"}[res.UserID]; res.Status != want {
				t.Fatalf("group invite result %+v, want %s", res, want)
			}
		}
	}
	if rec := doJSON(t, h, http.MethodPatch, "/api/v1/together/groups/"+group.ID, map[string]any{"name": "Friday films"}, alex, ""); rec.Code != http.StatusOK {
		t.Fatalf("rename group = %d %s", rec.Code, rec.Body.String())
	}
	if rec := doJSON(t, h, http.MethodDelete, "/api/v1/together/groups/"+group.ID, nil, sam, ""); rec.Code != http.StatusNotFound {
		t.Fatalf("sam deleting alex's group = %d, want 404", rec.Code)
	}
	if rec := doJSON(t, h, http.MethodDelete, "/api/v1/together/groups/"+group.ID, nil, alex, ""); rec.Code != http.StatusNoContent {
		t.Fatalf("delete group = %d", rec.Code)
	}

	// "Favourites only": Jo lets in people she has favourited.
	if rec := doJSON(t, h, http.MethodPut, "/api/v1/together/settings", map[string]any{"invite_policy": "favourites"}, jo, ""); rec.Code != http.StatusNoContent {
		t.Fatalf("jo settings = %d", rec.Code)
	}
	if r := invite(alex, roomID, map[string]any{"usernames": []string{"jo"}}, http.StatusOK)["jo"]; r.Status != "unavailable" {
		t.Fatalf("jo before favouriting alex = %+v", r)
	}
	if rec := doJSON(t, h, http.MethodPost, "/api/v1/together/people", map[string]any{"username": "alex"}, jo, ""); rec.Code != http.StatusCreated {
		t.Fatalf("jo adds alex = %d %s", rec.Code, rec.Body.String())
	}
	if r := invite(alex, roomID, map[string]any{"usernames": []string{"jo"}}, http.StatusOK); firstResult(r).Status != "invited" {
		t.Fatalf("jo after favouriting alex = %+v", r)
	}

	// Declining clears the invite.
	if r := invite(alex, roomID, map[string]any{"usernames": []string{"lee"}}, http.StatusOK); firstResult(r).Status != "invited" {
		t.Fatalf("invite lee = %+v", r)
	}
	if len(overviewInvites(lee)) != 1 {
		t.Fatal("lee should have an invite")
	}
	if rec := doJSON(t, h, http.MethodDelete, "/api/v1/together/invites/"+roomID, nil, lee, ""); rec.Code != http.StatusNoContent {
		t.Fatalf("lee decline = %d", rec.Code)
	}
	if len(overviewInvites(lee)) != 0 {
		t.Fatal("lee's invite should be gone once declined")
	}
	if rec := doJSON(t, h, http.MethodPost, "/api/v1/together/invites/"+roomID+"/accept", nil, lee, ""); rec.Code != http.StatusNotFound {
		t.Fatalf("accepting a declined invite = %d, want 404", rec.Code)
	}

	// "Nobody" blocks everyone, including household profiles.
	kidRec := doJSON(t, h, http.MethodPost, "/api/v1/profiles", map[string]any{"display_name": "Kid"}, alex, "")
	if kidRec.Code != http.StatusCreated {
		t.Fatalf("create household profile = %d %s", kidRec.Code, kidRec.Body.String())
	}
	var kidResp struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(kidRec.Body.Bytes(), &kidResp)
	if err := db.SetTogetherInvitePolicy(ctx, kidResp.ID, store.TogetherInvitesNobody); err != nil {
		t.Fatalf("set kid policy nobody: %v", err)
	}
	if r := invite(alex, roomID, map[string]any{"user_ids": []string{kidResp.ID}}, http.StatusOK); firstResult(r).Status != "unavailable" {
		t.Fatalf("household invite with nobody policy = %+v, want unavailable", r)
	}
}

func firstResult[T any](m map[string]T) T {
	for _, v := range m {
		return v
	}
	var zero T
	return zero
}
