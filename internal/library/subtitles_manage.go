package library

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/LuneServer/lune/internal/store"
)

const MaxSubtitleUploadBytes = 5 << 20 // 5 MiB

var (
	ErrInvalidSubtitle  = errors.New("invalid subtitle file")
	ErrSubtitleNotFound = errors.New("subtitle track not found")
	ErrSubtitleChanged  = errors.New("subtitle files have changed")
	reValidSubtitleLang = regexp.MustCompile(`^[a-z]{2,3}$`)
)

// SetSubtitlesDir sets <DataDir>/subtitles, used as fallback storage when a media
// directory is mounted read-only.
func (s *Service) SetSubtitlesDir(dir string) {
	s.mu.Lock()
	s.subtitlesDir = strings.TrimSpace(dir)
	s.mu.Unlock()
}

func (s *Service) managedSubtitlesDir(itemID string) string {
	s.mu.Lock()
	root := s.subtitlesDir
	s.mu.Unlock()
	if root == "" || itemID == "" {
		return ""
	}
	return filepath.Join(root, itemID)
}

func (s *Service) discoverSubtitlesForItem(itemID, mediaPath string) []SubtitleTrack {
	if extra := s.managedSubtitlesDir(itemID); extra != "" {
		return DiscoverSubtitlesInDirs(mediaPath, extra)
	}
	return DiscoverSubtitles(mediaPath)
}

// NormalizeSubtitleFormat validates and normalizes a subtitle extension/format ("srt", "vtt", "ass", "ssa").
func NormalizeSubtitleFormat(raw string) (string, error) {
	// Return constants rather than the caller's string: the result becomes part of a
	// file name on disk, so it must never carry request data through.
	switch strings.ToLower(strings.TrimPrefix(strings.TrimSpace(raw), ".")) {
	case "srt":
		return "srt", nil
	case "vtt":
		return "vtt", nil
	case "ass":
		return "ass", nil
	case "ssa":
		return "ssa", nil
	default:
		return "", fmt.Errorf("%w: unsupported format %q (allowed: srt, vtt, ass, ssa)", ErrInvalidSubtitle, raw)
	}
}

// NormalizeSubtitleLanguage normalizes a user-supplied language code (2 or 3 ASCII letters) to ISO-639-1 or "und".
func NormalizeSubtitleLanguage(raw string) string {
	code := strings.ToLower(strings.TrimSpace(raw))
	if idx := strings.IndexAny(code, "-_"); idx > 0 {
		code = code[:idx]
	}
	if !reValidSubtitleLang.MatchString(code) {
		return "und"
	}
	return normalizeLang(code)
}

func validateSubtitlePayload(data []byte) error {
	if len(data) == 0 {
		return fmt.Errorf("%w: subtitle file is empty", ErrInvalidSubtitle)
	}
	if len(data) > MaxSubtitleUploadBytes {
		return fmt.Errorf("%w: subtitle file exceeds 5 MiB limit", ErrInvalidSubtitle)
	}
	// Reject binary payloads containing NUL bytes unless UTF-16 BOM is present.
	hasUTF16BOM := len(data) >= 2 && ((data[0] == 0xFF && data[1] == 0xFE) || (data[0] == 0xFE && data[1] == 0xFF))
	if !hasUTF16BOM && bytes.IndexByte(data, 0) >= 0 {
		return fmt.Errorf("%w: subtitle file appears to be binary", ErrInvalidSubtitle)
	}
	return nil
}

func buildSidecarSubtitleName(mediaPath, lang string, forced, sdh bool, format string, suffixNum int) string {
	stem := strings.TrimSuffix(filepath.Base(mediaPath), filepath.Ext(mediaPath))
	parts := []string{stem}
	if lang != "" && lang != "und" {
		parts = append(parts, lang)
	}
	if forced {
		parts = append(parts, "forced")
	}
	if sdh {
		parts = append(parts, "sdh")
	}
	if suffixNum > 1 {
		parts = append(parts, fmt.Sprintf("%d", suffixNum))
	}
	return strings.Join(parts, ".") + "." + format
}

// safeSubtitleFileName returns name if it is a single plain file name (no directory
// separators, no "." or ".." and no leading dot), and false otherwise.
func safeSubtitleFileName(name string) (string, bool) {
	base := filepath.Base(name)
	if base != name || base == "." || base == ".." || strings.HasPrefix(base, ".") || strings.ContainsAny(base, `/\`) {
		return "", false
	}
	return base, true
}

func writeFileAtomic(dir, name string, data []byte) (string, error) {
	safeName, ok := safeSubtitleFileName(name)
	if !ok {
		return "", fmt.Errorf("%w: unsafe subtitle path", ErrInvalidSubtitle)
	}
	target := filepath.Join(dir, safeName)
	if !isSubpath(dir, target) {
		return "", fmt.Errorf("%w: unsafe subtitle path", ErrInvalidSubtitle)
	}
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return "", err
	}
	tmp, err := os.CreateTemp(dir, ".lune-sub-*.tmp")
	if err != nil {
		return "", err
	}
	tmpPath := tmp.Name()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return "", err
	}
	if err := tmp.Chmod(0o644); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return "", err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return "", err
	}
	if err := os.Rename(tmpPath, target); err != nil {
		_ = os.Remove(tmpPath)
		return "", err
	}
	return target, nil
}

func chooseAvailableSubtitleName(dir, mediaPath, lang string, forced, sdh bool, format string) string {
	for n := 1; n <= 99; n++ {
		name := buildSidecarSubtitleName(mediaPath, lang, forced, sdh, format, n)
		if _, err := os.Stat(filepath.Join(dir, name)); errors.Is(err, os.ErrNotExist) {
			return name
		}
	}
	return buildSidecarSubtitleName(mediaPath, lang, forced, sdh, format, 100)
}

// SaveSidecarSubtitle writes a validated subtitle file alongside the item's media file
// (falling back to <DataDir>/subtitles/<itemID>/ if the media directory is read-only),
// refreshes subtitles_json and sidecar_sig in SQLite, and returns the updated item and track.
func (s *Service) SaveSidecarSubtitle(ctx context.Context, itemID, format, language string, forced, sdh bool, data []byte) (store.MediaItem, SubtitleTrack, error) {
	normFmt, err := NormalizeSubtitleFormat(format)
	if err != nil {
		return store.MediaItem{}, SubtitleTrack{}, err
	}
	if err := validateSubtitlePayload(data); err != nil {
		return store.MediaItem{}, SubtitleTrack{}, err
	}
	lang := NormalizeSubtitleLanguage(language)

	item, err := s.store.GetMediaItem(ctx, itemID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return store.MediaItem{}, SubtitleTrack{}, ErrNotFound
		}
		return store.MediaItem{}, SubtitleTrack{}, err
	}
	if strings.TrimSpace(item.FilePath) == "" {
		return store.MediaItem{}, SubtitleTrack{}, fmt.Errorf("%w: media item has no file path", ErrInvalidSubtitle)
	}

	mediaDir := filepath.Dir(item.FilePath)
	name := chooseAvailableSubtitleName(mediaDir, item.FilePath, lang, forced, sdh, normFmt)
	writtenPath, writeErr := writeFileAtomic(mediaDir, name, data)
	if writeErr != nil {
		fallbackDir := s.managedSubtitlesDir(item.ID)
		if fallbackDir == "" {
			return store.MediaItem{}, SubtitleTrack{}, fmt.Errorf("write sidecar subtitle: %w", writeErr)
		}
		fallbackName := chooseAvailableSubtitleName(fallbackDir, item.FilePath, lang, forced, sdh, normFmt)
		writtenPath, err = writeFileAtomic(fallbackDir, fallbackName, data)
		if err != nil {
			return store.MediaItem{}, SubtitleTrack{}, fmt.Errorf("write managed subtitle: %w", err)
		}
	}

	updatedItem, tracks, err := s.refreshItemSubtitles(ctx, item)
	if err != nil {
		return store.MediaItem{}, SubtitleTrack{}, err
	}
	cleanWritten := filepath.Clean(writtenPath)
	for _, tr := range tracks {
		if filepath.Clean(tr.Path) == cleanWritten {
			return updatedItem, tr, nil
		}
	}
	return updatedItem, SubtitleTrack{
		Language: lang,
		Label:    formatSubtitleLabel(lang, forced, sdh, false),
		Format:   normFmt,
		Forced:   forced,
		SDH:      sdh,
		Path:     writtenPath,
	}, nil
}

// DeleteSidecarSubtitle removes a sidecar subtitle file belonging to itemID and updates SQLite.
// Track indexes move when files are added or removed, so a caller that showed someone a file name
// passes it as fileName: another file at that index is left alone. Empty skips the check.
func (s *Service) DeleteSidecarSubtitle(ctx context.Context, itemID string, trackIndex int, fileName string) (store.MediaItem, error) {
	item, err := s.store.GetMediaItem(ctx, itemID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return store.MediaItem{}, ErrNotFound
		}
		return store.MediaItem{}, err
	}

	var tracks []SubtitleTrack
	if item.SubtitlesJSON != "" {
		_ = json.Unmarshal([]byte(item.SubtitlesJSON), &tracks)
	}
	var target *SubtitleTrack
	for i := range tracks {
		if tracks[i].Index == trackIndex {
			target = &tracks[i]
			break
		}
	}
	if target == nil || target.Path == "" {
		return store.MediaItem{}, ErrSubtitleNotFound
	}
	if fileName != "" && filepath.Base(target.Path) != fileName {
		return store.MediaItem{}, ErrSubtitleChanged
	}

	cleanPath := filepath.Clean(target.Path)
	mediaDir := filepath.Clean(filepath.Dir(item.FilePath))
	managedDir := s.managedSubtitlesDir(item.ID)
	allowed := isSubpath(mediaDir, cleanPath) || (managedDir != "" && isSubpath(filepath.Clean(managedDir), cleanPath))
	if !allowed || !isSubtitleExt(cleanPath) {
		return store.MediaItem{}, fmt.Errorf("%w: refusing to delete file outside item subtitle directories", ErrInvalidSubtitle)
	}

	if err := os.Remove(cleanPath); err != nil && !errors.Is(err, os.ErrNotExist) {
		return store.MediaItem{}, fmt.Errorf("delete sidecar subtitle: %w", err)
	}
	updatedItem, _, err := s.refreshItemSubtitles(ctx, item)
	return updatedItem, err
}

func (s *Service) refreshItemSubtitles(ctx context.Context, item store.MediaItem) (store.MediaItem, []SubtitleTrack, error) {
	tracks := s.discoverSubtitlesForItem(item.ID, item.FilePath)
	subJSON := "[]"
	if len(tracks) > 0 {
		if b, err := json.Marshal(tracks); err == nil {
			subJSON = string(b)
		}
	}
	itemRoot := ""
	if lib, err := s.store.GetLibrary(ctx, item.LibraryID); err == nil {
		itemRoot = matchingRoot(lib, item.FilePath)
	}
	sig := sidecarSignature(itemRoot, item.FilePath, diskSidecars{})
	if err := s.store.UpdateMediaItemSubtitles(ctx, item.ID, subJSON, sig); err != nil {
		return store.MediaItem{}, nil, err
	}
	item.SubtitlesJSON = subJSON
	item.SidecarSig = sig
	return item, tracks, nil
}
