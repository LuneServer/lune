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
	"github.com/LuneServer/lune/internal/events"
	"github.com/LuneServer/lune/internal/store"
)

func TestUserNotificationsEndpointsAndIsolation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	hub := events.NewHub(ctx)
	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeDev},
		Store:     db,
		Auth:      auth.NewService(db, nil),
		Events:    hub,
		StartedAt: time.Now(),
	})

	// Setup admin.
	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{
		"username": "admin",
		"password": "admin-password-123",
	}, nil, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("setup = %d", rec.Code)
	}
	adminCookie := rec.Result().Cookies()[0]
	var setupResp struct {
		User UserDTO `json:"user"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &setupResp)

	// Create member and sign in.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/admin/users", map[string]any{
		"username":     "alex",
		"display_name": "Alex",
		"password":     "member-password-123",
		"role":         "member",
	}, adminCookie, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create member = %d: %s", rec.Code, rec.Body.String())
	}
	var memberUser UserDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &memberUser)

	rec = doJSON(t, h, http.MethodPost, "/api/v1/auth/login", map[string]any{
		"username": "alex",
		"password": "member-password-123",
	}, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("login member = %d", rec.Code)
	}
	memberCookie := rec.Result().Cookies()[0]

	// Subscribe to Alex's SSE events before pushing a notification.
	sub := hub.Subscribe(memberUser.ID)
	defer sub.Close()

	// Push an inbox notification for Alex.
	pushUserNotification(ctx, db, hub, store.UserNotification{
		UserID:     memberUser.ID,
		Kind:       "request.available",
		Title:      "Now Available: Dune (2021)",
		Body:       "Ready to watch",
		Severity:   "success",
		ActionPath: "/requests",
	})

	select {
	case ev := <-sub.Events():
		if ev.Type != events.TypeUserNotifications {
			t.Fatalf("unexpected SSE event type: %q", ev.Type)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for user.notifications SSE event")
	}

	// Alex lists notifications -> sees 1 unread item.
	rec = doJSON(t, h, http.MethodGet, "/api/v1/notifications", nil, memberCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/v1/notifications = %d: %s", rec.Code, rec.Body.String())
	}
	var listResp struct {
		Notifications []UserNotificationDTO `json:"notifications"`
		UnreadCount   int                   `json:"unread_count"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &listResp)
	if len(listResp.Notifications) != 1 || listResp.UnreadCount != 1 {
		t.Fatalf("unexpected list response: %+v", listResp)
	}
	notifID := listResp.Notifications[0].ID

	// Admin cannot read, mark read, or delete Alex's notification.
	rec = doJSON(t, h, http.MethodGet, "/api/v1/notifications", nil, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("admin GET /api/v1/notifications = %d", rec.Code)
	}
	var adminList struct {
		Notifications []UserNotificationDTO `json:"notifications"`
		UnreadCount   int                   `json:"unread_count"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &adminList)
	if len(adminList.Notifications) != 0 || adminList.UnreadCount != 0 {
		t.Fatalf("admin should not see member notifications: %+v", adminList)
	}
	rec = doJSON(t, h, http.MethodPost, "/api/v1/notifications/"+notifID+"/read", nil, adminCookie, "")
	if rec.Code != http.StatusNotFound {
		t.Fatalf("admin marking member notification read = %d, want 404", rec.Code)
	}
	rec = doJSON(t, h, http.MethodDelete, "/api/v1/notifications/"+notifID, nil, adminCookie, "")
	if rec.Code != http.StatusNotFound {
		t.Fatalf("admin deleting member notification = %d, want 404", rec.Code)
	}

	// Alex marks it read -> unread_count drops to 0.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/notifications/"+notifID+"/read", nil, memberCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("mark read = %d: %s", rec.Code, rec.Body.String())
	}
	var unreadResp struct {
		UnreadCount int `json:"unread_count"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &unreadResp)
	if unreadResp.UnreadCount != 0 {
		t.Fatalf("expected unread_count=0, got %d", unreadResp.UnreadCount)
	}

	// Manual IP ban triggers an admin in-app notification.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/admin/security/bans", map[string]any{
		"ip":               "203.0.113.77",
		"reason":           "suspicious scanning",
		"duration_minutes": 30,
	}, adminCookie, "")
	if rec.Code != http.StatusCreated && rec.Code != http.StatusOK {
		t.Fatalf("manual ban = %d: %s", rec.Code, rec.Body.String())
	}

	rec = doJSON(t, h, http.MethodGet, "/api/v1/notifications", nil, adminCookie, "")
	_ = json.Unmarshal(rec.Body.Bytes(), &adminList)
	if len(adminList.Notifications) != 1 || adminList.Notifications[0].Kind != "security.ip_banned" {
		t.Fatalf("expected admin IP ban notification, got %+v", adminList)
	}

	// Admin mark-all-read + clear read.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/notifications/read-all", nil, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("read-all = %d", rec.Code)
	}
	rec = doJSON(t, h, http.MethodDelete, "/api/v1/notifications", nil, adminCookie, "")
	if rec.Code != http.StatusNoContent {
		t.Fatalf("clear read = %d", rec.Code)
	}
	rec = doJSON(t, h, http.MethodGet, "/api/v1/notifications", nil, adminCookie, "")
	_ = json.Unmarshal(rec.Body.Bytes(), &adminList)
	if len(adminList.Notifications) != 0 {
		t.Fatalf("expected 0 notifications after clear, got %d", len(adminList.Notifications))
	}

	// Scoped API keys cannot access personal /api/v1/notifications endpoints.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/admin/api-keys", map[string]any{
		"name":   "Ops",
		"scopes": []string{auth.ScopeAdminRead},
	}, adminCookie, "")
	var keyResp struct {
		Key string `json:"key"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &keyResp)
	rec = doAPIKeyRequest(t, h, http.MethodGet, "/api/v1/notifications", "X-Api-Key", keyResp.Key, nil, nil)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("API key GET /api/v1/notifications = %d, want 403", rec.Code)
	}

	// Disabling notifications_enabled suppresses new inbox entries for that user,
	// and omitting notifications_enabled in a later PATCH preserves false.
	rec = doJSON(t, h, http.MethodPatch, "/api/v1/users/me", map[string]any{
		"preferences": map[string]any{
			"autoplay_next":         true,
			"subtitles_enabled":     false,
			"notifications_enabled": false,
		},
	}, memberCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("PATCH notifications_enabled=false = %d: %s", rec.Code, rec.Body.String())
	}

	// Subsequent PATCH omitting notifications_enabled must keep it false.
	rec = doJSON(t, h, http.MethodPatch, "/api/v1/users/me", map[string]any{
		"preferences": map[string]any{
			"autoplay_next":     true,
			"subtitles_enabled": false,
		},
	}, memberCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("PATCH without notifications_enabled = %d: %s", rec.Code, rec.Body.String())
	}
	var updatedMe UserDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &updatedMe)
	if updatedMe.Preferences.IsNotificationsEnabled() {
		t.Fatalf("expected notifications_enabled to stay false after PATCH omitting it")
	}

	pushUserNotification(ctx, db, hub, store.UserNotification{
		UserID:   memberUser.ID,
		Kind:     "request.approved",
		Title:    "Should be suppressed",
		Severity: "info",
	})
	rec = doJSON(t, h, http.MethodGet, "/api/v1/notifications", nil, memberCookie, "")
	_ = json.Unmarshal(rec.Body.Bytes(), &listResp)
	if len(listResp.Notifications) != 1 {
		t.Fatalf("expected suppressed notification not added (still 1 existing), got %d", len(listResp.Notifications))
	}
}
