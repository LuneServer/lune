package requests

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/LuneServer/lune/internal/store"
)

type hookCall struct {
	event string
	req   store.MediaRequestWithUser
	auto  bool
}

// openRequestsEnv has Radarr connected, answering 503 while down is set.
func openRequestsEnv(t *testing.T) (svc *Service, st *store.Store, admin, member store.User, down *atomic.Bool, calls *[]hookCall) {
	t.Helper()
	down = &atomic.Bool{}
	tmdbRT := func(r *http.Request) (*http.Response, error) {
		return jsonResponse(http.StatusOK, map[string]any{"id": 555, "title": "New Sci-Fi", "release_date": "2025-01-10"}), nil
	}
	arrRT := func(r *http.Request) (*http.Response, error) {
		switch {
		case down.Load():
			return jsonResponse(http.StatusServiceUnavailable, map[string]string{"message": "secret path /mnt/pool"}), nil
		case r.Method == http.MethodPost:
			return jsonResponse(http.StatusCreated, map[string]any{"id": 88}), nil
		case strings.HasSuffix(r.URL.Path, "/lookup/tmdb"):
			return jsonResponse(http.StatusOK, map[string]any{"title": "New Sci-Fi", "tmdbId": 555, "titleSlug": "x"}), nil
		}
		return jsonResponse(http.StatusOK, map[string]any{"records": []any{}}), nil
	}
	svc, st, admin, member = setupTestEnv(t, tmdbRT, arrRT)
	if _, err := svc.SaveConfig(context.Background(), admin, RequestsConfig{
		Enabled: true,
		Radarr:  ArrInstanceConfig{Enabled: true, URL: "http://radarr:7878", APIKey: "k", QualityProfileID: 1, RootFolder: "/movies"},
	}, ""); err != nil {
		t.Fatalf("SaveConfig: %v", err)
	}
	calls = &[]hookCall{}
	svc.SetEventHook(func(event string, req store.MediaRequestWithUser, _ store.User, auto bool) {
		*calls = append(*calls, hookCall{event, req, auto})
	})
	return svc, st, admin, member, down, calls
}

func addMember(t *testing.T, st *store.Store, u store.User) store.User {
	t.Helper()
	u.PasswordHash, u.Role = "hash", "member"
	if err := st.CreateUserWithLibraries(context.Background(), u, nil); err != nil {
		t.Fatalf("CreateUser: %v", err)
	}
	out, err := st.GetUserByID(context.Background(), u.ID)
	if err != nil {
		t.Fatalf("GetUserByID: %v", err)
	}
	return out
}

func TestAskingAgainJoinsTheFailedRequest(t *testing.T) {
	ctx := context.Background()
	svc, st, admin, member, down, calls := openRequestsEnv(t)
	other := addMember(t, st, store.User{ID: "u-other", Username: "cara", AllLibraries: true})

	asked, err := svc.CreateRequest(ctx, member, "movie", 555, nil, "")
	if err != nil {
		t.Fatalf("CreateRequest: %v", err)
	}
	down.Store(true)
	if failed, err := svc.ApproveRequest(ctx, admin, asked.ID, nil, ""); err != nil || failed.Status != store.RequestStatusFailed {
		t.Fatalf("ApproveRequest with Radarr down = %+v, %v; want failed", failed.MediaRequest, err)
	}
	*calls = nil

	// The same person gets their own request back, quietly.
	again, err := svc.CreateRequest(ctx, member, "movie", 555, nil, "")
	if err != nil || again.ID != asked.ID {
		t.Fatalf("asking again = %s, %v; want the same request %s", again.ID, err, asked.ID)
	}
	if len(*calls) != 0 {
		t.Fatalf("asking again told people: %+v", *calls)
	}
	// Someone else is told it has been asked for.
	if _, err := svc.CreateRequest(ctx, other, "movie", 555, nil, ""); !errors.Is(err, ErrAlreadyRequested) {
		t.Fatalf("someone else asking: err = %v, want ErrAlreadyRequested", err)
	}
	res, err := svc.ListRequests(ctx, admin, ListFilter{})
	if err != nil || len(res.Requests) != 1 {
		t.Fatalf("requests = %d, %v; want 1", len(res.Requests), err)
	}
}

func TestAskingAgainRetriesWhenRequestsSkipApproval(t *testing.T) {
	ctx := context.Background()
	svc, _, admin, _, down, calls := openRequestsEnv(t)
	down.Store(true)
	first, err := svc.CreateRequest(ctx, admin, "movie", 555, nil, "")
	if err != nil || first.Status != store.RequestStatusFailed {
		t.Fatalf("CreateRequest with Radarr down = %+v, %v; want failed", first.MediaRequest, err)
	}
	down.Store(false)
	*calls = nil
	anime := true
	again, err := svc.CreateRequest(ctx, admin, "movie", 555, &anime, "")
	if err != nil || again.ID != first.ID || again.Status != store.RequestStatusApproved || again.ExternalID != 88 || again.StatusNote != "" || !again.IsAnime {
		t.Fatalf("asking again = %+v, %v; want the same request, sent as anime", again.MediaRequest, err)
	}
	if len(*calls) != 1 || (*calls)[0].event != "request.approved" || !(*calls)[0].auto {
		t.Fatalf("events = %+v", *calls)
	}
}

func TestApproveRefusesWhenTheTitleIsAlreadyOnItsWay(t *testing.T) {
	ctx := context.Background()
	svc, st, admin, member, _, _ := openRequestsEnv(t)
	for _, r := range []store.MediaRequest{
		{ID: "declined", UserID: member.ID, Status: store.RequestStatusDeclined},
		{ID: "approved", UserID: admin.ID, Status: store.RequestStatusApproved},
	} {
		r.MediaType, r.TMDBID, r.Title = "movie", 555, "New Sci-Fi"
		if err := st.CreateMediaRequest(ctx, r); err != nil {
			t.Fatalf("CreateMediaRequest: %v", err)
		}
	}
	if _, err := svc.ApproveRequest(ctx, admin, "declined", nil, ""); !errors.Is(err, ErrAlreadyRequested) {
		t.Fatalf("err = %v, want ErrAlreadyRequested", err)
	}
	// Sending the one that is on its way again stays possible.
	if r, err := svc.ApproveRequest(ctx, admin, "approved", nil, ""); err != nil || r.ExternalID != 88 {
		t.Fatalf("ApproveRequest = %+v, %v", r.MediaRequest, err)
	}
}

func TestListRequestsGroupsCountsAndLibraryLinks(t *testing.T) {
	ctx := context.Background()
	svc, st, admin, member, _, _ := openRequestsEnv(t)
	noAccess := addMember(t, st, store.User{ID: "u-none", Username: "dee"})
	limited := addMember(t, st, store.User{ID: "u-pg", Username: "eli", AllLibraries: true, MaxContentRating: "PG"})

	if err := st.CreateLibrary(ctx, store.Library{ID: "lib", Name: "Movies", Kind: "movies", RootPath: "/movies"}); err != nil {
		t.Fatalf("CreateLibrary: %v", err)
	}
	if err := st.UpsertMediaItem(ctx, store.MediaItem{ID: "item-1", LibraryID: "lib", Kind: "movie", Title: "One", SortTitle: "one", FilePath: "/movies/1.mkv", TMDBID: "1", ContentRating: "R"}); err != nil {
		t.Fatalf("UpsertMediaItem: %v", err)
	}
	for i, r := range []store.MediaRequest{
		{ID: "m-added", UserID: member.ID, TMDBID: 1, Status: store.RequestStatusAvailable},
		{ID: "n-added", UserID: noAccess.ID, TMDBID: 1, Status: store.RequestStatusAvailable},
		{ID: "l-added", UserID: limited.ID, TMDBID: 1, Status: store.RequestStatusAvailable},
		{ID: "m-pending", UserID: member.ID, TMDBID: 2, Status: store.RequestStatusPending},
		{ID: "m-failed", UserID: member.ID, TMDBID: 3, Status: store.RequestStatusFailed},
		{ID: "m-declined", UserID: member.ID, TMDBID: 4, Status: store.RequestStatusDeclined},
	} {
		r.MediaType, r.Title = "movie", r.ID
		if err := st.CreateMediaRequest(ctx, r); err != nil {
			t.Fatalf("CreateMediaRequest %d: %v", i, err)
		}
	}

	ids := func(user store.User, f ListFilter) string {
		t.Helper()
		res, err := svc.ListRequests(ctx, user, f)
		if err != nil {
			t.Fatalf("ListRequests: %v", err)
		}
		var out []string
		for _, r := range res.Requests {
			out = append(out, r.ID)
		}
		return strings.Join(out, ",")
	}
	for _, tc := range []struct {
		group, want string
	}{{GroupOpen, "m-failed,m-pending"}, {GroupDeclined, "m-declined"}, {GroupAdded, "m-added"}} {
		if got := ids(member, ListFilter{Group: tc.group}); got != tc.want {
			t.Errorf("%s = %q, want %q", tc.group, got, tc.want)
		}
	}
	if got := ids(member, ListFilter{Scope: "all", Group: GroupAdded}); got != "m-added" {
		t.Errorf("a member asking for everyone's requests got %q", got)
	}

	res, err := svc.ListRequests(ctx, admin, ListFilter{Group: GroupOpen, Limit: 1})
	if err != nil || !res.HasMore || res.PendingCount != 1 || res.Counts["available"] != 3 || res.Counts["failed"] != 1 {
		t.Fatalf("admin page = %+v, %v", res, err)
	}

	for user, want := range map[*store.User]string{&member: "item-1", &noAccess: "", &limited: ""} {
		res, err := svc.ListRequests(ctx, *user, ListFilter{Scope: "mine", Group: GroupAdded})
		if err != nil || len(res.Requests) != 1 || res.Requests[0].Library.ItemID != want {
			t.Errorf("%s: added = %+v, %v; want library item %q", user.Username, res.Requests, err, want)
		}
	}
}
