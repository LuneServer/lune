package store

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestStoreBackupAndValidate_WALHotSnapshot(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	dbPath := filepath.Join(dataDir, "lune.db")

	s, err := Open(ctx, dbPath)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer s.Close()

	// Seed users, libraries, media items, and settings while WAL is active.
	if err := s.CreateUser(ctx, User{
		ID:           "user-1",
		Username:     "admin",
		DisplayName:  "Admin",
		PasswordHash: "hash",
		Role:         "admin",
		AllLibraries: true,
	}); err != nil {
		t.Fatalf("CreateUser: %v", err)
	}
	if err := s.CreateLibrary(ctx, Library{
		ID:       "lib-1",
		Name:     "Movies",
		Kind:     "movies",
		RootPath: t.TempDir(),
	}); err != nil {
		t.Fatalf("CreateLibrary: %v", err)
	}
	if err := s.UpsertMediaItem(ctx, MediaItem{
		ID:        "item-1",
		LibraryID: "lib-1",
		Kind:      "movie",
		Title:     "Interstellar",
		SortTitle: "Interstellar",
		FilePath:  "/media/movies/Interstellar.mkv",
	}); err != nil {
		t.Fatalf("UpsertMediaItem: %v", err)
	}
	if err := s.SetSetting(ctx, "test_marker", "wal-value-1"); err != nil {
		t.Fatalf("SetSetting: %v", err)
	}

	destPath := filepath.Join(dataDir, "backups", "lune-backup-test.db")
	if err := s.Backup(ctx, destPath); err != nil {
		t.Fatalf("Backup: %v", err)
	}

	// Verify 0600 permissions on backup file.
	info, err := os.Stat(destPath)
	if err != nil {
		t.Fatalf("stat backup: %v", err)
	}
	if perm := info.Mode().Perm(); perm != 0o600 {
		t.Fatalf("backup permissions = %#o, want 0600", perm)
	}

	// Validate backup without mutating it or creating -wal/-shm sidecars.
	modBefore := info.ModTime()
	meta, err := ValidateBackupFile(ctx, destPath)
	if err != nil {
		t.Fatalf("ValidateBackupFile: %v", err)
	}
	if meta.UserCount != 1 || meta.LibraryCount != 1 || meta.MediaItemCount != 1 || meta.SchemaMigrations < 1 {
		t.Fatalf("unexpected backup metadata: %+v", meta)
	}
	for _, sidecar := range []string{destPath + "-wal", destPath + "-shm"} {
		if _, err := os.Stat(sidecar); !os.IsNotExist(err) {
			t.Fatalf("ValidateBackupFile created unexpected sidecar %s", sidecar)
		}
	}
	if after, err := os.Stat(destPath); err != nil || !after.ModTime().Equal(modBefore) {
		t.Fatalf("ValidateBackupFile mutated candidate file")
	}

	// Confirm the backup contains the WAL-written setting independently.
	restored, err := Open(ctx, destPath)
	if err != nil {
		t.Fatalf("Open backup: %v", err)
	}
	defer restored.Close()
	val, err := restored.GetSetting(ctx, "test_marker")
	if err != nil || val != "wal-value-1" {
		t.Fatalf("GetSetting from backup = (%q, %v), want wal-value-1", val, err)
	}
}

func TestValidateBackupFile_RejectsInvalidAndFutureSchemas(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()

	// 1. Missing file
	if _, err := ValidateBackupFile(ctx, filepath.Join(dir, "missing.db")); !errors.Is(err, ErrInvalidBackup) {
		t.Fatalf("expected ErrInvalidBackup for missing file, got %v", err)
	}

	// 2. Empty file
	emptyPath := filepath.Join(dir, "empty.db")
	_ = os.WriteFile(emptyPath, nil, 0o600)
	if _, err := ValidateBackupFile(ctx, emptyPath); !errors.Is(err, ErrInvalidBackup) {
		t.Fatalf("expected ErrInvalidBackup for empty file, got %v", err)
	}

	// 3. Non-SQLite file
	junkPath := filepath.Join(dir, "junk.db")
	_ = os.WriteFile(junkPath, []byte(strings.Repeat("not a sqlite database ", 20)), 0o600)
	if _, err := ValidateBackupFile(ctx, junkPath); !errors.Is(err, ErrInvalidBackup) {
		t.Fatalf("expected ErrInvalidBackup for non-SQLite file, got %v", err)
	}

	// 4. Corrupt SQLite file (valid header + garbage bytes)
	corruptPath := filepath.Join(dir, "corrupt.db")
	corruptData := append([]byte("SQLite format 3\x00"), make([]byte, 4096)...)
	for i := 16; i < len(corruptData); i++ {
		corruptData[i] = byte(i * 37)
	}
	_ = os.WriteFile(corruptPath, corruptData, 0o600)
	if _, err := ValidateBackupFile(ctx, corruptPath); !errors.Is(err, ErrInvalidBackup) {
		t.Fatalf("expected ErrInvalidBackup for corrupt SQLite file, got %v", err)
	}

	// 5. Valid SQLite DB missing Lune tables
	wrongSchemaPath := filepath.Join(dir, "wrong.db")
	wrongDB, err := sql.Open("sqlite", wrongSchemaPath)
	if err != nil {
		t.Fatalf("open wrongDB: %v", err)
	}
	if _, err := wrongDB.Exec(`CREATE TABLE foo (id INTEGER PRIMARY KEY)`); err != nil {
		t.Fatalf("create foo: %v", err)
	}
	_ = wrongDB.Close()
	if _, err := ValidateBackupFile(ctx, wrongSchemaPath); !errors.Is(err, ErrInvalidBackup) {
		t.Fatalf("expected ErrInvalidBackup for wrong schema, got %v", err)
	}

	// 6. Lune DB with unknown future migration
	futurePath := filepath.Join(dir, "future.db")
	s, err := Open(ctx, futurePath)
	if err != nil {
		t.Fatalf("Open future.db: %v", err)
	}
	if _, err := s.db.ExecContext(ctx, `INSERT INTO schema_migrations (name) VALUES ('999_future_v99.sql')`); err != nil {
		t.Fatalf("insert future migration: %v", err)
	}
	// Fold WAL into main file via Backup so candidate is standalone.
	futureBackup := filepath.Join(dir, "future-backup.db")
	if err := s.Backup(ctx, futureBackup); err != nil {
		t.Fatalf("Backup future: %v", err)
	}
	_ = s.Close()
	if _, err := ValidateBackupFile(ctx, futureBackup); !errors.Is(err, ErrInvalidBackup) || !strings.Contains(err.Error(), "999_future_v99.sql") {
		t.Fatalf("expected ErrInvalidBackup naming future migration, got %v", err)
	}
}

func TestApplyStagedRestore_SwapsAndPreservesSafetyBackup(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	dbPath := filepath.Join(dataDir, "lune.db")

	// Create initial DB at state "v1" and take a backup.
	s, err := Open(ctx, dbPath)
	if err != nil {
		t.Fatalf("Open v1: %v", err)
	}
	if err := s.CreateUser(ctx, User{
		ID:           "u1",
		Username:     "alice",
		DisplayName:  "Alice",
		PasswordHash: "hash",
		Role:         "admin",
		AllLibraries: true,
	}); err != nil {
		t.Fatalf("CreateUser: %v", err)
	}
	if err := s.SetSetting(ctx, "state", "v1"); err != nil {
		t.Fatalf("SetSetting v1: %v", err)
	}
	v1Backup := filepath.Join(dataDir, BackupsDirName, PendingRestoreFilename)
	if err := s.Backup(ctx, v1Backup); err != nil {
		t.Fatalf("Backup v1: %v", err)
	}

	// Mutate live DB to state "v2" and leave uncheckpointed WAL pages.
	if err := s.SetSetting(ctx, "state", "v2-uncheckpointed"); err != nil {
		t.Fatalf("SetSetting v2: %v", err)
	}
	// Close reader/writer without truncating WAL manually (note Close runs passive checkpoint,
	// so let's also write a sidecar meta file).
	if err := s.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	metaPath := filepath.Join(dataDir, BackupsDirName, PendingRestoreMetaFilename)
	_ = os.WriteFile(metaPath, []byte(`{"source_name":"lune-backup-v1.db"}`), 0o600)

	// Apply staged restore before opening live DB.
	applied, err := ApplyStagedRestore(ctx, dataDir, dbPath, nil)
	if err != nil {
		t.Fatalf("ApplyStagedRestore: %v", err)
	}
	if applied == nil {
		t.Fatal("expected non-nil AppliedRestore")
	}
	if applied.SourceName != "lune-backup-v1.db" {
		t.Fatalf("SourceName = %q, want lune-backup-v1.db", applied.SourceName)
	}
	if !strings.HasPrefix(applied.SafetyBackup, "pre-restore-") {
		t.Fatalf("expected pre-restore safety backup name, got %q", applied.SafetyBackup)
	}
	if applied.Metadata.UserCount != 1 {
		t.Fatalf("Metadata.UserCount = %d, want 1", applied.Metadata.UserCount)
	}

	// Pending files should be gone.
	if _, err := os.Stat(v1Backup); !os.IsNotExist(err) {
		t.Fatalf("pending-restore.db should be removed after apply")
	}
	if _, err := os.Stat(metaPath); !os.IsNotExist(err) {
		t.Fatalf("pending-restore.json should be removed after apply")
	}

	// Live DB should now have v1 state.
	reopened, err := Open(ctx, dbPath)
	if err != nil {
		t.Fatalf("Open restored db: %v", err)
	}
	defer reopened.Close()
	gotState, err := reopened.GetSetting(ctx, "state")
	if err != nil || gotState != "v1" {
		t.Fatalf("restored db state = (%q, %v), want v1", gotState, err)
	}

	// Safety backup should have v2-uncheckpointed state and 0600 permissions.
	safetyPath := filepath.Join(dataDir, BackupsDirName, applied.SafetyBackup)
	safetyInfo, err := os.Stat(safetyPath)
	if err != nil {
		t.Fatalf("stat safety backup: %v", err)
	}
	if perm := safetyInfo.Mode().Perm(); perm != 0o600 {
		t.Fatalf("safety backup perms = %#o, want 0600", perm)
	}
	safetyDB, err := Open(ctx, safetyPath)
	if err != nil {
		t.Fatalf("Open safety backup: %v", err)
	}
	defer safetyDB.Close()
	safetyState, err := safetyDB.GetSetting(ctx, "state")
	if err != nil || safetyState != "v2-uncheckpointed" {
		t.Fatalf("safety backup state = (%q, %v), want v2-uncheckpointed", safetyState, err)
	}
}

func TestApplyStagedRestore_QuarantinesInvalidAndDoesNotBootLoop(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	dbPath := filepath.Join(dataDir, "lune.db")

	s, err := Open(ctx, dbPath)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	if err := s.SetSetting(ctx, "live_marker", "intact"); err != nil {
		t.Fatalf("SetSetting: %v", err)
	}
	_ = s.Close()

	backupsDir := filepath.Join(dataDir, BackupsDirName)
	_ = os.MkdirAll(backupsDir, 0o700)
	pendingPath := filepath.Join(backupsDir, PendingRestoreFilename)
	metaPath := filepath.Join(backupsDir, PendingRestoreMetaFilename)
	_ = os.WriteFile(pendingPath, []byte("corrupt-staged-file"), 0o600)
	_ = os.WriteFile(metaPath, []byte(`{"source_name":"bad.db"}`), 0o600)

	applied, err := ApplyStagedRestore(ctx, dataDir, dbPath, nil)
	if err == nil || applied != nil {
		t.Fatalf("expected error and nil AppliedRestore for corrupt staged file, got (%+v, %v)", applied, err)
	}

	// Pending file must be quarantined so next startup doesn't boot-loop.
	if _, err := os.Stat(pendingPath); !os.IsNotExist(err) {
		t.Fatal("pending-restore.db should no longer exist after quarantine")
	}
	if _, err := os.Stat(filepath.Join(backupsDir, QuarantinedRestoreFilename)); err != nil {
		t.Fatalf("expected quarantined file to exist: %v", err)
	}
	if _, err := os.Stat(metaPath); !os.IsNotExist(err) {
		t.Fatal("pending-restore.json should be removed after quarantine")
	}

	// Second startup sees no pending restore.
	applied2, err2 := ApplyStagedRestore(ctx, dataDir, dbPath, nil)
	if err2 != nil || applied2 != nil {
		t.Fatalf("second ApplyStagedRestore = (%+v, %v), want (nil, nil)", applied2, err2)
	}

	// Live DB must remain completely intact.
	reopened, err := Open(ctx, dbPath)
	if err != nil {
		t.Fatalf("Open live db: %v", err)
	}
	defer reopened.Close()
	val, err := reopened.GetSetting(ctx, "live_marker")
	if err != nil || val != "intact" {
		t.Fatalf("live_marker = (%q, %v), want intact", val, err)
	}
}
