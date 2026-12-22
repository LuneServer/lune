package requests

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/store"
)

// fakeRadarr remembers what was added, like the real one: its TMDB lookup doesn't say a title is
// there, and adding it again is refused.
type fakeRadarr struct {
	mu       sync.Mutex
	added    map[int]int // tmdb ID -> Radarr ID
	posts    int
	refuse   string        // refuses everything with this message
	loseIt   bool          // adds the title but answers 500
	entered  chan struct{} // one value per POST that has arrived
	carryOn  chan struct{} // closed to let POSTs continue; nil doesn't hold them
	onLookup func()
}

func (f *fakeRadarr) serve(r *http.Request) (*http.Response, error) {
	switch {
	case r.Method == http.MethodPost:
		if f.carryOn != nil {
			f.entered <- struct{}{}
			select {
			case <-f.carryOn:
			case <-r.Context().Done():
				return nil, r.Context().Err()
			}
		}
		f.mu.Lock()
		defer f.mu.Unlock()
		f.posts++
		if f.refuse != "" {
			return jsonResponse(http.StatusBadRequest, map[string]string{"message": f.refuse}), nil
		}
		if f.added[555] > 0 {
			return jsonResponse(http.StatusBadRequest, map[string]string{"message": "This movie has already been added"}), nil
		}
		f.added[555] = 88
		if f.loseIt {
			return jsonResponse(http.StatusInternalServerError, nil), nil
		}
		return jsonResponse(http.StatusCreated, map[string]any{"id": 88}), nil
	case strings.HasSuffix(r.URL.Path, "/lookup/tmdb"):
		if f.onLookup != nil {
			f.onLookup()
		}
		return jsonResponse(http.StatusOK, map[string]any{"title": "New Sci-Fi", "tmdbId": 555}), nil
	case strings.HasSuffix(r.URL.Path, "/api/v3/movie"):
		f.mu.Lock()
		defer f.mu.Unlock()
		list := []map[string]any{{"id": 7, "tmdbId": 999}} // an older Radarr that ignores the filter
		for tmdb, id := range f.added {
			list = append(list, map[string]any{"id": id, "tmdbId": tmdb})
		}
		return jsonResponse(http.StatusOK, list), nil
	}
	return jsonResponse(http.StatusOK, map[string]any{"records": []any{}}), nil
}

type sendEnv struct {
	svc           *Service
	st            *store.Store
	admin, member store.User
	radarr        *fakeRadarr
	mu            sync.Mutex
	events        []string
}

func newSendEnv(t *testing.T, held bool) *sendEnv {
	t.Helper()
	e := &sendEnv{radarr: &fakeRadarr{added: map[int]int{}, entered: make(chan struct{}, 10)}}
	if held {
		e.radarr.carryOn = make(chan struct{})
	}
	tmdbRT := func(*http.Request) (*http.Response, error) {
		return jsonResponse(http.StatusOK, map[string]any{"id": 555, "title": "New Sci-Fi", "release_date": "2025-01-10"}), nil
	}
	e.svc, e.st, e.admin, e.member = setupTestEnv(t, tmdbRT, e.radarr.serve)
	if _, err := e.svc.SaveConfig(context.Background(), e.admin, RequestsConfig{
		Enabled: true,
		Radarr:  ArrInstanceConfig{Enabled: true, URL: "http://radarr:7878", APIKey: "k", QualityProfileID: 1, RootFolder: "/movies"},
	}, ""); err != nil {
		t.Fatalf("SaveConfig: %v", err)
	}
	e.svc.SetEventHook(func(event string, _ store.MediaRequestWithUser, _ store.User, _ bool) {
		e.mu.Lock()
		defer e.mu.Unlock()
		e.events = append(e.events, strings.TrimPrefix(event, "request."))
	})
	return e
}

func (e *sendEnv) told() string {
	e.mu.Lock()
	defer e.mu.Unlock()
	return strings.Join(e.events, " ")
}

func (e *sendEnv) ask(t *testing.T) string {
	t.Helper()
	req, err := e.svc.CreateRequest(context.Background(), e.member, "movie", 555, nil, "")
	if err != nil {
		t.Fatalf("CreateRequest: %v", err)
	}
	return req.ID
}

func (e *sendEnv) get(t *testing.T, id string) store.MediaRequestWithUser {
	t.Helper()
	req, err := e.st.GetMediaRequest(context.Background(), id)
	if err != nil {
		t.Fatalf("GetMediaRequest: %v", err)
	}
	return req
}

type answer struct {
	req store.MediaRequestWithUser
	err error
}

func async(fn func() (store.MediaRequestWithUser, error)) <-chan answer {
	ch := make(chan answer, 1)
	go func() {
		req, err := fn()
		ch <- answer{req, err}
	}()
	return ch
}

func TestOneSendAtATime(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newSendEnv(t, true)
	id := e.ask(t)
	first := async(func() (store.MediaRequestWithUser, error) { return e.svc.ApproveRequest(ctx, e.admin, id, nil, "") })
	<-e.radarr.entered

	if _, err := e.svc.ApproveRequest(ctx, e.admin, id, nil, ""); !errors.Is(err, ErrSending) {
		t.Fatalf("approving during a send: err = %v, want ErrSending", err)
	}
	if err := e.svc.DeleteRequest(ctx, e.member, id, ""); !errors.Is(err, ErrSending) {
		t.Fatalf("cancelling during a send: err = %v, want ErrSending", err)
	}
	if res, err := e.svc.ListRequests(ctx, e.member, ListFilter{}); err != nil || !res.Requests[0].Sending {
		t.Fatalf("list during a send = %+v, %v; want sending", res.Requests, err)
	}
	close(e.radarr.carryOn)
	if a := <-first; a.err != nil || a.req.Status != store.RequestStatusApproved || a.req.ExternalID != 88 {
		t.Fatalf("first approval = %+v, %v", a.req.MediaRequest, a.err)
	}
	// A page that is behind: it has been sent, so nobody is told twice.
	if _, err := e.svc.ApproveRequest(ctx, e.admin, id, nil, ""); !errors.Is(err, ErrConflict) {
		t.Fatalf("approving a sent request: err = %v, want ErrConflict", err)
	}
	if res, _ := e.svc.ListRequests(ctx, e.member, ListFilter{}); res.Requests[0].Sending {
		t.Fatal("still sending after it finished")
	}
	if e.radarr.posts != 1 || e.told() != "submitted approved" {
		t.Fatalf("posts = %d, events = %q", e.radarr.posts, e.told())
	}
}

func TestManyApprovalsSendOnce(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newSendEnv(t, false)
	id := e.ask(t)
	var wg sync.WaitGroup
	for range 12 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _ = e.svc.ApproveRequest(ctx, e.admin, id, nil, "")
		}()
	}
	wg.Wait()
	if got := e.get(t, id); got.Status != store.RequestStatusApproved || got.ExternalID != 88 || e.radarr.posts != 1 || e.told() != "submitted approved" {
		t.Fatalf("status %s, id %d, posts %d, events %q", got.Status, got.ExternalID, e.radarr.posts, e.told())
	}
}

func TestDecliningDuringASend(t *testing.T) {
	t.Parallel()
	for _, from := range []string{store.RequestStatusPending, store.RequestStatusFailed, store.RequestStatusDeclined, store.RequestStatusApproved} {
		for _, refused := range []bool{false, true} {
			t.Run(from+map[bool]string{false: " accepted", true: " refused"}[refused], func(t *testing.T) {
				t.Parallel()
				ctx := context.Background()
				e := newSendEnv(t, true)
				id := e.ask(t)
				if refused {
					e.radarr.refuse = "no"
				}
				if err := e.st.UpdateMediaRequestStatus(ctx, id, store.MediaRequestStatusUpdate{Status: from, StatusNote: "before"}); err != nil {
					t.Fatal(err)
				}
				sending := async(func() (store.MediaRequestWithUser, error) { return e.svc.ApproveRequest(ctx, e.admin, id, nil, "") })
				<-e.radarr.entered
				declining := async(func() (store.MediaRequestWithUser, error) {
					return e.svc.DeclineRequest(ctx, e.admin, id, "not this one", "")
				})
				// The decline is stored at once, and answered when the send is over.
				for e.get(t, id).StatusNote != "not this one" {
					time.Sleep(time.Millisecond)
				}
				select {
				case a := <-declining:
					t.Fatalf("answered during the send: %+v, %v", a.req.MediaRequest, a.err)
				case <-time.After(20 * time.Millisecond):
				}
				close(e.radarr.carryOn)

				wantID := 88
				if refused {
					wantID = 0
				}
				for name, a := range map[string]answer{"decline": <-declining, "approve": <-sending} {
					if a.err != nil || a.req.Status != store.RequestStatusDeclined || a.req.StatusNote != "not this one" || a.req.ExternalID != wantID {
						t.Errorf("%s = %+v, %v; want declined with external ID %d", name, a.req.MediaRequest, a.err, wantID)
					}
				}
				if e.told() != "submitted declined" {
					t.Errorf("events = %q", e.told())
				}
			})
		}
	}
}

func TestAddedDuringASendStaysAvailable(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newSendEnv(t, true)
	id := e.ask(t)
	sending := async(func() (store.MediaRequestWithUser, error) { return e.svc.ApproveRequest(ctx, e.admin, id, nil, "") })
	<-e.radarr.entered
	if n, err := e.st.MarkRequestsAvailableByTMDB(ctx, 555, "movie"); err != nil || n != 1 {
		t.Fatalf("MarkRequestsAvailableByTMDB = %d, %v", n, err)
	}
	close(e.radarr.carryOn)
	if a := <-sending; a.err != nil || a.req.Status != store.RequestStatusAvailable {
		t.Fatalf("approve = %+v, %v; want available", a.req.MediaRequest, a.err)
	}
	if _, err := e.svc.DeclineRequest(ctx, e.admin, id, "", ""); !errors.Is(err, ErrConflict) {
		t.Fatalf("declining an added title: err = %v, want ErrConflict", err)
	}
	if e.told() != "submitted" {
		t.Fatalf("events = %q", e.told())
	}
}

func TestAlreadyInRadarrIsASuccess(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	for name, set := range map[string]func(*fakeRadarr){
		"added by hand":       func(f *fakeRadarr) { f.added[555] = 41 },
		"the answer was lost": func(f *fakeRadarr) { f.loseIt = true },
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			e := newSendEnv(t, false)
			set(e.radarr)
			got, err := e.svc.ApproveRequest(ctx, e.admin, e.ask(t), nil, "")
			if err != nil || got.Status != store.RequestStatusApproved || got.ExternalID != e.radarr.added[555] || got.StatusNote != "" {
				t.Fatalf("got %+v, %v; want approved with Radarr's ID", got.MediaRequest, err)
			}
		})
	}
	// The same words about some other title are still a failure.
	e := newSendEnv(t, false)
	e.radarr.refuse = "This movie has already been added"
	got, err := e.svc.ApproveRequest(ctx, e.admin, e.ask(t), nil, "")
	if err != nil || got.Status != store.RequestStatusFailed || got.ExternalID != 0 {
		t.Fatalf("another title there: %+v, %v; want failed", got.MediaRequest, err)
	}
}

func TestSeriesAlreadyInSonarrIsASuccess(t *testing.T) {
	t.Parallel()
	arr := NewArrClient(&http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		switch {
		case r.Method == http.MethodPost:
			return jsonResponse(http.StatusBadRequest, map[string]string{"message": "This series has already been added"}), nil
		case strings.HasSuffix(r.URL.Path, "/lookup"):
			return jsonResponse(http.StatusOK, []map[string]any{{"title": "S", "tvdbId": 321}}), nil
		}
		return jsonResponse(http.StatusOK, []map[string]any{{"id": 1, "tvdbId": 5}, {"id": 12, "tvdbId": 321}}), nil
	})})
	id, err := arr.AddSeries(context.Background(), ArrInstanceConfig{URL: "http://sonarr:8989", APIKey: "k", QualityProfileID: 1, RootFolder: "/tv"}, 555, 0, "S")
	if err != nil || id != 12 {
		t.Fatalf("AddSeries = %d, %v; want 12", id, err)
	}
}

func TestSendFinishesWithoutThePage(t *testing.T) {
	t.Parallel()
	for _, who := range []string{"approve", "ask"} {
		t.Run(who, func(t *testing.T) {
			t.Parallel()
			e := newSendEnv(t, false)
			ctx, closePage := context.WithCancel(context.Background())
			e.radarr.onLookup = closePage
			if who == "approve" {
				_, _ = e.svc.ApproveRequest(ctx, e.admin, e.ask(t), nil, "")
			} else {
				_, _ = e.svc.CreateRequest(ctx, e.admin, "movie", 555, nil, "")
			}
			reqs, _ := e.st.ListMediaRequests(context.Background(), "", "", 10)
			if len(reqs) != 1 || reqs[0].Status != store.RequestStatusApproved || reqs[0].ExternalID != 88 || !strings.HasSuffix(e.told(), "approved") {
				t.Fatalf("requests = %+v, events = %q", reqs, e.told())
			}
		})
	}
}

func TestSendHasATimeLimit(t *testing.T) {
	t.Parallel()
	e := newSendEnv(t, true) // never let go
	e.svc.sendTimeout = 30 * time.Millisecond
	got, err := e.svc.ApproveRequest(context.Background(), e.admin, e.ask(t), nil, "")
	if err != nil || got.Status != store.RequestStatusFailed || !strings.Contains(got.StatusNote, "deadline exceeded") {
		t.Fatalf("got %+v, %v; want failed", got.MediaRequest, err)
	}
	if e.svc.isSending(got.MediaRequest) {
		t.Fatal("still marked as being sent")
	}
}

// What a stopped server leaves behind is whatever is stored during the send.
func TestStoppedMidSendCanBeSentAgain(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newSendEnv(t, true)
	asking := async(func() (store.MediaRequestWithUser, error) {
		return e.svc.CreateRequest(ctx, e.admin, "movie", 555, nil, "")
	})
	<-e.radarr.entered
	reqs, err := e.st.ListMediaRequests(ctx, "", "", 10)
	if err != nil || len(reqs) != 1 || reqs[0].Status != store.RequestStatusPending {
		t.Fatalf("stored during a send = %+v, %v; want one waiting for approval", reqs, err)
	}
	restarted := NewService(e.st, e.svc.envCfg, e.svc.tmdb, nil)
	other := &fakeRadarr{added: map[int]int{}}
	restarted.SetArrHTTPClient(&http.Client{Transport: roundTripFunc(other.serve)})
	got, err := restarted.ApproveRequest(ctx, e.admin, reqs[0].ID, nil, "")
	if err != nil || got.Status != store.RequestStatusApproved {
		t.Fatalf("after a restart = %+v, %v", got.MediaRequest, err)
	}
	close(e.radarr.carryOn)
	<-asking
}

func TestOverlappingAsksMakeOneRequest(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newSendEnv(t, false)
	e.radarr.refuse = "no"
	other := addMember(t, e.st, store.User{ID: "u-other", Username: "cara", AllLibraries: true, AutoApproveRequests: true})
	for name, second := range map[string]store.User{"the same person": e.admin, "someone else": other} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			waiting, goOn := make(chan struct{}), make(chan struct{})
			var once sync.Once
			svc, st, admin, _ := setupTestEnv(t, func(*http.Request) (*http.Response, error) {
				first := false
				once.Do(func() { first = true })
				if first {
					close(waiting)
					<-goOn
				}
				return jsonResponse(http.StatusOK, map[string]any{"id": 555, "title": "New Sci-Fi"}), nil
			}, e.radarr.serve)
			if second.ID == other.ID {
				second = addMember(t, st, other)
			}
			if _, err := svc.SaveConfig(ctx, admin, RequestsConfig{Enabled: true, Radarr: ArrInstanceConfig{
				Enabled: true, URL: "http://radarr:7878", APIKey: "k", QualityProfileID: 1, RootFolder: "/m"}}, ""); err != nil {
				t.Fatal(err)
			}
			slow := async(func() (store.MediaRequestWithUser, error) {
				return svc.CreateRequest(ctx, second, "movie", 555, nil, "")
			})
			<-waiting
			failed, err := svc.CreateRequest(ctx, admin, "movie", 555, nil, "")
			if err != nil || failed.Status != store.RequestStatusFailed {
				t.Fatalf("first = %+v, %v", failed.MediaRequest, err)
			}
			close(goOn)
			a := <-slow
			if second.ID == admin.ID && (a.err != nil || a.req.ID != failed.ID) {
				t.Errorf("second = %s, %v; want the same request", a.req.ID, a.err)
			}
			if second.ID != admin.ID && !errors.Is(a.err, ErrAlreadyRequested) {
				t.Errorf("second: err = %v, want ErrAlreadyRequested", a.err)
			}
			if reqs, _ := st.ListMediaRequests(ctx, "", "", 10); len(reqs) != 1 {
				t.Errorf("requests = %d, want 1", len(reqs))
			}
		})
	}
}

func TestSameOrigin(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		a, b string
		want bool
	}{
		{"http://radarr:80", "http://radarr", true},
		{"https://Radarr.example/x", "https://radarr.example:443", true},
		{"http://radarr:7878", "http://radarr:7879", false},
		{"http://radarr", "https://radarr", false},
		{"http://radarr:443", "https://radarr", false},
		{"http://radarr", "http://evil", false},
		{"http://radarr@evil", "http://radarr", false},
		{"radarr:7878", "radarr:7878", true}, // not usable, but not a new address either
		{"radarr:7878", "radarr:7879", false},
		{"", "", false},
	} {
		if got := sameOrigin(c.a, c.b); got != c.want {
			t.Errorf("sameOrigin(%q, %q) = %v, want %v", c.a, c.b, got, c.want)
		}
	}
}

// With nothing connected a request stays approved, and can be approved again to send it later.
func TestApprovingAgainWithoutAConnectionTellsNobody(t *testing.T) {
	ctx := context.Background()
	e := newSendEnv(t, false)
	connected := RequestsConfig{
		Enabled: true,
		Radarr:  ArrInstanceConfig{Enabled: true, URL: "http://radarr:7878", APIKey: "k", QualityProfileID: 1, RootFolder: "/movies"},
	}
	if _, err := e.svc.SaveConfig(ctx, e.admin, RequestsConfig{Enabled: true}, ""); err != nil {
		t.Fatal(err)
	}
	id := e.ask(t)
	for range 2 {
		if got, err := e.svc.ApproveRequest(ctx, e.admin, id, nil, ""); err != nil || got.Status != store.RequestStatusApproved || got.ExternalID != 0 {
			t.Fatalf("approve = %+v, %v", got.MediaRequest, err)
		}
		if e.told() != "submitted approved" {
			t.Fatalf("events = %q, want one approval", e.told())
		}
	}
	if _, err := e.svc.SaveConfig(ctx, e.admin, connected, ""); err != nil {
		t.Fatal(err)
	}
	if got, err := e.svc.ApproveRequest(ctx, e.admin, id, nil, ""); err != nil || got.ExternalID != 88 {
		t.Fatalf("approve = %+v, %v; want it sent", got.MediaRequest, err)
	}
	if e.told() != "submitted approved approved" {
		t.Fatalf("events = %q, want sending it to be told", e.told())
	}
}
