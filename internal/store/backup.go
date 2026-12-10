package store

import (
	"bytes"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const (
	// BackupsDirName is the subdirectory under LUNE_DATA_DIR holding SQLite backups and staged restores.
	BackupsDirName = "backups"
	// PendingRestoreFilename is the staged SQLite database applied on next server startup.
	PendingRestoreFilename = "pending-restore.db"
	// PendingRestoreMetaFilename is the JSON sidecar describing the staged restore.
	PendingRestoreMetaFilename = "pending-restore.json"
	// QuarantinedRestoreFilename is where an invalid pending-restore.db is moved on startup.
	QuarantinedRestoreFilename = "pending-restore.db.invalid"
)

var (
	// ErrInvalidBackup indicates a candidate SQLite backup file failed header, integrity, or schema checks.
	ErrInvalidBackup = errors.New("invalid backup file")

	sqliteHeaderMagic = []byte("SQLite format 3\x00")
)

// BackupMetadata summarizes the validated contents of a Lune SQLite backup.
type BackupMetadata struct {
	SchemaMigrations int `json:"schema_migrations"`
	UserCount        int `json:"user_count"`
	LibraryCount     int `json:"library_count"`
	MediaItemCount   int `json:"media_item_count"`
}

// AppliedRestore reports a staged restore that was applied on startup before opening the live database.
type AppliedRestore struct {
	SourceName   string         `json:"source_name,omitempty"`
	SafetyBackup string         `json:"safety_backup,omitempty"`
	AppliedAt    time.Time      `json:"applied_at"`
	Metadata     BackupMetadata `json:"metadata"`
}

// Backup creates a consistent, standalone online hot backup of the live SQLite database at destPath
// using VACUUM INTO. The backup is written to a temp file in the destination directory, restricted to
// 0600 permissions, synced to disk, and atomically renamed into place.
func (s *Store) Backup(ctx context.Context, destPath string) error {
	if s == nil || s.db == nil {
		return errors.New("database is not open")
	}
	return vacuumIntoAtomic(ctx, s.db, destPath)
}

func vacuumIntoAtomic(ctx context.Context, db *sql.DB, destPath string) error {
	cleanDest := filepath.Clean(destPath)
	destDir := filepath.Dir(cleanDest)
	if err := os.MkdirAll(destDir, 0o700); err != nil {
		return fmt.Errorf("create backup directory: %w", err)
	}

	tmpPath, err := uniqueTempPath(destDir, ".lune-backup-", ".db.tmp")
	if err != nil {
		return fmt.Errorf("allocate backup temp path: %w", err)
	}
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
			_ = os.Remove(tmpPath + "-wal")
			_ = os.Remove(tmpPath + "-shm")
		}
	}()

	if _, err := db.ExecContext(ctx, `VACUUM INTO ?`, tmpPath); err != nil {
		return fmt.Errorf("sqlite vacuum into: %w", err)
	}
	if err := os.Chmod(tmpPath, 0o600); err != nil {
		return fmt.Errorf("restrict backup permissions: %w", err)
	}
	if err := syncFile(tmpPath); err != nil {
		return fmt.Errorf("sync backup file: %w", err)
	}
	if err := os.Rename(tmpPath, cleanDest); err != nil {
		return fmt.Errorf("finalize backup file: %w", err)
	}
	cleanup = false
	if err := os.Chmod(cleanDest, 0o600); err != nil {
		return fmt.Errorf("restrict finalized backup permissions: %w", err)
	}
	_ = syncDir(destDir)
	return nil
}

// ValidateBackupFile checks that path is a valid, uncorrupted Lune SQLite backup compatible with
// this server version without mutating the file or creating WAL/SHM sidecars.
func ValidateBackupFile(ctx context.Context, path string) (BackupMetadata, error) {
	info, err := os.Stat(path)
	if err != nil {
		return BackupMetadata{}, fmt.Errorf("%w: %v", ErrInvalidBackup, err)
	}
	if !info.Mode().IsRegular() {
		return BackupMetadata{}, fmt.Errorf("%w: not a regular file", ErrInvalidBackup)
	}
	if info.Size() < 100 {
		return BackupMetadata{}, fmt.Errorf("%w: file is empty or too small to be a SQLite database", ErrInvalidBackup)
	}

	f, err := os.Open(path)
	if err != nil {
		return BackupMetadata{}, fmt.Errorf("%w: open file: %v", ErrInvalidBackup, err)
	}
	header := make([]byte, len(sqliteHeaderMagic))
	_, readErr := io.ReadFull(f, header)
	_ = f.Close()
	if readErr != nil || !bytes.Equal(header, sqliteHeaderMagic) {
		return BackupMetadata{}, fmt.Errorf("%w: file is not a valid SQLite 3 database", ErrInvalidBackup)
	}

	dsn := fmt.Sprintf("file:%s?mode=ro&immutable=1&_pragma=query_only(ON)&_pragma=busy_timeout(5000)", encodeSQLiteURIPath(path))
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return BackupMetadata{}, fmt.Errorf("%w: open sqlite: %v", ErrInvalidBackup, err)
	}
	defer func() { _ = db.Close() }()
	db.SetMaxOpenConns(1)

	// Integrity check via PRAGMA quick_check.
	rows, err := db.QueryContext(ctx, `PRAGMA quick_check`)
	if err != nil {
		return BackupMetadata{}, fmt.Errorf("%w: integrity check failed: %v", ErrInvalidBackup, err)
	}
	var checkResults []string
	for rows.Next() {
		var line string
		if err := rows.Scan(&line); err != nil {
			_ = rows.Close()
			return BackupMetadata{}, fmt.Errorf("%w: scan integrity check: %v", ErrInvalidBackup, err)
		}
		checkResults = append(checkResults, line)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return BackupMetadata{}, fmt.Errorf("%w: integrity check error: %v", ErrInvalidBackup, err)
	}
	_ = rows.Close()
	if len(checkResults) != 1 || !strings.EqualFold(strings.TrimSpace(checkResults[0]), "ok") {
		detail := strings.Join(checkResults, "; ")
		if detail == "" {
			detail = "no result"
		}
		return BackupMetadata{}, fmt.Errorf("%w: SQLite integrity check failed (%s)", ErrInvalidBackup, detail)
	}

	// Verify required Lune tables exist.
	tableRows, err := db.QueryContext(ctx, `SELECT name FROM sqlite_master WHERE type = 'table'`)
	if err != nil {
		return BackupMetadata{}, fmt.Errorf("%w: inspect schema: %v", ErrInvalidBackup, err)
	}
	tables := make(map[string]struct{})
	for tableRows.Next() {
		var name string
		if err := tableRows.Scan(&name); err != nil {
			_ = tableRows.Close()
			return BackupMetadata{}, fmt.Errorf("%w: scan tables: %v", ErrInvalidBackup, err)
		}
		tables[name] = struct{}{}
	}
	_ = tableRows.Close()

	for _, req := range []string{"schema_migrations", "users", "libraries", "server_settings"} {
		if _, ok := tables[req]; !ok {
			return BackupMetadata{}, fmt.Errorf("%w: missing required Lune table %q", ErrInvalidBackup, req)
		}
	}

	// Verify schema_migrations compatibility against embedded migrationsFS.
	knownMigrations, err := embeddedMigrationSet()
	if err != nil {
		return BackupMetadata{}, fmt.Errorf("load embedded migrations: %w", err)
	}
	migRows, err := db.QueryContext(ctx, `SELECT name FROM schema_migrations`)
	if err != nil {
		return BackupMetadata{}, fmt.Errorf("%w: read schema_migrations: %v", ErrInvalidBackup, err)
	}
	hasInit := false
	migCount := 0
	for migRows.Next() {
		var name string
		if err := migRows.Scan(&name); err != nil {
			_ = migRows.Close()
			return BackupMetadata{}, fmt.Errorf("%w: scan schema_migrations: %v", ErrInvalidBackup, err)
		}
		if name == "001_init.sql" {
			hasInit = true
		}
		if _, ok := knownMigrations[name]; !ok {
			_ = migRows.Close()
			return BackupMetadata{}, fmt.Errorf("%w: backup requires a newer Lune Server version (unknown migration %q)", ErrInvalidBackup, name)
		}
		migCount++
	}
	if err := migRows.Err(); err != nil {
		_ = migRows.Close()
		return BackupMetadata{}, fmt.Errorf("%w: iterate schema_migrations: %v", ErrInvalidBackup, err)
	}
	_ = migRows.Close()
	if !hasInit {
		return BackupMetadata{}, fmt.Errorf("%w: backup is missing base Lune migration 001_init.sql", ErrInvalidBackup)
	}

	meta := BackupMetadata{SchemaMigrations: migCount}
	if err := db.QueryRowContext(ctx, `SELECT COUNT(1) FROM users`).Scan(&meta.UserCount); err != nil {
		return BackupMetadata{}, fmt.Errorf("%w: count users: %v", ErrInvalidBackup, err)
	}
	if err := db.QueryRowContext(ctx, `SELECT COUNT(1) FROM libraries`).Scan(&meta.LibraryCount); err != nil {
		return BackupMetadata{}, fmt.Errorf("%w: count libraries: %v", ErrInvalidBackup, err)
	}
	if _, ok := tables["media_items"]; ok {
		if err := db.QueryRowContext(ctx, `SELECT COUNT(1) FROM media_items`).Scan(&meta.MediaItemCount); err != nil {
			return BackupMetadata{}, fmt.Errorf("%w: count media_items: %v", ErrInvalidBackup, err)
		}
	}
	return meta, nil
}

// ApplyStagedRestore checks for <dataDir>/backups/pending-restore.db before the live database is
// opened. If present, it re-validates the candidate database, saves a pre-restore safety backup of
// the existing database (capturing any uncheckpointed WAL pages), removes stale -wal/-shm files,
// and atomically swaps the staged database into dbPath.
//
// If the staged file fails validation, it is quarantined to pending-restore.db.invalid and the
// sidecar metadata is removed so the server does not boot-loop or lose the live database.
func ApplyStagedRestore(ctx context.Context, dataDir, dbPath string, logger *slog.Logger) (*AppliedRestore, error) {
	if logger == nil {
		logger = slog.Default()
	}
	if strings.TrimSpace(dataDir) == "" || strings.TrimSpace(dbPath) == "" || dbPath == ":memory:" || strings.HasPrefix(dbPath, "file:") {
		return nil, nil
	}

	backupsDir := filepath.Join(dataDir, BackupsDirName)
	pendingPath := filepath.Join(backupsDir, PendingRestoreFilename)
	metaPath := filepath.Join(backupsDir, PendingRestoreMetaFilename)

	if _, err := os.Stat(pendingPath); err != nil {
		if os.IsNotExist(err) {
			_ = os.Remove(metaPath)
			return nil, nil
		}
		return nil, fmt.Errorf("stat staged restore: %w", err)
	}

	sourceName := readStagedSourceName(metaPath)

	meta, err := ValidateBackupFile(ctx, pendingPath)
	if err != nil {
		quarantinePath := filepath.Join(backupsDir, QuarantinedRestoreFilename)
		if renErr := os.Rename(pendingPath, quarantinePath); renErr != nil {
			_ = os.Remove(pendingPath)
			logger.Error("staged database restore failed validation and was removed; keeping existing database",
				"source", sourceName,
				"error", err,
				"quarantine_error", renErr,
			)
		} else {
			_ = os.Chmod(quarantinePath, 0o600)
			logger.Error("staged database restore failed validation and was quarantined; keeping existing database",
				"source", sourceName,
				"quarantined_to", quarantinePath,
				"error", err,
			)
		}
		_ = os.Remove(metaPath)
		return nil, fmt.Errorf("staged restore validation failed: %w", err)
	}

	if err := os.MkdirAll(backupsDir, 0o700); err != nil {
		return nil, fmt.Errorf("ensure backups directory: %w", err)
	}
	_ = os.Chmod(backupsDir, 0o700)

	var safetyName string
	if info, statErr := os.Stat(dbPath); statErr == nil && info.Mode().IsRegular() && info.Size() > 0 {
		safetyName, err = nextPreRestoreFilename(backupsDir, time.Now().UTC())
		if err != nil {
			return nil, fmt.Errorf("allocate pre-restore backup name: %w", err)
		}
		safetyPath := filepath.Join(backupsDir, safetyName)
		if vacErr := backupExistingDBFile(ctx, dbPath, safetyPath); vacErr != nil {
			logger.Warn("pre-restore VACUUM INTO failed; falling back to raw file copy of existing database",
				"db_path", dbPath,
				"error", vacErr,
			)
			if cpErr := copyFileAtomic(dbPath, safetyPath, 0o600); cpErr != nil {
				return nil, fmt.Errorf("create pre-restore safety backup: %w", cpErr)
			}
		}
	}

	if err := os.MkdirAll(filepath.Dir(dbPath), 0o750); err != nil {
		return nil, fmt.Errorf("ensure database directory: %w", err)
	}

	// Remove any leftover WAL/SHM files from the previous database before swapping in the new one.
	for _, sidecar := range []string{dbPath + "-wal", dbPath + "-shm"} {
		if err := os.Remove(sidecar); err != nil && !os.IsNotExist(err) {
			return nil, fmt.Errorf("remove stale sqlite sidecar %s: %w", filepath.Base(sidecar), err)
		}
	}

	if err := replaceFileAtomic(pendingPath, dbPath, 0o600); err != nil {
		return nil, fmt.Errorf("activate staged database restore: %w", err)
	}
	_ = os.Chmod(dbPath, 0o600)
	_ = syncDir(filepath.Dir(dbPath))
	_ = os.Remove(metaPath)

	return &AppliedRestore{
		SourceName:   sourceName,
		SafetyBackup: safetyName,
		AppliedAt:    time.Now().UTC(),
		Metadata:     meta,
	}, nil
}

func backupExistingDBFile(ctx context.Context, dbPath, destPath string) error {
	dsn := fmt.Sprintf("file:%s?_pragma=busy_timeout(10000)", encodeSQLiteURIPath(dbPath))
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return err
	}
	defer func() { _ = db.Close() }()
	db.SetMaxOpenConns(1)
	if err := db.PingContext(ctx); err != nil {
		return err
	}
	return vacuumIntoAtomic(ctx, db, destPath)
}

func nextPreRestoreFilename(backupsDir string, now time.Time) (string, error) {
	base := fmt.Sprintf("pre-restore-%s", now.UTC().Format("20060102-150405Z"))
	for i := 1; i <= 1000; i++ {
		name := base + ".db"
		if i > 1 {
			name = fmt.Sprintf("%s-%d.db", base, i)
		}
		if _, err := os.Stat(filepath.Join(backupsDir, name)); os.IsNotExist(err) {
			return name, nil
		}
	}
	return "", errors.New("too many pre-restore backups in the same second")
}

func readStagedSourceName(metaPath string) string {
	b, err := os.ReadFile(metaPath)
	if err != nil {
		return ""
	}
	var payload struct {
		SourceName string `json:"source_name"`
	}
	if err := json.Unmarshal(b, &payload); err != nil {
		return ""
	}
	return strings.TrimSpace(payload.SourceName)
}

func embeddedMigrationSet() (map[string]struct{}, error) {
	entries, err := fs.ReadDir(migrationsFS, "migrations")
	if err != nil {
		return nil, err
	}
	set := make(map[string]struct{}, len(entries))
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		set[entry.Name()] = struct{}{}
	}
	return set, nil
}

func encodeSQLiteURIPath(path string) string {
	p := filepath.ToSlash(path)
	p = strings.ReplaceAll(p, "%", "%25")
	p = strings.ReplaceAll(p, "?", "%3F")
	p = strings.ReplaceAll(p, "#", "%23")
	return p
}

func uniqueTempPath(dir, prefix, suffix string) (string, error) {
	var raw [12]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return filepath.Join(dir, prefix+hex.EncodeToString(raw[:])+suffix), nil
}

func syncFile(path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	syncErr := f.Sync()
	closeErr := f.Close()
	if syncErr != nil {
		return syncErr
	}
	return closeErr
}

func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	syncErr := d.Sync()
	closeErr := d.Close()
	if syncErr != nil {
		return syncErr
	}
	return closeErr
}

func copyFileAtomic(srcPath, destPath string, mode os.FileMode) error {
	destDir := filepath.Dir(destPath)
	if err := os.MkdirAll(destDir, 0o700); err != nil {
		return err
	}
	in, err := os.Open(srcPath)
	if err != nil {
		return err
	}
	defer func() { _ = in.Close() }()

	tmp, err := os.CreateTemp(destDir, ".lune-copy-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()

	if err := tmp.Chmod(mode); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := io.Copy(tmp, in); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, destPath); err != nil {
		return err
	}
	cleanup = false
	_ = os.Chmod(destPath, mode)
	_ = syncDir(destDir)
	return nil
}

func replaceFileAtomic(srcPath, destPath string, mode os.FileMode) error {
	if err := os.Rename(srcPath, destPath); err == nil {
		return nil
	}
	// Fallback when srcPath and destPath live on different filesystems.
	if err := copyFileAtomic(srcPath, destPath, mode); err != nil {
		return err
	}
	_ = os.Remove(srcPath)
	return nil
}
