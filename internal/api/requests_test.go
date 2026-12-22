package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/events"
	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/requests"
	"github.com/LuneServer/lune/internal/store"
)

// Radarr's own words, which only admins may read.
const radarrSecret = "/mnt/pool/films is not writable"

func TestOnlyAdminsSeeWhyARequestFailed(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	var tmdbDown atomic.Bool
	tmdbSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if tmdbDown.Load() {
			if hj, ok := w.(http.Hijacker); ok {
				if c, _, err := hj.Hijack(); err == nil {
					_ = c.Close()
				}
			}
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"id": 603, "title": "The Matrix", "release_date": "1999-03-31"})
	}))
	defer tmdbSrv.Close()
	radarr := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]string{"message": radarrSecret})
	}))
	defer radarr.Close()

	dir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()
	reqSvc := requests.NewService(db, config.Config{DataDir: dir}, metadata.NewTMDBClient("tmdb-secret-key", tmdbSrv.URL, dir), nil)
	h := NewHandler(Dependencies{
		Config:   config.Config{EdgeMode: config.EdgeModeDev},
		Store:    db,
		Auth:     auth.NewService(db, nil),
		Events:   events.NewHub(ctx),
		Requests: reqSvc,
	})

	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{"username": "robin", "password": "admin-password-123"}, nil, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("setup = %d", rec.Code)
	}
	admin := rec.Result().Cookies()[0]
	signIn := func(username, role string) *http.Cookie {
		t.Helper()
		if rec := doJSON(t, h, http.MethodPost, "/api/v1/admin/users", map[string]any{
			"username": username, "display_name": strings.ToUpper(username[:1]) + username[1:], "password": "member-password-123", "role": role,
		}, admin, ""); rec.Code != http.StatusCreated {
			t.Fatalf("create %s = %d: %s", username, rec.Code, rec.Body)
		}
		rec := doJSON(t, h, http.MethodPost, "/api/v1/auth/login", map[string]any{"username": username, "password": "member-password-123"}, nil, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("login %s = %d", username, rec.Code)
		}
		return rec.Result().Cookies()[0]
	}
	maya, otherAdmin := signIn("maya", "member"), signIn("sam", "admin")

	adminUser, err := db.GetUserByUsername(ctx, "robin")
	if err != nil {
		t.Fatalf("GetUserByUsername: %v", err)
	}
	if _, err := reqSvc.SaveConfig(ctx, adminUser, requests.RequestsConfig{
		Enabled: true,
		Radarr:  requests.ArrInstanceConfig{Enabled: true, URL: radarr.URL, APIKey: "k", QualityProfileID: 1, RootFolder: "/movies"},
	}, ""); err != nil {
		t.Fatalf("SaveConfig: %v", err)
	}

	ask := func(c *http.Cookie) (int, MediaRequestDTO, string) {
		t.Helper()
		rec := doJSON(t, h, http.MethodPost, "/api/v1/requests", map[string]any{"media_type": "movie", "tmdb_id": 603}, c, "")
		var dto MediaRequestDTO
		_ = json.Unmarshal(rec.Body.Bytes(), &dto)
		return rec.Code, dto, rec.Body.String()
	}
	code, first, body := ask(maya)
	if code != http.StatusCreated {
		t.Fatalf("request = %d: %s", code, body)
	}
	rec = doJSON(t, h, http.MethodPost, "/api/v1/admin/requests/"+first.ID+"/approve", map[string]any{}, admin, "")
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), radarrSecret) {
		t.Fatalf("approve = %d: %s; want the admin to see Radarr's error", rec.Code, rec.Body)
	}

	// Asking again answers as a request that worked does, with the same request.
	code, again, body := ask(maya)
	if code != http.StatusCreated || again.ID != first.ID {
		t.Fatalf("asking again = %d %s; want 201 and request %s", code, body, first.ID)
	}
	seen := []string{body}
	for _, path := range []string{"/api/v1/requests", "/api/v1/requests?group=open", "/api/v1/notifications"} {
		rec := doJSON(t, h, http.MethodGet, path, nil, maya, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("GET %s = %d: %s", path, rec.Code, rec.Body)
		}
		seen = append(seen, rec.Body.String())
	}
	for _, b := range seen {
		if strings.Contains(b, radarrSecret) || strings.Contains(strings.ToLower(b), "radarr") {
			t.Errorf("maya was sent: %s", b)
		}
	}

	inbox := func(c *http.Cookie) []UserNotificationDTO {
		t.Helper()
		rec := doJSON(t, h, http.MethodGet, "/api/v1/notifications", nil, c, "")
		var out struct {
			Notifications []UserNotificationDTO `json:"notifications"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return out.Notifications
	}
	if got := inbox(maya); len(got) != 1 || got[0].Title != "Request approved: The Matrix (1999)" ||
		got[0].Body != "It couldn't be sent for download yet, and the admin has been told." {
		t.Errorf("maya's inbox = %+v", got)
	}
	var failures int
	for _, n := range inbox(otherAdmin) {
		if n.Title == "Couldn't send to Radarr: The Matrix (1999)" && strings.Contains(n.Body, radarrSecret) {
			failures++
		}
	}
	if failures != 1 {
		t.Errorf("the other admin was told %d times, want once: %+v", failures, inbox(otherAdmin))
	}

	// A notification stored before this rule is cleaned up as it is read, for members only.
	mayaUser, _ := db.GetUserByUsername(ctx, "maya")
	for _, id := range []string{mayaUser.ID, adminUser.ID} {
		if _, err := db.CreateUserNotification(ctx, store.UserNotification{
			UserID: id, Kind: "request.approved", Title: "Request Approved: Old",
			Body: `Request for "Old" was approved, but dispatch to radarr failed: ` + radarrSecret,
		}); err != nil {
			t.Fatalf("CreateUserNotification: %v", err)
		}
	}
	for _, n := range inbox(maya) {
		if strings.Contains(n.Body, radarrSecret) {
			t.Errorf("maya's older notification still says %q", n.Body)
		}
	}
	if n := inbox(admin)[0]; !strings.Contains(n.Body, radarrSecret) {
		t.Errorf("the admin's older notification lost its details: %q", n.Body)
	}

	// TMDB going away tells no one its address or key.
	tmdbDown.Store(true)
	rec = doJSON(t, h, http.MethodGet, "/api/v1/requests/discover", nil, maya, "")
	if rec.Code != http.StatusInternalServerError || strings.Contains(rec.Body.String(), "tmdb-secret-key") || strings.Contains(rec.Body.String(), tmdbSrv.URL) {
		t.Errorf("discover with TMDB down = %d: %s", rec.Code, rec.Body)
	}
}

func TestRequestNotesForMembers(t *testing.T) {
	for status, want := range map[string]string{
		store.RequestStatusDeclined:  "Not this one",
		store.RequestStatusFailed:    "Unable to process request — please contact your server administrator",
		store.RequestStatusApproved:  "",
		store.RequestStatusAvailable: "",
	} {
		r := requests.ListedRequest{}
		r.Status, r.StatusNote, r.ExternalService, r.ExternalID = status, "Not this one", "radarr", 5
		if got := toMediaRequestDTO(r, false); got.StatusNote != want || got.ExternalService != "" || got.ExternalID != 0 {
			t.Errorf("%s: member sees note %q, service %q, id %d; want note %q", status, got.StatusNote, got.ExternalService, got.ExternalID, want)
		}
		if got := toMediaRequestDTO(r, true); got.StatusNote != "Not this one" || got.ExternalService != "radarr" {
			t.Errorf("%s: admin sees note %q, service %q", status, got.StatusNote, got.ExternalService)
		}
	}
}
