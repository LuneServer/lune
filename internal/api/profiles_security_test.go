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
	"github.com/LuneServer/lune/internal/stream"
)

func TestProfileSwitchOwnerApprovalPINChangeAndImporterLimits(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	authSvc := auth.NewService(db, nil)
	streamSvc, err := stream.NewService(ctx, db, dataDir, nil)
	if err != nil {
		t.Fatalf("stream.NewService: %v", err)
	}
	defer streamSvc.Shutdown()
	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeLocal, DataDir: dataDir},
		Store:     db,
		Auth:      authSvc,
		Library:   library.NewService(db, nil, nil),
		Stream:    streamSvc,
		StartedAt: time.Now(),
	})

	setupRec := doReq(h, http.MethodPost, "/api/v1/setup", `{"username":"owner","display_name":"Owner","password":"owner-password-123"}`, nil, "")
	if setupRec.Code != http.StatusCreated {
		t.Fatalf("setup status=%d body=%s", setupRec.Code, setupRec.Body.String())
	}
	var ownerAuth struct {
		User UserDTO `json:"user"`
	}
	_ = json.Unmarshal(setupRec.Body.Bytes(), &ownerAuth)
	ownerID := ownerAuth.User.ID
	ownerCookie := findCookie(setupRec, sessionCookieName)

	createProfile := func(body string) ProfileSummaryDTO {
		t.Helper()
		rec := doReq(h, http.MethodPost, "/api/v1/profiles", body, ownerCookie, "")
		if rec.Code != http.StatusCreated {
			t.Fatalf("create profile status=%d body=%s", rec.Code, rec.Body.String())
		}
		var p ProfileSummaryDTO
		_ = json.Unmarshal(rec.Body.Bytes(), &p)
		return p
	}
	kid := createProfile(`{"display_name":"Kid","is_kids":true}`)
	teen := createProfile(`{"display_name":"Teen","max_content_rating":"PG-13"}`)
	sibling := createProfile(`{"display_name":"Sibling","is_kids":true,"max_content_rating":"G"}`)

	switchTo := func(cookie *http.Cookie, body string) (int, http.Header, *http.Cookie) {
		t.Helper()
		rec := doReq(h, http.MethodPost, "/api/v1/profiles/switch", body, cookie, "")
		return rec.Code, rec.Header(), findCookie(rec, sessionCookieName)
	}

	// Owner -> Kid needs nothing (the owner manages every profile).
	code, _, kidCookie := switchTo(ownerCookie, `{"profile_id":"`+kid.ID+`"}`)
	if code != http.StatusOK {
		t.Fatalf("owner -> kid: status=%d", code)
	}

	// The list tells the Kid what each switch needs.
	listRec := doReq(h, http.MethodGet, "/api/v1/profiles", "", kidCookie, "")
	var list struct {
		Profiles []ProfileSummaryDTO `json:"profiles"`
	}
	_ = json.Unmarshal(listRec.Body.Bytes(), &list)
	wantReq := map[string]string{ownerID: "owner_password", teen.ID: "owner_password", sibling.ID: "", kid.ID: ""}
	for _, p := range list.Profiles {
		if want, ok := wantReq[p.ID]; ok && p.SwitchRequires != want {
			t.Fatalf("switch_requires for %s = %q, want %q", p.DisplayName, p.SwitchRequires, want)
		}
	}

	// Kid -> Owner and Kid -> Teen (fewer restrictions, no PIN) need the owner's password.
	for _, target := range []string{ownerID, teen.ID} {
		code, hdr, _ := switchTo(kidCookie, `{"profile_id":"`+target+`"}`)
		if code != http.StatusUnauthorized || hdr.Get("X-Lune-Owner-Auth-Required") != "password" {
			t.Fatalf("kid -> %s without owner password: status=%d headers=%v", target, code, hdr)
		}
		if code, hdr, _ := switchTo(kidCookie, `{"profile_id":"`+target+`","password":"wrong-password"}`); code != http.StatusUnauthorized || hdr.Get("X-Lune-Profile-Auth-Error") != "invalid_owner_password" {
			t.Fatalf("kid -> %s with wrong owner password: status=%d headers=%v", target, code, hdr)
		}
	}

	// Kid -> Sibling (at least as restricted) needs nothing.
	code, _, siblingCookie := switchTo(kidCookie, `{"profile_id":"`+sibling.ID+`"}`)
	if code != http.StatusOK {
		t.Fatalf("kid -> sibling: status=%d", code)
	}
	code, _, ownerCookie = switchTo(siblingCookie, `{"profile_id":"`+ownerID+`","password":"owner-password-123"}`)
	if code != http.StatusOK {
		t.Fatalf("sibling -> owner with owner password: status=%d", code)
	}

	// Once the owner sets a PIN, the owner's PIN (sent as pin) approves instead.
	if rec := doReq(h, http.MethodPut, "/api/v1/users/me/pin", `{"pin":"2468"}`, ownerCookie, ""); rec.Code != http.StatusOK {
		t.Fatalf("owner set first PIN: status=%d body=%s", rec.Code, rec.Body.String())
	}
	code, _, kidCookie = switchTo(ownerCookie, `{"profile_id":"`+kid.ID+`"}`)
	if code != http.StatusOK {
		t.Fatalf("owner -> kid: status=%d", code)
	}
	code, hdr, _ := switchTo(kidCookie, `{"profile_id":"`+teen.ID+`"}`)
	if code != http.StatusUnauthorized || hdr.Get("X-Lune-Owner-Auth-Required") != "pin" || hdr.Get("X-Lune-PIN-Required") != "true" {
		t.Fatalf("kid -> teen without owner PIN: status=%d headers=%v", code, hdr)
	}
	code, _, teenCookie := switchTo(kidCookie, `{"profile_id":"`+teen.ID+`","pin":"2468"}`)
	if code != http.StatusOK {
		t.Fatalf("kid -> teen with owner PIN: status=%d", code)
	}

	// Changing or clearing an existing PIN needs the current PIN or the password.
	code, _, ownerCookie = switchTo(teenCookie, `{"profile_id":"`+ownerID+`","pin":"2468"}`)
	if code != http.StatusOK {
		t.Fatalf("teen -> owner with PIN: status=%d", code)
	}
	if rec := doReq(h, http.MethodPut, "/api/v1/users/me/pin", `{"pin":""}`, ownerCookie, ""); rec.Code != http.StatusUnauthorized || rec.Header().Get("X-Lune-PIN-Required") != "true" {
		t.Fatalf("clear PIN without proof: status=%d headers=%v", rec.Code, rec.Header())
	}
	if rec := doReq(h, http.MethodPut, "/api/v1/users/me/pin", `{"pin":"1357","current_pin":"0000"}`, ownerCookie, ""); rec.Code != http.StatusUnauthorized || rec.Header().Get("X-Lune-Profile-Auth-Error") != "invalid_pin" {
		t.Fatalf("change PIN with wrong current PIN: status=%d headers=%v", rec.Code, rec.Header())
	}
	if rec := doReq(h, http.MethodPut, "/api/v1/users/me/pin", `{"pin":"1357","current_password":"nope-nope-nope"}`, ownerCookie, ""); rec.Code != http.StatusUnauthorized || rec.Header().Get("X-Lune-Profile-Auth-Error") != "invalid_current_password" {
		t.Fatalf("change PIN with wrong current password: status=%d headers=%v", rec.Code, rec.Header())
	}
	if rec := doReq(h, http.MethodPut, "/api/v1/users/me/pin", `{"pin":"1357","current_pin":"2468"}`, ownerCookie, ""); rec.Code != http.StatusOK {
		t.Fatalf("change PIN with current PIN: status=%d body=%s", rec.Code, rec.Body.String())
	}
	if rec := doReq(h, http.MethodPut, "/api/v1/users/me/pin", `{"pin":"","current_password":"owner-password-123"}`, ownerCookie, ""); rec.Code != http.StatusOK {
		t.Fatalf("clear PIN with password: status=%d body=%s", rec.Code, rec.Body.String())
	}

	// Managed profiles can never be made administrators or given a password.
	if rec := doReq(h, http.MethodPatch, "/api/v1/admin/users/"+teen.ID, `{"role":"admin"}`, ownerCookie, ""); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("promote managed profile to admin: expected 422, got %d body=%s", rec.Code, rec.Body.String())
	}
	if rec := doReq(h, http.MethodPatch, "/api/v1/admin/users/"+teen.ID, `{"password":"teen-password-123"}`, ownerCookie, ""); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("set managed profile password: expected 422, got %d body=%s", rec.Code, rec.Body.String())
	}

	// Managed and Kids profiles cannot make the server contact other hosts; JSON import still works.
	code, _, kidCookie = switchTo(ownerCookie, `{"profile_id":"`+kid.ID+`"}`)
	if code != http.StatusOK {
		t.Fatalf("owner -> kid: status=%d", code)
	}
	if rec := doReq(h, http.MethodPost, "/api/v1/users/me/import/test", `{"source":"plex","server_url":"http://192.168.1.10:32400","token":"x"}`, kidCookie, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("kid import test: expected 403, got %d", rec.Code)
	}
	if rec := doReq(h, http.MethodPost, "/api/v1/users/me/import/watch-state", `{"source":"plex","server_url":"http://192.168.1.10:32400","token":"x"}`, kidCookie, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("kid server import: expected 403, got %d", rec.Code)
	}
	if rec := doReq(h, http.MethodPost, "/api/v1/users/me/import/watch-state", `{"source":"json","dry_run":true,"data":{"version":1,"exported_at":"2026-12-01T00:00:00Z","items":[]}}`, kidCookie, ""); rec.Code != http.StatusOK {
		t.Fatalf("kid json import: expected 200, got %d body=%s", rec.Code, rec.Body.String())
	}
}
