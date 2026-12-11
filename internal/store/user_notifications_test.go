package store

import (
	"context"
	"fmt"
	"path/filepath"
	"testing"
)

func TestUserNotificationsCRUDIsolationAndCap(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer st.Close()

	admin := User{ID: "u-admin", Username: "admin", DisplayName: "Admin", PasswordHash: "h", Role: "admin", AllLibraries: true}
	member := User{ID: "u-member", Username: "alex", DisplayName: "Alex", PasswordHash: "h", Role: "member", AllLibraries: true}
	if err := st.CreateInitialAdmin(ctx, admin); err != nil {
		t.Fatalf("CreateInitialAdmin: %v", err)
	}
	if err := st.CreateUser(ctx, member); err != nil {
		t.Fatalf("CreateUser: %v", err)
	}

	// Sanitization: external URLs and protocol-relative paths must be stripped.
	n1, err := st.CreateUserNotification(ctx, UserNotification{
		UserID:     member.ID,
		Kind:       "request.approved",
		Title:      "Request Approved: Dune",
		Body:       "Approved",
		Severity:   "success",
		ActionPath: "https://evil.example.com/phish",
	})
	if err != nil {
		t.Fatalf("CreateUserNotification: %v", err)
	}
	if n1.ActionPath != "" {
		t.Fatalf("expected external action_path stripped, got %q", n1.ActionPath)
	}

	n2, err := st.CreateUserNotification(ctx, UserNotification{
		UserID:     member.ID,
		Kind:       "request.available",
		Title:      "Now Available: Dune",
		Body:       "Ready to watch",
		Severity:   "success",
		ActionPath: "/requests",
	})
	if err != nil {
		t.Fatalf("CreateUserNotification 2: %v", err)
	}
	if n2.ActionPath != "/requests" {
		t.Fatalf("expected /requests action_path, got %q", n2.ActionPath)
	}

	// Cross-user isolation: admin cannot mark or delete member's notification.
	if err := st.MarkUserNotificationRead(ctx, admin.ID, n1.ID); err != ErrNotFound {
		t.Fatalf("cross-user MarkRead = %v, want ErrNotFound", err)
	}
	if err := st.DeleteUserNotification(ctx, admin.ID, n1.ID); err != ErrNotFound {
		t.Fatalf("cross-user Delete = %v, want ErrNotFound", err)
	}

	items, unread, err := st.ListUserNotifications(ctx, member.ID, 30)
	if err != nil || len(items) != 2 || unread != 2 {
		t.Fatalf("ListUserNotifications = (%d, unread=%d, err=%v)", len(items), unread, err)
	}

	if err := st.MarkUserNotificationRead(ctx, member.ID, n1.ID); err != nil {
		t.Fatalf("MarkUserNotificationRead: %v", err)
	}
	if cnt, err := st.CountUnreadUserNotifications(ctx, member.ID); err != nil || cnt != 1 {
		t.Fatalf("CountUnread = (%d, %v), want 1", cnt, err)
	}

	// Clear read only removes n1, keeps unread n2.
	cleared, err := st.ClearUserNotifications(ctx, member.ID, false)
	if err != nil || cleared != 1 {
		t.Fatalf("ClearUserNotifications(read only) = (%d, %v), want 1", cleared, err)
	}

	// Cap test: inserting 60 items for admin retains only maxUserNotificationsPerUser (50).
	for i := 0; i < 60; i++ {
		if _, err := st.CreateUserNotification(ctx, UserNotification{
			UserID: admin.ID,
			Kind:   "test",
			Title:  fmt.Sprintf("Item %d", i),
		}); err != nil {
			t.Fatalf("insert %d: %v", i, err)
		}
	}
	adminItems, adminUnread, err := st.ListUserNotifications(ctx, admin.ID, 50)
	if err != nil {
		t.Fatalf("ListUserNotifications admin: %v", err)
	}
	if len(adminItems) != maxUserNotificationsPerUser || adminUnread != maxUserNotificationsPerUser {
		t.Fatalf("expected capped %d items, got len=%d unread=%d", maxUserNotificationsPerUser, len(adminItems), adminUnread)
	}
}
