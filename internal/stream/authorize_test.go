package stream

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/store"
)

// streamDirect serves a direct-play token and returns the status code.
func streamDirect(svc *Service, token string) int {
	rec := httptest.NewRecorder()
	svc.ServeDirect(rec, httptest.NewRequest(http.MethodGet, "/stream/direct/"+token, nil), token)
	return rec.Code
}

func TestStreamStopsWhenSignedInSessionIsRevoked(t *testing.T) {
	svc, db, user, item, _ := setupStreamHardeningTest(t)
	ctx := context.Background()
	now := time.Now().UTC()
	sess := store.Session{
		ID: "web-session-1", UserID: user.ID, TokenHash: "token-hash-1",
		ClientKind: "web", ClientName: "Lune Web", ExpiresAt: now.Add(time.Hour),
	}
	if err := db.CreateSession(ctx, sess); err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	link, err := svc.CreateDirectLink(WithAuthSession(ctx, sess.ID), user, item.ID)
	if err != nil {
		t.Fatalf("CreateDirectLink: %v", err)
	}
	token := link.StreamURL[len("/stream/direct/"):]
	claims, err := VerifyToken(svc.secret, token, now)
	if err != nil || claims.AuthSessionID != sess.ID {
		t.Fatalf("token claims = %+v, err %v; want auth session %q", claims, err, sess.ID)
	}
	if code := streamDirect(svc, token); code != http.StatusOK {
		t.Fatalf("stream while signed in = %d, want 200", code)
	}

	if err := db.RevokeSession(ctx, sess.ID); err != nil {
		t.Fatalf("RevokeSession: %v", err)
	}
	// Within the recheck window the cached result still stands...
	if code := streamDirect(svc, token); code != http.StatusOK {
		t.Fatalf("stream inside recheck window = %d, want 200", code)
	}
	// ...and once it lapses the revoked session ends the stream with 410 (not a 401/403 that the
	// edge guard would count against the viewer's IP).
	svc.now = func() time.Time { return now.Add(streamAuthRecheck + time.Second) }
	if code := streamDirect(svc, token); code != http.StatusGone {
		t.Fatalf("stream after sign-out = %d, want 410", code)
	}
}

func TestStreamStopsWhenLibraryAccessIsRemoved(t *testing.T) {
	svc, db, user, item, _ := setupStreamHardeningTest(t)
	ctx := context.Background()
	now := time.Now().UTC()
	link, err := svc.CreateDirectLink(ctx, user, item.ID)
	if err != nil {
		t.Fatalf("CreateDirectLink: %v", err)
	}
	token := link.StreamURL[len("/stream/direct/"):]
	if code := streamDirect(svc, token); code != http.StatusOK {
		t.Fatalf("stream with access = %d, want 200", code)
	}
	noLibraries := false
	empty := []string{}
	if err := db.AdminUpdateUser(ctx, user.ID, store.AdminUserUpdate{AllLibraries: &noLibraries, LibraryIDs: &empty}); err != nil {
		t.Fatalf("AdminUpdateUser: %v", err)
	}
	svc.now = func() time.Time { return now.Add(streamAuthRecheck + time.Second) }
	if code := streamDirect(svc, token); code != http.StatusGone {
		t.Fatalf("stream after losing library access = %d, want 410", code)
	}
}
