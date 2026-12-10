package maintenance

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/store"
)

func TestService_BackupsRetentionAndValidation(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	if err := db.CreateUser(ctx, store.User{
		ID:           "u1",
		Username:     "admin",
		DisplayName:  "Admin",
		PasswordHash: "hash",
		Role:         "admin",
		AllLibraries: true,
	}); err != nil {
		t.Fatalf("CreateUser: %v", err)
	}

	svc := NewService(ctx, db, Options{DataDir: dataDir})

	// Configure retention = 2.
	cfg := DefaultConfig()
	cfg.BackupRetentionCount = 2
	if _, err := svc.UpdateConfig(ctx, cfg); err != nil {
		t.Fatalf("UpdateConfig: %v", err)
	}

	// Pre-create a pre-restore safety backup that must NOT be pruned by normal retention.
	backupsDir := filepath.Join(dataDir, store.BackupsDirName)
	if err := os.MkdirAll(backupsDir, 0o700); err != nil {
		t.Fatalf("MkdirAll: %v", err)
	}
	preRestoreName := "pre-restore-20250101-000000Z.db"
	if err := db.Backup(ctx, filepath.Join(backupsDir, preRestoreName)); err != nil {
		t.Fatalf("seed pre-restore: %v", err)
	}

	// Create 3 scheduled backups; retention=2 should keep newest 2 scheduled + 1 pre-restore.
	var created []BackupEntry
	for i := 0; i < 3; i++ {
		entry, err := svc.CreateBackup(ctx)
		if err != nil {
			t.Fatalf("CreateBackup #%d: %v", i+1, err)
		}
		if entry.Kind != BackupKindScheduled || entry.SizeBytes <= 0 {
			t.Fatalf("unexpected backup entry: %+v", entry)
		}
		created = append(created, entry)
	}

	list, err := svc.ListBackups()
	if err != nil {
		t.Fatalf("ListBackups: %v", err)
	}
	var schedCount, preCount int
	for _, b := range list.Backups {
		switch b.Kind {
		case BackupKindScheduled:
			schedCount++
		case BackupKindPreRestore:
			preCount++
		}
	}
	if schedCount != 2 {
		t.Fatalf("scheduled backup count = %d, want 2 (backups=%+v)", schedCount, list.Backups)
	}
	if preCount != 1 {
		t.Fatalf("pre-restore backup count = %d, want 1", preCount)
	}
	if list.TotalBytes <= 0 || list.RestartRequired || list.StagedRestore != nil {
		t.Fatalf("unexpected backup list summary: %+v", list)
	}

	// Verify TaskBackup runs via RunTask and populates RunReport backup fields.
	st, err := svc.RunTask(ctx, TaskBackup)
	if err != nil {
		t.Fatalf("RunTask(backup): %v", err)
	}
	if st.LastRun == nil || !st.LastRun.DatabaseBackedUp || st.LastRun.BackupFile == "" || st.LastRun.BackupsPruned != 1 || st.LastRun.BackupsBytes <= 0 {
		t.Fatalf("unexpected RunTask(backup) report: %+v", st.LastRun)
	}

	// Verify path traversal / unsafe names are rejected everywhere.
	for _, badName := range []string{
		"",
		".",
		"..",
		"../lune.db",
		"sub/lune-backup-20260101-000000Z.db",
		`..\lune.db`,
		"pending-restore.db",
		"pending-restore.json",
		"lune-backup-20260101-000000Z.db.bak",
		"arbitrary.db",
	} {
		if _, err := svc.BackupFilePath(badName); !errors.Is(err, ErrInvalidBackupName) {
			t.Fatalf("BackupFilePath(%q) = %v, want ErrInvalidBackupName", badName, err)
		}
		if err := svc.DeleteBackup(badName); !errors.Is(err, ErrInvalidBackupName) {
			t.Fatalf("DeleteBackup(%q) = %v, want ErrInvalidBackupName", badName, err)
		}
		if _, err := svc.StageRestoreFromBackup(ctx, badName); !errors.Is(err, ErrInvalidBackupName) {
			t.Fatalf("StageRestoreFromBackup(%q) = %v, want ErrInvalidBackupName", badName, err)
		}
	}

	// Verify missing valid-format filename returns ErrBackupNotFound.
	if _, err := svc.BackupFilePath("lune-backup-19990101-000000Z.db"); !errors.Is(err, ErrBackupNotFound) {
		t.Fatalf("expected ErrBackupNotFound, got %v", err)
	}

	// Stage restore from an existing backup, then delete the source backup (staged copy must stay independent).
	latestName := st.LastRun.BackupFile
	staged, err := svc.StageRestoreFromBackup(ctx, latestName)
	if err != nil {
		t.Fatalf("StageRestoreFromBackup: %v", err)
	}
	if staged.SourceName != latestName || staged.Metadata.UserCount != 1 || staged.SizeBytes <= 0 {
		t.Fatalf("unexpected staged info: %+v", staged)
	}
	if !svc.Status().RestartRequired || svc.Status().StagedRestore == nil {
		t.Fatalf("expected Status().RestartRequired=true after staging")
	}
	if err := svc.DeleteBackup(latestName); err != nil {
		t.Fatalf("DeleteBackup(latest): %v", err)
	}
	// Staged restore should still exist and be listed.
	afterDel, err := svc.ListBackups()
	if err != nil {
		t.Fatalf("ListBackups after delete: %v", err)
	}
	if !afterDel.RestartRequired || afterDel.StagedRestore == nil || afterDel.StagedRestore.SourceName != latestName {
		t.Fatalf("staged restore should remain intact after deleting source backup: %+v", afterDel)
	}

	// Cancel staged restore clears pending-restore.db and Status().RestartRequired.
	if err := svc.CancelStagedRestore(); err != nil {
		t.Fatalf("CancelStagedRestore: %v", err)
	}
	if svc.Status().RestartRequired || svc.Status().StagedRestore != nil {
		t.Fatalf("expected RestartRequired=false after cancel")
	}
}

func TestService_StageRestoreFromUpload_SizeAndValidation(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	svc := NewService(ctx, db, Options{DataDir: dataDir})

	// 1. Oversized upload rejected with ErrBackupTooLarge.
	if _, err := svc.StageRestoreFromUpload(ctx, bytes.NewReader(make([]byte, 1024)), "big.db", 512); !errors.Is(err, ErrBackupTooLarge) {
		t.Fatalf("expected ErrBackupTooLarge, got %v", err)
	}

	// 2. Invalid content rejected with ErrInvalidBackupFile.
	if _, err := svc.StageRestoreFromUpload(ctx, strings.NewReader("not-a-db"), "bad.db", 1024*1024); !errors.Is(err, ErrInvalidBackupFile) {
		t.Fatalf("expected ErrInvalidBackupFile, got %v", err)
	}

	// 3. Valid SQLite backup upload succeeds and sanitizes path in source_name.
	srcBackup := filepath.Join(t.TempDir(), "snap.db")
	if err := db.Backup(ctx, srcBackup); err != nil {
		t.Fatalf("Backup: %v", err)
	}
	rawBytes, err := os.ReadFile(srcBackup)
	if err != nil {
		t.Fatalf("ReadFile: %v", err)
	}
	info, err := svc.StageRestoreFromUpload(ctx, bytes.NewReader(rawBytes), `C:\Users\dan\my-backup.db`, MaxBackupUploadBytes)
	if err != nil {
		t.Fatalf("StageRestoreFromUpload: %v", err)
	}
	if info.SourceName != "my-backup.db" || info.SizeBytes != int64(len(rawBytes)) || info.Metadata.SchemaMigrations < 1 {
		t.Fatalf("unexpected staged upload info: %+v", info)
	}
}

func TestService_BackupConfigPreservedWhenOmitted(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	svc := NewService(ctx, db, Options{DataDir: dataDir})

	// Turn off BackupDatabase and set retention to 14.
	off := false
	cfg := DefaultConfig()
	cfg.BackupDatabase = &off
	cfg.BackupRetentionCount = 14
	if _, err := svc.UpdateConfig(ctx, cfg); err != nil {
		t.Fatalf("UpdateConfig: %v", err)
	}

	// Update omitting BackupDatabase and BackupRetentionCount (older client payload).
	legacy := DefaultConfig()
	legacy.BackupDatabase = nil
	legacy.BackupRetentionCount = 0
	legacy.IntervalHours = 12
	st, err := svc.UpdateConfig(ctx, legacy)
	if err != nil {
		t.Fatalf("UpdateConfig legacy: %v", err)
	}
	if *st.Config.BackupDatabase != false {
		t.Fatalf("expected omitted BackupDatabase to preserve false")
	}
	if st.Config.BackupRetentionCount != 14 {
		t.Fatalf("expected omitted BackupRetentionCount to preserve 14, got %d", st.Config.BackupRetentionCount)
	}

	// Invalid retention > 90 fails.
	bad := DefaultConfig()
	bad.BackupRetentionCount = 91
	if _, err := svc.UpdateConfig(ctx, bad); !errors.Is(err, ErrInvalidConfig) {
		t.Fatalf("expected ErrInvalidConfig for retention 91, got %v", err)
	}

	// Clean up unused import guard.
	_ = time.Second
}

func TestSortBackupsNewestFirst_SameSecondSequences(t *testing.T) {
	ts := time.Date(2026, 12, 10, 21, 26, 33, 0, time.UTC)
	items := []BackupEntry{
		{Name: "lune-backup-20261210-212633Z.db", CreatedAt: ts, Kind: BackupKindScheduled},
		{Name: "lune-backup-20261210-212633Z-2.db", CreatedAt: ts, Kind: BackupKindScheduled},
		{Name: "lune-backup-20261210-212633Z-10.db", CreatedAt: ts, Kind: BackupKindScheduled},
		{Name: "lune-backup-20261210-212633Z-3.db", CreatedAt: ts, Kind: BackupKindScheduled},
	}
	sortBackupsNewestFirst(items)
	want := []string{
		"lune-backup-20261210-212633Z-10.db",
		"lune-backup-20261210-212633Z-3.db",
		"lune-backup-20261210-212633Z-2.db",
		"lune-backup-20261210-212633Z.db",
	}
	for i, w := range want {
		if items[i].Name != w {
			t.Fatalf("sorted[%d] = %q, want %q (all=%+v)", i, items[i].Name, w, items)
		}
	}
}
