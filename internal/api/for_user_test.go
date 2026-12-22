package api

import (
	"context"
	"encoding/json"
	"net/http"
	"path/filepath"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/library"
	"github.com/LuneServer/lune/internal/store"
)

// A page that read one profile must not save onto another that was switched to since.
func TestSavesMeantForAnotherProfileAreRefused(t *testing.T) {
	db, err := store.Open(context.Background(), filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	h := NewHandler(Dependencies{
		Config: config.Config{EdgeMode: config.EdgeModeDev}, Store: db, Auth: auth.NewService(db, nil),
		Library: library.NewService(db, stubProber{}, nil), StartedAt: time.Now(),
	})
	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{"username": "robin", "password": "orbit-secret-99"}, nil, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("setup = %d %s", rec.Code, rec.Body.String())
	}
	cookie := rec.Result().Cookies()[0]
	type profile struct {
		ID          string `json:"id"`
		DisplayName string `json:"display_name"`
	}
	me := func() (p profile) {
		_ = json.Unmarshal(doJSON(t, h, http.MethodGet, "/api/v1/users/me", nil, cookie, "").Body.Bytes(), &p)
		return p
	}
	before := me()

	for _, c := range []struct {
		name, forUser string
		want          int
	}{
		{"Someone else", "another-user", http.StatusConflict},
		{"Robin", before.ID, http.StatusOK},
		{"Older app", "", http.StatusOK},
	} {
		body := map[string]any{"display_name": c.name}
		if c.forUser != "" {
			body["for_user_id"] = c.forUser
		}
		was := me().DisplayName
		if rec := doJSON(t, h, http.MethodPatch, "/api/v1/users/me", body, cookie, ""); rec.Code != c.want {
			t.Fatalf("%s = %d %s", c.name, rec.Code, rec.Body.String())
		}
		want := c.name
		if c.want != http.StatusOK {
			want = was
		}
		if got := me().DisplayName; got != want {
			t.Fatalf("%s: name is now %q, want %q", c.name, got, want)
		}
	}
}
