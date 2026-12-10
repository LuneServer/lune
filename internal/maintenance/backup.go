package maintenance

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/LuneServer/lune/internal/store"
)

const (
	DefaultBackupRetentionCount = 7
	MaxBackupRetentionCount     = 90

	BackupKindScheduled  = "backup"
	BackupKindPreRestore = "pre_restore"

	// MaxBackupUploadBytes caps uploaded SQLite backup files at 512 MiB.
	MaxBackupUploadBytes int64 = 512 << 20
)

var (
	ErrBackupUnavailable = errors.New("database backups are not available")
	ErrInvalidBackupName = errors.New("invalid backup filename")
	ErrBackupNotFound    = errors.New("backup not found")
	ErrBackupTooLarge    = errors.New("backup upload exceeds maximum allowed size")
	ErrInvalidBackupFile = errors.New("invalid backup file")

	validBackupFilenameRe = regexp.MustCompile(`^(lune-backup|pre-restore)-([0-9]{8}-[0-9]{6}Z)(?:-([0-9]+))?\.db$`)
)

// BackupEntry describes one stored SQLite backup file in <DataDir>/backups/.
type BackupEntry struct {
	Name      string    `json:"name"`
	SizeBytes int64     `json:"size_bytes"`
	CreatedAt time.Time `json:"created_at"`
	Kind      string    `json:"kind"` // "backup" | "pre_restore"
}

// StagedRestoreInfo describes a validated backup staged in pending-restore.db for next startup.
type StagedRestoreInfo struct {
	SourceName string               `json:"source_name"`
	StagedAt   time.Time            `json:"staged_at"`
	SizeBytes  int64                `json:"size_bytes"`
	Metadata   store.BackupMetadata `json:"metadata"`
}

// BackupList is the full backup inventory and staged-restore state returned to the Admin Console.
type BackupList struct {
	Backups         []BackupEntry      `json:"backups"`
	TotalBytes      int64              `json:"total_bytes"`
	StagedRestore   *StagedRestoreInfo `json:"staged_restore,omitempty"`
	RestartRequired bool               `json:"restart_required"`
}

// IsValidBackupFilename validates that name is a safe backup filename with no path traversal.
func IsValidBackupFilename(name string) bool {
	if name == "" || strings.ContainsAny(name, `/\`) || filepath.Base(name) != name {
		return false
	}
	return validBackupFilenameRe.MatchString(name)
}

func backupKind(name string) string {
	if strings.HasPrefix(name, "pre-restore-") {
		return BackupKindPreRestore
	}
	return BackupKindScheduled
}

func parseBackupTimestamp(name string, fallback time.Time) time.Time {
	m := validBackupFilenameRe.FindStringSubmatch(name)
	if len(m) >= 3 {
		if ts, err := time.Parse("20060102-150405Z", m[2]); err == nil {
			return ts.UTC()
		}
	}
	return fallback.UTC()
}

func parseBackupSequence(name string) int {
	m := validBackupFilenameRe.FindStringSubmatch(name)
	if len(m) >= 4 && m[3] != "" {
		if n, err := strconv.Atoi(m[3]); err == nil && n > 0 {
			return n
		}
	}
	return 1
}

func (s *Service) backupsDir() (string, error) {
	if strings.TrimSpace(s.dataDir) == "" {
		return "", ErrBackupUnavailable
	}
	return filepath.Clean(filepath.Join(s.dataDir, store.BackupsDirName)), nil
}

func (s *Service) ensureBackupsDir() (string, error) {
	dir, err := s.backupsDir()
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", fmt.Errorf("create backups directory: %w", err)
	}
	_ = os.Chmod(dir, 0o700)
	return dir, nil
}

// ListBackups returns all stored backups (newest first), total bytes, and any staged restore info.
func (s *Service) ListBackups() (BackupList, error) {
	dir, err := s.backupsDir()
	if err != nil {
		return BackupList{Backups: []BackupEntry{}}, err
	}

	out := BackupList{
		Backups: []BackupEntry{},
	}

	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return out, nil
		}
		return out, fmt.Errorf("read backups directory: %w", err)
	}

	for _, entry := range entries {
		name := entry.Name()
		if !IsValidBackupFilename(name) {
			continue
		}
		info, statErr := os.Lstat(filepath.Join(dir, name))
		if statErr != nil || !info.Mode().IsRegular() {
			continue
		}
		out.Backups = append(out.Backups, BackupEntry{
			Name:      name,
			SizeBytes: info.Size(),
			CreatedAt: parseBackupTimestamp(name, info.ModTime()),
			Kind:      backupKind(name),
		})
		out.TotalBytes += info.Size()
	}

	sortBackupsNewestFirst(out.Backups)

	if staged := s.stagedRestoreInfo(); staged != nil {
		out.StagedRestore = staged
		out.RestartRequired = true
	}
	return out, nil
}

func sortBackupsNewestFirst(items []BackupEntry) {
	sort.Slice(items, func(i, j int) bool {
		if !items[i].CreatedAt.Equal(items[j].CreatedAt) {
			return items[i].CreatedAt.After(items[j].CreatedAt)
		}
		seqI, seqJ := parseBackupSequence(items[i].Name), parseBackupSequence(items[j].Name)
		if seqI != seqJ {
			return seqI > seqJ
		}
		return items[i].Name > items[j].Name
	})
}

// CreateBackup creates a hot SQLite backup immediately and applies the configured retention count.
func (s *Service) CreateBackup(ctx context.Context) (BackupEntry, error) {
	s.mu.Lock()
	retention := s.cfg.BackupRetentionCount
	s.mu.Unlock()
	if retention < 1 {
		retention = DefaultBackupRetentionCount
	}
	entry, _, _, err := s.createBackupAndPrune(ctx, retention)
	return entry, err
}

func (s *Service) createBackupAndPrune(ctx context.Context, retentionCount int) (BackupEntry, int, int64, error) {
	if s.store == nil || strings.TrimSpace(s.dataDir) == "" {
		return BackupEntry{}, 0, 0, ErrBackupUnavailable
	}
	if retentionCount < 1 {
		retentionCount = DefaultBackupRetentionCount
	}

	s.backupMu.Lock()
	defer s.backupMu.Unlock()

	dir, err := s.ensureBackupsDir()
	if err != nil {
		return BackupEntry{}, 0, 0, err
	}

	now := time.Now().UTC()
	name, err := nextBackupFilename(dir, now)
	if err != nil {
		return BackupEntry{}, 0, 0, err
	}
	destPath := filepath.Join(dir, name)
	if err := s.store.Backup(ctx, destPath); err != nil {
		return BackupEntry{}, 0, 0, err
	}

	info, err := os.Stat(destPath)
	if err != nil {
		return BackupEntry{}, 0, 0, fmt.Errorf("stat created backup: %w", err)
	}
	created := BackupEntry{
		Name:      name,
		SizeBytes: info.Size(),
		CreatedAt: parseBackupTimestamp(name, info.ModTime()),
		Kind:      BackupKindScheduled,
	}

	pruned, totalBytes := pruneScheduledBackupsLocked(dir, retentionCount)
	return created, pruned, totalBytes, nil
}

func nextBackupFilename(dir string, now time.Time) (string, error) {
	base := fmt.Sprintf("lune-backup-%s", now.UTC().Format("20060102-150405Z"))
	maxSeq := 0
	if entries, err := os.ReadDir(dir); err == nil {
		for _, entry := range entries {
			name := entry.Name()
			if !strings.HasPrefix(name, base) || !IsValidBackupFilename(name) {
				continue
			}
			if seq := parseBackupSequence(name); seq > maxSeq {
				maxSeq = seq
			}
		}
	}
	nextSeq := maxSeq + 1
	if nextSeq > 10000 {
		return "", errors.New("too many backups created in the same second")
	}
	if nextSeq == 1 {
		return base + ".db", nil
	}
	return fmt.Sprintf("%s-%d.db", base, nextSeq), nil
}

// pruneScheduledBackupsLocked removes oldest lune-backup-*.db files exceeding retentionCount.
// It never touches pending-restore.db or pre-restore-*.db safety backups.
func pruneScheduledBackupsLocked(dir string, retentionCount int) (pruned int, totalBytes int64) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return 0, 0
	}
	var scheduled []BackupEntry
	var preRestoreBytes int64
	for _, entry := range entries {
		name := entry.Name()
		if !IsValidBackupFilename(name) {
			continue
		}
		info, statErr := os.Lstat(filepath.Join(dir, name))
		if statErr != nil || !info.Mode().IsRegular() {
			continue
		}
		if backupKind(name) == BackupKindPreRestore {
			preRestoreBytes += info.Size()
			continue
		}
		scheduled = append(scheduled, BackupEntry{
			Name:      name,
			SizeBytes: info.Size(),
			CreatedAt: parseBackupTimestamp(name, info.ModTime()),
			Kind:      BackupKindScheduled,
		})
	}
	sortBackupsNewestFirst(scheduled)

	for i, item := range scheduled {
		if i >= retentionCount {
			if err := os.Remove(filepath.Join(dir, item.Name)); err == nil {
				pruned++
				continue
			}
		}
		totalBytes += item.SizeBytes
	}
	totalBytes += preRestoreBytes
	return pruned, totalBytes
}

// BackupFilePath validates name strictly and returns the absolute path if the backup exists.
func (s *Service) BackupFilePath(name string) (string, error) {
	if !IsValidBackupFilename(name) {
		return "", ErrInvalidBackupName
	}
	dir, err := s.backupsDir()
	if err != nil {
		return "", err
	}
	fullPath := filepath.Clean(filepath.Join(dir, name))
	if filepath.Dir(fullPath) != dir {
		return "", ErrInvalidBackupName
	}
	info, err := os.Lstat(fullPath)
	if err != nil {
		if os.IsNotExist(err) {
			return "", ErrBackupNotFound
		}
		return "", err
	}
	if !info.Mode().IsRegular() {
		return "", ErrBackupNotFound
	}
	return fullPath, nil
}

// DeleteBackup deletes a single stored backup file. Any staged restore uses an independent copy in
// pending-restore.db, so deleting the original backup file leaves a staged restore intact.
func (s *Service) DeleteBackup(name string) error {
	s.backupMu.Lock()
	defer s.backupMu.Unlock()

	path, err := s.BackupFilePath(name)
	if err != nil {
		return err
	}
	if err := os.Remove(path); err != nil {
		if os.IsNotExist(err) {
			return ErrBackupNotFound
		}
		return err
	}
	return nil
}

// StageRestoreFromBackup validates an existing stored backup and stages an independent copy at
// <DataDir>/backups/pending-restore.db for activation on next startup.
func (s *Service) StageRestoreFromBackup(ctx context.Context, name string) (StagedRestoreInfo, error) {
	s.backupMu.Lock()
	defer s.backupMu.Unlock()

	srcPath, err := s.BackupFilePath(name)
	if err != nil {
		return StagedRestoreInfo{}, err
	}
	meta, err := store.ValidateBackupFile(ctx, srcPath)
	if err != nil {
		return StagedRestoreInfo{}, fmt.Errorf("%w: %v", ErrInvalidBackupFile, err)
	}

	dir, err := s.ensureBackupsDir()
	if err != nil {
		return StagedRestoreInfo{}, err
	}

	in, err := os.Open(srcPath)
	if err != nil {
		return StagedRestoreInfo{}, fmt.Errorf("open backup file: %w", err)
	}
	defer func() { _ = in.Close() }()

	tmp, err := os.CreateTemp(dir, ".pending-restore-*.db.tmp")
	if err != nil {
		return StagedRestoreInfo{}, fmt.Errorf("create staged restore temp file: %w", err)
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()

	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return StagedRestoreInfo{}, err
	}
	written, err := io.Copy(tmp, in)
	if err != nil {
		_ = tmp.Close()
		return StagedRestoreInfo{}, fmt.Errorf("copy backup to staged restore: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return StagedRestoreInfo{}, err
	}
	if err := tmp.Close(); err != nil {
		return StagedRestoreInfo{}, err
	}

	staged, err := finalizeStagedRestoreLocked(dir, tmpPath, name, written, meta)
	if err != nil {
		return StagedRestoreInfo{}, err
	}
	cleanup = false
	return staged, nil
}

// StageRestoreFromUpload streams an uploaded SQLite database to disk (capped at maxBytes),
// validates it as a compatible Lune backup, and stages it as pending-restore.db.
func (s *Service) StageRestoreFromUpload(ctx context.Context, r io.Reader, originalName string, maxBytes int64) (StagedRestoreInfo, error) {
	if maxBytes <= 0 {
		maxBytes = MaxBackupUploadBytes
	}

	s.backupMu.Lock()
	defer s.backupMu.Unlock()

	dir, err := s.ensureBackupsDir()
	if err != nil {
		return StagedRestoreInfo{}, err
	}

	tmp, err := os.CreateTemp(dir, ".pending-upload-*.db.tmp")
	if err != nil {
		return StagedRestoreInfo{}, fmt.Errorf("create upload temp file: %w", err)
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()

	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return StagedRestoreInfo{}, err
	}

	written, err := io.Copy(tmp, io.LimitReader(r, maxBytes+1))
	if err != nil {
		_ = tmp.Close()
		return StagedRestoreInfo{}, fmt.Errorf("read backup upload: %w", err)
	}
	if written > maxBytes {
		_ = tmp.Close()
		return StagedRestoreInfo{}, ErrBackupTooLarge
	}
	if written == 0 {
		_ = tmp.Close()
		return StagedRestoreInfo{}, fmt.Errorf("%w: uploaded file is empty", ErrInvalidBackupFile)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return StagedRestoreInfo{}, err
	}
	if err := tmp.Close(); err != nil {
		return StagedRestoreInfo{}, err
	}

	meta, err := store.ValidateBackupFile(ctx, tmpPath)
	if err != nil {
		return StagedRestoreInfo{}, fmt.Errorf("%w: %v", ErrInvalidBackupFile, err)
	}

	staged, err := finalizeStagedRestoreLocked(dir, tmpPath, sanitizeSourceName(originalName), written, meta)
	if err != nil {
		return StagedRestoreInfo{}, err
	}
	cleanup = false
	return staged, nil
}

// CancelStagedRestore removes any pending restore database and sidecar metadata.
func (s *Service) CancelStagedRestore() error {
	s.backupMu.Lock()
	defer s.backupMu.Unlock()

	dir, err := s.backupsDir()
	if err != nil {
		return err
	}
	for _, fname := range []string{store.PendingRestoreFilename, store.PendingRestoreMetaFilename} {
		if rmErr := os.Remove(filepath.Join(dir, fname)); rmErr != nil && !os.IsNotExist(rmErr) {
			return rmErr
		}
	}
	return nil
}

func finalizeStagedRestoreLocked(dir, tmpPath, sourceName string, sizeBytes int64, meta store.BackupMetadata) (StagedRestoreInfo, error) {
	pendingPath := filepath.Join(dir, store.PendingRestoreFilename)
	metaPath := filepath.Join(dir, store.PendingRestoreMetaFilename)

	if err := os.Rename(tmpPath, pendingPath); err != nil {
		return StagedRestoreInfo{}, fmt.Errorf("activate pending restore file: %w", err)
	}
	_ = os.Chmod(pendingPath, 0o600)

	info := StagedRestoreInfo{
		SourceName: sourceName,
		StagedAt:   time.Now().UTC(),
		SizeBytes:  sizeBytes,
		Metadata:   meta,
	}
	if err := writeJSONAtomic(metaPath, info, 0o600); err != nil {
		_ = os.Remove(pendingPath)
		return StagedRestoreInfo{}, fmt.Errorf("write pending restore metadata: %w", err)
	}
	return info, nil
}

func (s *Service) stagedRestoreInfo() *StagedRestoreInfo {
	dir, err := s.backupsDir()
	if err != nil {
		return nil
	}
	pendingPath := filepath.Join(dir, store.PendingRestoreFilename)
	fi, err := os.Stat(pendingPath)
	if err != nil || !fi.Mode().IsRegular() {
		return nil
	}
	metaPath := filepath.Join(dir, store.PendingRestoreMetaFilename)
	if b, readErr := os.ReadFile(metaPath); readErr == nil {
		var info StagedRestoreInfo
		if json.Unmarshal(b, &info) == nil {
			if info.SizeBytes == 0 {
				info.SizeBytes = fi.Size()
			}
			if info.StagedAt.IsZero() {
				info.StagedAt = fi.ModTime().UTC()
			}
			if info.SourceName == "" {
				info.SourceName = store.PendingRestoreFilename
			}
			return &info
		}
	}
	return &StagedRestoreInfo{
		SourceName: store.PendingRestoreFilename,
		StagedAt:   fi.ModTime().UTC(),
		SizeBytes:  fi.Size(),
	}
}

func writeJSONAtomic(destPath string, v any, mode os.FileMode) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	dir := filepath.Dir(destPath)
	tmp, err := os.CreateTemp(dir, ".lune-meta-*.json.tmp")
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
	if _, err := tmp.Write(b); err != nil {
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
	return nil
}

func sanitizeSourceName(raw string) string {
	s := strings.TrimSpace(raw)
	s = strings.ReplaceAll(s, `\`, "/")
	s = filepath.Base(s)
	var b strings.Builder
	for _, r := range s {
		if r >= 0x20 && r != 0x7f && r != '/' && r != '\\' {
			b.WriteRune(r)
		}
	}
	cleaned := strings.TrimSpace(b.String())
	if cleaned == "" || cleaned == "." || cleaned == ".." {
		return "uploaded-backup.db"
	}
	if len(cleaned) > 120 {
		cleaned = cleaned[:120]
	}
	return cleaned
}
