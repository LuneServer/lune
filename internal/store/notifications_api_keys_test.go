package store

import (
	"context"
	"path/filepath"
	"testing"
	"time"
)

func TestNotificationChannelsCRUD(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer st.Close()

	ch := NotificationChannel{
		ID:         "ch-1",
		Name:       "Ops Discord",
		Provider:   "discord",
		Enabled:    true,
		Events:     []string{"request.submitted", "media.added"},
		ConfigJSON: `{"webhook_url":"https://discord.com/api/webhooks/1/abc"}`,
	}
	if err := st.CreateNotificationChannel(ctx, ch); err != nil {
		t.Fatalf("CreateNotificationChannel: %v", err)
	}

	got, err := st.GetNotificationChannel(ctx, "ch-1")
	if err != nil {
		t.Fatalf("GetNotificationChannel: %v", err)
	}
	if got.Name != "Ops Discord" || got.Provider != "discord" || !got.Enabled || len(got.Events) != 2 {
		t.Fatalf("unexpected channel: %+v", got)
	}

	sentAt := time.Now().UTC().Truncate(time.Millisecond)
	if err := st.RecordNotificationDelivery(ctx, "ch-1", "test", sentAt, ""); err != nil {
		t.Fatalf("RecordNotificationDelivery: %v", err)
	}
	got, err = st.GetNotificationChannel(ctx, "ch-1")
	if err != nil {
		t.Fatalf("GetNotificationChannel after delivery: %v", err)
	}
	if got.LastEvent != "test" || got.LastSentAt == nil || got.LastError != "" {
		t.Fatalf("unexpected delivery metadata: %+v", got)
	}

	got.Enabled = false
	got.Name = "Ops Discord (Paused)"
	if err := st.UpdateNotificationChannel(ctx, got); err != nil {
		t.Fatalf("UpdateNotificationChannel: %v", err)
	}

	enabled, err := st.ListEnabledNotificationChannels(ctx)
	if err != nil {
		t.Fatalf("ListEnabledNotificationChannels: %v", err)
	}
	if len(enabled) != 0 {
		t.Fatalf("expected 0 enabled channels, got %d", len(enabled))
	}

	all, err := st.ListNotificationChannels(ctx)
	if err != nil {
		t.Fatalf("ListNotificationChannels: %v", err)
	}
	if len(all) != 1 || all[0].Name != "Ops Discord (Paused)" {
		t.Fatalf("unexpected channel list: %+v", all)
	}

	if err := st.DeleteNotificationChannel(ctx, "ch-1"); err != nil {
		t.Fatalf("DeleteNotificationChannel: %v", err)
	}
	if _, err := st.GetNotificationChannel(ctx, "ch-1"); err != ErrNotFound {
		t.Fatalf("expected ErrNotFound after delete, got %v", err)
	}
}

func TestAPIKeysCRUD(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer st.Close()

	admin := User{
		ID:           "admin-1",
		Username:     "admin",
		DisplayName:  "Admin",
		PasswordHash: "hash",
		Role:         "admin",
		AllLibraries: true,
	}
	if err := st.CreateInitialAdmin(ctx, admin); err != nil {
		t.Fatalf("CreateInitialAdmin: %v", err)
	}

	exp := time.Now().UTC().Add(24 * time.Hour)
	key := APIKey{
		ID:        "key-1",
		Name:      "Sonarr",
		KeyPrefix: "lune_k_abcdef",
		KeyHash:   "deadbeef",
		Scopes:    []string{"library:scan", "library:read"},
		CreatedBy: admin.ID,
		ExpiresAt: &exp,
	}
	if err := st.CreateAPIKey(ctx, key); err != nil {
		t.Fatalf("CreateAPIKey: %v", err)
	}

	got, err := st.GetAPIKeyByHash(ctx, "deadbeef")
	if err != nil {
		t.Fatalf("GetAPIKeyByHash: %v", err)
	}
	if got.Name != "Sonarr" || !got.HasScope("library:scan") || got.HasScope("admin:read") {
		t.Fatalf("unexpected api key: %+v", got)
	}
	if !got.IsActive(time.Now().UTC()) {
		t.Fatalf("expected key to be active")
	}

	now := time.Now().UTC()
	if err := st.TouchAPIKeyUsage(ctx, "key-1", "10.0.0.5", now); err != nil {
		t.Fatalf("TouchAPIKeyUsage: %v", err)
	}
	got, err = st.GetAPIKey(ctx, "key-1")
	if err != nil {
		t.Fatalf("GetAPIKey: %v", err)
	}
	if got.LastUsedIP != "10.0.0.5" || got.LastUsedAt == nil {
		t.Fatalf("expected usage updated, got %+v", got)
	}

	if err := st.RevokeAPIKey(ctx, "key-1"); err != nil {
		t.Fatalf("RevokeAPIKey: %v", err)
	}
	got, err = st.GetAPIKey(ctx, "key-1")
	if err != nil {
		t.Fatalf("GetAPIKey after revoke: %v", err)
	}
	if got.IsActive(time.Now().UTC()) {
		t.Fatalf("expected revoked key to be inactive")
	}

	cleared, err := st.ClearInactiveAPIKeys(ctx, time.Now().UTC())
	if err != nil {
		t.Fatalf("ClearInactiveAPIKeys: %v", err)
	}
	if cleared != 1 {
		t.Fatalf("expected 1 cleared key, got %d", cleared)
	}
}
