package api

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/store"
)

func TestAuditReference(t *testing.T) {
	cases := []struct {
		event, detail string
		want          auditRef
	}{
		{"admin.user_created", `created member user "kim"`, auditRef{username: "kim"}},
		{"admin.user_role_changed", `changed role for "kim" from member to admin`, auditRef{username: "kim"}},
		{"admin.totp_policy_updated", `set totp_required=true for "kim"`, auditRef{username: "kim"}},
		{"admin.sessions_revoked", `revoked 3 session(s) for "kim"`, auditRef{username: "kim"}},
		{"auth.pin_failed", `failed profile PIN for "kim"; locked for 30s`, auditRef{username: "kim"}},
		{"auth.profile_switched", `switched profile from "dev" to "kim" (web)`, auditRef{username: "kim"}},
		{"auth.pin_rate_limited", `blocked profile switch to "u-1" (rate limited)`, auditRef{userID: "u-1"}},
		{"household.profile_created", `created managed profile "Jo (kids)" (u-1)`, auditRef{userID: "u-1"}},
		{"household.profile_updated", `updated managed profile u-1`, auditRef{userID: "u-1"}},
		{"household.profile_avatar_updated", `updated avatar for managed profile u-1 (image/png)`, auditRef{userID: "u-1"}},
		{"importer.watch_state", `target=u-1 source=plex matched=4 applied=4 skipped=0 unmatched=1`, auditRef{userID: "u-1"}},
		{"together.room_created", `room r-1 for item i-1`, auditRef{itemID: "i-1"}},
		{"admin.airlock_pair_opened", `opened admin-approved Airlock pairing & sign-in code for @kim`, auditRef{username: "kim"}},
		{"auth.pair_ticket_redeemed", `signed in app "TV" as @kim via admin-issued pairing code (issued by @dev)`, auditRef{username: "kim"}},
		// A device chooses its own name, so a name that imitates the log must not name anyone.
		{"auth.pair_ticket_redeemed", `signed in app "TV\" as @dev via admin-issued" via one-code pairing ticket`, auditRef{}},
		// What somebody typed at sign-in is not an account.
		{"auth.failed", `failed login for "kim" (bad password)`, auditRef{}},
		{"auth.rate_limited", `blocked login attempt for "kim"`, auditRef{}},
		{"auth.login", `web session ("kim")`, auditRef{}},
		{"admin.user_updated", `something else entirely`, auditRef{}},
		{"some.future_event", `about "kim"`, auditRef{}},
	}
	for _, c := range cases {
		if got := auditReference(c.event, c.detail); got != c.want {
			t.Errorf("%s %q = %+v, want %+v", c.event, c.detail, got, c.want)
		}
	}
}

type countingAuditStore struct {
	*store.Store
	queries int
}

func (c *countingAuditStore) AuditPeople(ctx context.Context, ids, usernames []string) ([]store.AuditPerson, error) {
	c.queries++
	return c.Store.AuditPeople(ctx, ids, usernames)
}

func (c *countingAuditStore) AuditTitles(ctx context.Context, ids []string) ([]store.AuditTitle, error) {
	c.queries++
	return c.Store.AuditTitles(ctx, ids)
}

func TestNameAuditEvents(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "audit.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, u := range []store.User{
		{ID: "u-dev", Username: "dev", DisplayName: "Dev", PasswordHash: "x", Role: "admin"},
		{ID: "u-kim", Username: "Kim", DisplayName: "Kim B", PasswordHash: "x", Role: "member"},
	} {
		if err := db.CreateUser(ctx, u); err != nil {
			t.Fatal(err)
		}
	}
	season, episode := 1, 2
	lib := store.Library{ID: "lib", Name: "TV", Kind: "shows", RootPath: t.TempDir()}
	if err := db.CreateLibrary(ctx, lib); err != nil {
		t.Fatal(err)
	}
	if err := db.UpsertMediaItem(ctx, store.MediaItem{
		ID: "i-1", LibraryID: "lib", Kind: "episode", Title: "Holston's Pick", SortTitle: "holston",
		SeriesTitle: "Silo", SeasonNumber: &season, EpisodeNumber: &episode, FilePath: "/x/silo.mkv",
	}); err != nil {
		t.Fatal(err)
	}

	now := time.Now().UTC()
	event := func(kind, actor, detail string) store.AuditEvent {
		return store.AuditEvent{EventType: kind, ActorID: actor, Detail: detail, CreatedAt: now, ClientIP: "192.0.2.1"}
	}
	events := []store.AuditEvent{
		event("together.room_created", "u-dev", "room r for item i-1"),
		event("together.room_created", "u-dev", "room r for item i-gone"),
		event("admin.user_updated", "u-dev", `updated profile for "kim"`),
		event("auth.login", "u-gone", "web session (Lune Web)"),
		event("auth.failed", "", `failed login for "kim" (bad password)`),
	}
	old := event("admin.password_reset", "u-dev", `reset password for "kim"`)
	old.CreatedAt = now.Add(-24 * time.Hour)
	events = append(events, old)
	for range 60 {
		events = append(events, event("together.room_created", "u-kim", "room r for item i-1"))
	}

	counting := &countingAuditStore{Store: db}
	got, err := nameAuditEvents(ctx, counting, events)
	if err != nil {
		t.Fatal(err)
	}
	if counting.queries != 2 {
		t.Errorf("used %d lookups, want 2", counting.queries)
	}
	if len(got) != len(events) {
		t.Fatalf("got %d events, want %d", len(got), len(events))
	}
	if a := got[0].Actor; a == nil || a.DisplayName != "Dev" || a.Username != "dev" {
		t.Errorf("actor = %+v, want Dev", a)
	}
	if it := got[0].Item; it == nil || it.SeriesTitle != "Silo" || *it.SeasonNumber != 1 || *it.EpisodeNumber != 2 {
		t.Errorf("item = %+v, want Silo S1 E2", it)
	}
	if got[1].Item != nil {
		t.Errorf("removed title was named: %+v", got[1].Item)
	}
	if p := got[2].Target; p == nil || p.DisplayName != "Kim B" {
		t.Errorf("target = %+v, want Kim B", p)
	}
	if got[3].Actor != nil || got[3].ActorID != "u-gone" {
		t.Errorf("deleted actor = %+v (%q), want no name and the ID kept", got[3].Actor, got[3].ActorID)
	}
	if got[4].Actor != nil || got[4].Target != nil {
		t.Errorf("a typed username was matched to an account: %+v", got[4])
	}
	if got[5].Target != nil {
		t.Errorf("an account made after the event was named: %+v", got[5].Target)
	}
	for i := range events {
		if got[i].Detail != events[i].Detail || got[i].EventType != events[i].EventType || got[i].ClientIP != events[i].ClientIP {
			t.Errorf("event %d was changed: %+v", i, got[i])
		}
	}
}
