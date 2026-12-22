package library

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"

	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/store"
)

var (
	ErrNotFound      = errors.New("library or item not found")
	ErrAlreadyExists = errors.New("library path already registered")
	ErrInvalidPath   = errors.New("invalid library root path")
	ErrScanRunning   = errors.New("library scan already in progress")
)

// ScanStatus tracks live or last-completed scan metrics for a library.
type ScanStatus struct {
	LibraryID string `json:"library_id"`
	Running   bool   `json:"running"`
	// Scanned counts candidate files fully handled so far (unchanged files skipped, plus
	// new/modified files once probed or failed). Scanned/Total is the scan progress.
	Scanned int `json:"scanned"`
	// Total is the number of candidate media files found for this scan. It is 0 until the
	// directory walk finishes, so clients should treat 0 on a running scan as indeterminate.
	Total     int    `json:"total"`
	Added     int    `json:"added"`
	Updated   int    `json:"updated"`
	Removed   int    `json:"removed"`
	Skipped   int    `json:"skipped"`
	Errors    int    `json:"errors"`
	LastError string `json:"last_error,omitempty"`
	// ErrorSamples holds the first few distinct failures (path + reason) so admins can see why a scan reported errors.
	ErrorSamples []ScanError `json:"error_samples,omitempty"`
	TargetPath   string      `json:"target_path,omitempty"`
	StartedAt    *time.Time  `json:"started_at,omitempty"`
	FinishedAt   *time.Time  `json:"finished_at,omitempty"`
}

// ScanError describes a single file (or batch) that failed to probe or index.
type ScanError struct {
	Path    string `json:"path,omitempty"`
	Message string `json:"message"`
}

const (
	maxScanErrorSamples = 10
	maxLibraryRootPaths = 50
	libraryLastScansKey = "library_last_scans"
	// CurrentMetadataVersion is bumped whenever parser, scanner, or enricher logic changes
	// (e.g. credits, cast, content rating, release date, IMDb IDs, or Sonarr/TV year & group parsing)
	// so incremental scans and startup backfill automatically upgrade previously indexed items.
	// v4: TMDB episode names replace filename-derived episode titles, and fallback titles drop
	// release junk and leading episode numbers.
	// (Editions and version_group_key are filled in by BackfillVersionGroups, a path-only pass,
	// rather than a metadata version bump, which would re-probe and re-enrich every file.)
	CurrentMetadataVersion = 4
)

// Service coordinates media library configuration, incremental scanning, and catalog queries.
type Service struct {
	store    *store.Store
	prober   metadata.Prober
	enricher metadata.Enricher
	watcher  *Watcher
	logger   *slog.Logger

	mu    sync.Mutex
	scans map[string]*ScanStatus
	// finishedScans keeps each library's last finished scan, also while a new one is running.
	finishedScans map[string]ScanStatus
	// persistMu keeps saved scan statuses in order: the newest snapshot is written last.
	persistMu   sync.Mutex
	warnedNoFFP bool
	// onMediaChanged runs after a scan that indexed new or modified media files.
	onMediaChanged func(itemIDs []string)
	// onMediaAdded runs after a scan that added one or more brand-new media items.
	onMediaAdded func(lib store.Library, items []store.MediaItem, totalAdded int)
	// onRequestsAvailable runs when scanned media marks one or more media requests available.
	onRequestsAvailable func(reqs []store.MediaRequestWithUser)
	// onScanCompleted runs after a scan finishes with the final ScanStatus snapshot.
	onScanCompleted func(libraryID string, status ScanStatus)
	// artworkDir is <DataDir>/artwork; uploaded images go to its custom/ folder.
	artworkDir string
	// subtitlesDir is <DataDir>/subtitles; fallback storage for uploaded subtitles
	// when a media directory is mounted read-only.
	subtitlesDir string
	// now overrides the clock for TMDB title re-checks in tests; nil is time.Now.
	now func() time.Time
	// collectionBackfillRunning keeps BackfillTMDBCollections to one run at a time.
	collectionBackfillRunning atomic.Bool
}

// NewService creates a library & scanning service.
func NewService(s *store.Store, prober metadata.Prober, logger *slog.Logger) *Service {
	if prober == nil {
		prober = metadata.NewFFProbe()
	}
	if logger == nil {
		logger = slog.Default()
	}
	svc := &Service{
		store:         s,
		prober:        prober,
		logger:        logger,
		scans:         make(map[string]*ScanStatus),
		finishedScans: make(map[string]ScanStatus),
	}
	svc.loadPersistedScans()
	return svc
}

func (s *Service) loadPersistedScans() {
	if s.store == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	raw, err := s.store.GetSetting(ctx, libraryLastScansKey)
	if err != nil || strings.TrimSpace(raw) == "" {
		return
	}
	var saved map[string]ScanStatus
	if json.Unmarshal([]byte(raw), &saved) != nil || len(saved) == 0 {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, st := range saved {
		if id == "" || st.FinishedAt == nil || st.FinishedAt.IsZero() {
			continue
		}
		cp := st
		cp.LibraryID = id
		cp.Running = false
		s.scans[id] = &cp
		s.finishedScans[id] = cp
	}
}

func (s *Service) persistScans(ctx context.Context) {
	if s.store == nil {
		return
	}
	s.persistMu.Lock()
	defer s.persistMu.Unlock()
	s.mu.Lock()
	snapshot := maps.Clone(s.finishedScans)
	s.mu.Unlock()
	raw, err := json.Marshal(snapshot)
	if err != nil {
		return
	}
	persistCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if err := s.store.SetSetting(persistCtx, libraryLastScansKey, string(raw)); err != nil && s.logger != nil {
		s.logger.Warn("failed to persist library scan statuses", "error", err)
	}
}

// SetEnricher attaches an optional remote metadata enricher (e.g. TMDB).
func (s *Service) SetEnricher(e metadata.Enricher) {
	s.mu.Lock()
	s.enricher = e
	s.mu.Unlock()
}

// HasEnricher reports whether a remote metadata enricher is configured.
func (s *Service) HasEnricher() bool {
	return s.enricher != nil
}

// BackfillStaleLibraries scans enrichable libraries that contain items indexed under an older
// metadata schema version (or before an enricher was configured).
func (s *Service) BackfillStaleLibraries(ctx context.Context) error {
	if s.enricher == nil {
		return nil
	}
	libIDs, err := s.store.ListLibrariesNeedingMetadataBackfill(ctx, CurrentMetadataVersion)
	if err != nil {
		return err
	}
	for _, libID := range libIDs {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		s.logger.Info("backfilling rich metadata for library", "library_id", libID, "target_version", CurrentMetadataVersion)
		if _, err := s.ScanSync(ctx, libID, false); err != nil && !errors.Is(err, ErrScanRunning) {
			s.logger.Warn("metadata backfill scan failed", "library_id", libID, "error", err)
		}
	}
	return nil
}

// versionGroupsBackfillKey records in server_settings which version of the edition /
// version_group_key rules the catalog was last backfilled with. Bump versionGroupsBackfillRev
// when ParseMediaPath's edition parsing or store.ComputeVersionGroupKey changes.
const (
	versionGroupsBackfillKey = "version_groups_backfill"
	versionGroupsBackfillRev = "2"
)

// BackfillVersionGroups recomputes edition and version_group_key for every movie and episode
// from the stored path and IDs (no ffprobe, no TMDB), once per rules revision. Scans and
// refreshes keep them current afterwards. A locked edition is kept.
func (s *Service) BackfillVersionGroups(ctx context.Context) error {
	if rev, err := s.store.GetSetting(ctx, versionGroupsBackfillKey); err == nil && rev == versionGroupsBackfillRev {
		return nil
	}
	rows, err := s.store.ListVersionGroupBackfillRows(ctx)
	if err != nil {
		return err
	}
	var updates []store.VersionGroupUpdate
	for _, r := range rows {
		item := r.Item
		if !slices.Contains(item.LockedFields, FieldEdition) {
			root := matchingRootFromPaths(r.AllPaths(), item.FilePath)
			item.Edition = ParseMediaPath(root, item.FilePath, r.LibKind).Edition
		}
		key := store.ComputeVersionGroupKey(item)
		if item.Edition != r.OldEdition || key != r.OldKey {
			updates = append(updates, store.VersionGroupUpdate{ID: item.ID, Edition: item.Edition, Key: key})
		}
	}
	if err := s.store.ApplyVersionGroupUpdates(ctx, updates); err != nil {
		return err
	}
	if len(updates) > 0 {
		s.logger.Info("backfilled editions and version groups", "items", len(rows), "updated", len(updates))
	}
	return s.store.SetSetting(ctx, versionGroupsBackfillKey, versionGroupsBackfillRev)
}

// SetMediaChangedHook registers fn to run (on the scan goroutine, after the scan has finished)
// whenever a scan indexes new files or files whose size or mtime changed, passing those items'
// IDs. Metadata-only re-indexing does not call it.
func (s *Service) SetMediaChangedHook(fn func(itemIDs []string)) {
	s.mu.Lock()
	s.onMediaChanged = fn
	s.mu.Unlock()
}

// SetMediaAddedHook registers fn to run after a scan adds one or more new media items.
// items holds up to 50 representative newly added items; totalAdded is the exact count.
func (s *Service) SetMediaAddedHook(fn func(lib store.Library, items []store.MediaItem, totalAdded int)) {
	s.mu.Lock()
	s.onMediaAdded = fn
	s.mu.Unlock()
}

// SetRequestsAvailableHook registers fn to run whenever scanned items fulfill pending/approved requests.
func (s *Service) SetRequestsAvailableHook(fn func(reqs []store.MediaRequestWithUser)) {
	s.mu.Lock()
	s.onRequestsAvailable = fn
	s.mu.Unlock()
}

// SetScanCompletedHook registers fn to run on the scan goroutine after a library scan finishes,
// receiving the library ID and final scan status.
func (s *Service) SetScanCompletedHook(fn func(libraryID string, status ScanStatus)) {
	s.mu.Lock()
	s.onScanCompleted = fn
	s.mu.Unlock()
}

// SetWatcher binds the background filesystem watcher so library changes refresh watched paths.
func (s *Service) SetWatcher(w *Watcher) {
	s.watcher = w
}

func (s *Service) CreateLibrary(ctx context.Context, name, kind, rootPath string) (store.Library, error) {
	return s.CreateLibraryWithConfig(ctx, name, kind, []string{rootPath}, nil)
}

// CreateLibraryWithConfig registers a library with one or more root folders and optional ignore patterns.
func (s *Service) CreateLibraryWithConfig(ctx context.Context, name, kind string, paths []string, ignorePatterns []string) (store.Library, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return store.Library{}, fmt.Errorf("%w: name is required", ErrInvalidPath)
	}
	cleanPaths, err := s.validateLibraryPaths(ctx, "", paths)
	if err != nil {
		return store.Library{}, err
	}
	cleanIgnores, err := validateIgnorePatterns(ignorePatterns)
	if err != nil {
		return store.Library{}, err
	}

	lib := store.Library{
		ID:              uuid.NewString(),
		Name:            name,
		Kind:            kind,
		RootPath:        cleanPaths[0],
		AdditionalPaths: cleanPaths[1:],
		IgnorePatterns:  cleanIgnores,
	}
	if err := s.store.CreateLibrary(ctx, lib); err != nil {
		if errors.Is(err, store.ErrAlreadyExists) {
			return store.Library{}, ErrAlreadyExists
		}
		return store.Library{}, err
	}
	s.watcher.NotifyLibrariesChanged()
	return s.store.GetLibrary(ctx, lib.ID)
}

// UpdateLibrary updates a library's name, root folders, and per-library ignore patterns,
// refreshing filesystem watches afterwards.
func (s *Service) UpdateLibrary(ctx context.Context, id, name string, paths []string, ignorePatterns []string) (store.Library, error) {
	lib, err := s.GetLibrary(ctx, id)
	if err != nil {
		return store.Library{}, err
	}
	name = strings.TrimSpace(name)
	if name == "" {
		return store.Library{}, fmt.Errorf("%w: name is required", ErrInvalidPath)
	}
	cleanPaths, err := s.validateLibraryPaths(ctx, id, paths)
	if err != nil {
		return store.Library{}, err
	}
	cleanIgnores, err := validateIgnorePatterns(ignorePatterns)
	if err != nil {
		return store.Library{}, err
	}

	lib.Name = name
	lib.RootPath = cleanPaths[0]
	lib.AdditionalPaths = cleanPaths[1:]
	lib.IgnorePatterns = cleanIgnores

	if err := s.store.UpdateLibrary(ctx, lib); err != nil {
		if errors.Is(err, store.ErrAlreadyExists) {
			return store.Library{}, ErrAlreadyExists
		}
		if errors.Is(err, store.ErrNotFound) {
			return store.Library{}, ErrNotFound
		}
		return store.Library{}, err
	}
	s.watcher.NotifyLibrariesChanged()
	return s.store.GetLibrary(ctx, id)
}

func (s *Service) validateLibraryPaths(ctx context.Context, excludeLibID string, rawPaths []string) ([]string, error) {
	if len(rawPaths) == 0 {
		return nil, fmt.Errorf("%w: at least one folder path is required", ErrInvalidPath)
	}
	cleanPaths := make([]string, 0, len(rawPaths))
	seen := make(map[string]struct{}, len(rawPaths))
	for _, raw := range rawPaths {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			return nil, fmt.Errorf("%w: folder path cannot be empty", ErrInvalidPath)
		}
		if !filepath.IsAbs(trimmed) {
			return nil, fmt.Errorf("%w: folder path must be absolute: %s", ErrInvalidPath, trimmed)
		}
		clean := filepath.Clean(trimmed)
		if _, dup := seen[clean]; dup {
			continue
		}
		seen[clean] = struct{}{}
		cleanPaths = append(cleanPaths, clean)
	}
	if len(cleanPaths) == 0 {
		return nil, fmt.Errorf("%w: at least one folder path is required", ErrInvalidPath)
	}
	if len(cleanPaths) > maxLibraryRootPaths {
		return nil, fmt.Errorf("%w: at most %d root folders are allowed per library", ErrInvalidPath, maxLibraryRootPaths)
	}
	for _, p := range cleanPaths {
		info, err := os.Stat(p)
		if err != nil || !info.IsDir() {
			return nil, fmt.Errorf("%w: directory does not exist: %s", ErrInvalidPath, p)
		}
		f, err := os.Open(p)
		if err != nil {
			return nil, fmt.Errorf("%w: directory is not readable: %s", ErrInvalidPath, p)
		}
		_ = f.Close()
	}
	// Reject nested/overlapping roots within the same library so files are never double-walked.
	for i := 0; i < len(cleanPaths); i++ {
		for j := 0; j < len(cleanPaths); j++ {
			if i == j {
				continue
			}
			if isSubpath(cleanPaths[i], cleanPaths[j]) {
				return nil, fmt.Errorf("%w: overlapping folders %s and %s in the same library", ErrInvalidPath, cleanPaths[i], cleanPaths[j])
			}
		}
	}
	// Reject duplicate roots already assigned to another library.
	existingLibs, err := s.store.ListLibraries(ctx)
	if err != nil {
		return nil, err
	}
	for _, other := range existingLibs {
		if other.ID == excludeLibID {
			continue
		}
		for _, op := range other.AllPaths() {
			if _, conflict := seen[op]; conflict {
				return nil, fmt.Errorf("%w: %s is already registered to library %q", ErrAlreadyExists, op, other.Name)
			}
		}
	}
	return cleanPaths, nil
}

func validateIgnorePatterns(raw []string) ([]string, error) {
	out := make([]string, 0, len(raw))
	for _, p := range raw {
		trimmed := strings.TrimSpace(strings.TrimSuffix(p, "\r"))
		if trimmed == "" {
			continue
		}
		if len(trimmed) > MaxIgnorePatternLength {
			return nil, fmt.Errorf("%w: ignore pattern exceeds %d characters", ErrInvalidPath, MaxIgnorePatternLength)
		}
		out = append(out, trimmed)
		if len(out) > MaxLibraryIgnorePatterns {
			return nil, fmt.Errorf("%w: at most %d ignore patterns are allowed per library", ErrInvalidPath, MaxLibraryIgnorePatterns)
		}
	}
	return out, nil
}

// matchingRoot returns the specific configured root folder of lib that contains filePath,
// falling back to lib.RootPath when no root matches.
func matchingRoot(lib store.Library, filePath string) string {
	return matchingRootFromPaths(lib.AllPaths(), filePath)
}

func matchingRootFromPaths(paths []string, filePath string) string {
	cleanFile := filepath.Clean(filePath)
	best := ""
	for _, r := range paths {
		cleanRoot := filepath.Clean(r)
		if isSubpath(cleanRoot, cleanFile) && len(cleanRoot) > len(best) {
			best = cleanRoot
		}
	}
	if best != "" {
		return best
	}
	if len(paths) > 0 {
		return filepath.Clean(paths[0])
	}
	return ""
}

func (s *Service) ListLibraries(ctx context.Context) ([]store.Library, error) {
	return s.store.ListLibraries(ctx)
}

func (s *Service) ListLibrariesFiltered(ctx context.Context, allowedIDs []string, restrict bool) ([]store.Library, error) {
	return s.store.ListLibrariesFiltered(ctx, allowedIDs, restrict)
}

func (s *Service) GetLibrary(ctx context.Context, id string) (store.Library, error) {
	lib, err := s.store.GetLibrary(ctx, id)
	if errors.Is(err, store.ErrNotFound) {
		return store.Library{}, ErrNotFound
	}
	return lib, err
}

func (s *Service) DeleteLibrary(ctx context.Context, id string) error {
	err := s.store.DeleteLibrary(ctx, id)
	if errors.Is(err, store.ErrNotFound) {
		return ErrNotFound
	}
	if err == nil {
		removed := false
		s.mu.Lock()
		if st, ok := s.scans[id]; ok && !st.Running {
			delete(s.scans, id)
			delete(s.finishedScans, id)
			removed = true
		}
		s.mu.Unlock()
		if removed {
			s.persistScans(ctx)
		}
	}
	s.watcher.NotifyLibrariesChanged()
	return err
}

func (s *Service) ListItems(ctx context.Context, f store.MediaListFilter) ([]store.MediaItem, int, error) {
	return s.store.ListMediaItems(ctx, f)
}

// ItemLetters indexes the titles ListItems lists for f by first letter; nil unless sorted by title.
func (s *Service) ItemLetters(ctx context.Context, f store.MediaListFilter) ([]store.TitleLetter, error) {
	return s.store.MediaItemLetters(ctx, f)
}

func (s *Service) GetLibraryFacets(ctx context.Context, libraryID string) (store.LibraryFacets, error) {
	return s.store.GetLibraryFacets(ctx, libraryID)
}

func (s *Service) GetItem(ctx context.Context, id string) (store.MediaItem, error) {
	item, err := s.store.GetMediaItem(ctx, id)
	if errors.Is(err, store.ErrNotFound) {
		return store.MediaItem{}, ErrNotFound
	}
	return item, err
}

func (s *Service) ListItemVersions(ctx context.Context, libraryID, versionGroupKey string) ([]store.MediaItem, error) {
	return s.store.ListMediaItemVersions(ctx, libraryID, versionGroupKey)
}

// GetPersonPhoto lazily fetches and caches a cast/crew headshot via the configured enricher.
func (s *Service) GetPersonPhoto(ctx context.Context, filename string) (string, error) {
	fetcher, ok := s.enricher.(metadata.PersonArtFetcher)
	if !ok || fetcher == nil {
		return "", ErrNotFound
	}
	clean := strings.TrimPrefix(strings.TrimSpace(filename), "/")
	if clean == "" || strings.Contains(clean, "/") || strings.Contains(clean, "\\") || strings.Contains(clean, "..") {
		return "", ErrNotFound
	}
	indexed, err := s.store.HasIndexedPersonPhoto(ctx, clean)
	if err != nil {
		return "", err
	}
	if !indexed {
		return "", ErrNotFound
	}
	p, err := fetcher.FetchPersonPhoto(ctx, "/"+clean)
	if err != nil {
		if errors.Is(err, metadata.ErrArtworkNotFound) {
			return "", ErrNotFound
		}
		return "", err
	}
	return p, nil
}

// ResolveArtwork ensures a media item's poster or backdrop file exists on disk,
// lazily fetching sharded TMDB artwork (such as episode stills or backdrops) on first access.
func (s *Service) ResolveArtwork(ctx context.Context, artPath string) (string, error) {
	if artPath == "" {
		return "", ErrNotFound
	}
	if info, err := os.Stat(artPath); err == nil && !info.IsDir() && info.Size() > 0 {
		return artPath, nil
	}
	fetcher, ok := s.enricher.(metadata.LazyArtFetcher)
	if !ok || fetcher == nil {
		return "", ErrNotFound
	}
	p, err := fetcher.EnsureArtwork(ctx, artPath)
	if err != nil {
		if errors.Is(err, metadata.ErrArtworkNotFound) {
			return "", ErrNotFound
		}
		return "", err
	}
	return p, nil
}

// GetScanStatus returns the current or most recent scan state for a library.
func (s *Service) GetScanStatus(libraryID string) ScanStatus {
	s.mu.Lock()
	defer s.mu.Unlock()
	if st, ok := s.scans[libraryID]; ok {
		cp := *st
		if len(st.ErrorSamples) > 0 {
			cp.ErrorSamples = append([]ScanError(nil), st.ErrorSamples...)
		}
		return cp
	}
	return ScanStatus{LibraryID: libraryID}
}

// HasRunningScan reports whether any library currently has an active scan in progress.
func (s *Service) HasRunningScan() bool {
	if s == nil {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, st := range s.scans {
		if st.Running {
			return true
		}
	}
	return false
}

// StartScanAsync launches a background full library scan.
func (s *Service) StartScanAsync(ctx context.Context, libraryID string, force bool) (ScanStatus, error) {
	return s.StartPathScanAsync(ctx, libraryID, "", force)
}

// StartPathScanAsync launches a background library scan, optionally scoped to a single file
// or subfolder inside one of the library's root folders.
func (s *Service) StartPathScanAsync(ctx context.Context, libraryID, rawTargetPath string, force bool) (ScanStatus, error) {
	lib, err := s.GetLibrary(ctx, libraryID)
	if err != nil {
		return ScanStatus{}, err
	}
	targetPath, targetRoot, err := resolveScanTargetPath(lib.AllPaths(), rawTargetPath)
	if err != nil {
		return ScanStatus{}, err
	}
	st, err := s.beginScan(lib.ID, targetPath)
	if err != nil {
		return ScanStatus{}, err
	}
	go func() {
		bgCtx := context.WithoutCancel(ctx)
		_ = s.runScan(bgCtx, lib, force, targetPath, targetRoot)
	}()
	return st, nil
}

// ScanSync executes a full library scan synchronously and returns the final metrics.
func (s *Service) ScanSync(ctx context.Context, libraryID string, force bool) (ScanStatus, error) {
	return s.ScanPathSync(ctx, libraryID, "", force)
}

// ScanPathSync executes a library scan synchronously, optionally scoped to a single file
// or subfolder inside one of the library's root folders.
func (s *Service) ScanPathSync(ctx context.Context, libraryID, rawTargetPath string, force bool) (ScanStatus, error) {
	// Detach from the request context: a browser navigating away (or a proxy timeout) must not
	// cancel the scan midway and fail in-flight DB batches.
	ctx = context.WithoutCancel(ctx)
	lib, err := s.GetLibrary(ctx, libraryID)
	if err != nil {
		return ScanStatus{}, err
	}
	targetPath, targetRoot, err := resolveScanTargetPath(lib.AllPaths(), rawTargetPath)
	if err != nil {
		return ScanStatus{}, err
	}
	if _, err := s.beginScan(lib.ID, targetPath); err != nil {
		return ScanStatus{}, err
	}
	err = s.runScan(ctx, lib, force, targetPath, targetRoot)
	return s.GetScanStatus(lib.ID), err
}

func resolveScanTargetPath(roots []string, rawTarget string) (string, string, error) {
	trimmed := strings.TrimSpace(rawTarget)
	if trimmed == "" {
		return "", "", nil
	}
	if len(roots) == 0 {
		return "", "", fmt.Errorf("%w: library has no root folders", ErrInvalidPath)
	}

	cleanRoots := make([]string, 0, len(roots))
	for _, r := range roots {
		abs, err := filepath.Abs(r)
		if err != nil {
			continue
		}
		cleanRoots = append(cleanRoots, filepath.Clean(abs))
	}
	if len(cleanRoots) == 0 {
		return "", "", fmt.Errorf("%w: invalid library root", ErrInvalidPath)
	}

	verifySymlinkContainment := func(rootAbs, targetAbs string) error {
		if _, statErr := os.Lstat(targetAbs); statErr == nil {
			evalRoot, errR := filepath.EvalSymlinks(rootAbs)
			evalTarget, errT := filepath.EvalSymlinks(targetAbs)
			if errR == nil && errT == nil {
				evalRel, errRel := filepath.Rel(evalRoot, evalTarget)
				if errRel != nil || evalRel == ".." || strings.HasPrefix(evalRel, ".."+string(filepath.Separator)) || filepath.IsAbs(evalRel) {
					return fmt.Errorf("%w: scan path escapes library root via symlink", ErrInvalidPath)
				}
			}
		}
		return nil
	}

	if filepath.IsAbs(trimmed) {
		targetAbs := filepath.Clean(trimmed)
		// Prefer the most specific matching root folder.
		matchedRoot := ""
		for _, rootAbs := range cleanRoots {
			rel, err := filepath.Rel(rootAbs, targetAbs)
			if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
				continue
			}
			if len(rootAbs) > len(matchedRoot) {
				matchedRoot = rootAbs
			}
		}
		if matchedRoot == "" {
			return "", "", fmt.Errorf("%w: scan path must reside inside a library root", ErrInvalidPath)
		}
		if err := verifySymlinkContainment(matchedRoot, targetAbs); err != nil {
			return "", "", err
		}
		if targetAbs == matchedRoot && len(cleanRoots) == 1 {
			return "", "", nil
		}
		return targetAbs, matchedRoot, nil
	}

	// Relative path: reject leading traversal and resolve against the first root where it exists,
	// falling back to the primary root (so deleted relative paths can still be pruned).
	firstRoot := cleanRoots[0]
	var fallbackTarget string
	for i, rootAbs := range cleanRoots {
		candidate := filepath.Clean(filepath.Join(rootAbs, trimmed))
		rel, err := filepath.Rel(rootAbs, candidate)
		if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
			return "", "", fmt.Errorf("%w: scan path must reside inside a library root", ErrInvalidPath)
		}
		if i == 0 {
			fallbackTarget = candidate
		}
		if _, statErr := os.Lstat(candidate); statErr == nil {
			if err := verifySymlinkContainment(rootAbs, candidate); err != nil {
				return "", "", err
			}
			if candidate == rootAbs && len(cleanRoots) == 1 {
				return "", "", nil
			}
			return candidate, rootAbs, nil
		}
	}
	if fallbackTarget == firstRoot && len(cleanRoots) == 1 {
		return "", "", nil
	}
	return fallbackTarget, firstRoot, nil
}

func (s *Service) beginScan(libraryID, targetPath string) (ScanStatus, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if cur, ok := s.scans[libraryID]; ok && cur.Running {
		return ScanStatus{}, ErrScanRunning
	}
	now := time.Now().UTC()
	st := &ScanStatus{
		LibraryID:  libraryID,
		Running:    true,
		TargetPath: targetPath,
		StartedAt:  &now,
	}
	s.scans[libraryID] = st
	return *st, nil
}

type discoveredFile struct {
	rootPath       string
	path           string
	size           int64
	mtime          int64
	isNew          bool
	fileChanged    bool // new, or size/mtime differ from the indexed fingerprint
	id             string
	existingTMDBID string
	hasLocks       bool // the indexed item has admin-locked metadata fields
	// sidecarSig is the signature of the file's sidecars now; storedSidecarSig the indexed one.
	sidecarSig       string
	storedSidecarSig string
	// titlePendingSince is the indexed item's pending time (nil when not waiting for a TMDB name).
	titlePendingSince *time.Time
}

const maxAddedNotificationSamples = 50

func (s *Service) runScan(ctx context.Context, lib store.Library, force bool, targetPath, targetRoot string) error {
	// changedIDs lists saved items whose file is new or changed on disk (not
	// metadata-only updates), so per-item maintenance can run for them right away.
	// addedItems captures up to maxAddedNotificationSamples newly added items for notifications.
	var (
		changedMu  sync.Mutex
		changedIDs []string
		addedItems []store.MediaItem
	)
	defer func() {
		var (
			finalStatus ScanStatus
			hasStatus   bool
		)
		s.mu.Lock()
		if st, ok := s.scans[lib.ID]; ok {
			now := time.Now().UTC()
			st.Running = false
			st.FinishedAt = &now
			finalStatus = *st
			finalStatus.ErrorSamples = slices.Clone(st.ErrorSamples)
			s.finishedScans[lib.ID] = finalStatus
			hasStatus = true
		}
		hook := s.onMediaChanged
		addedHook := s.onMediaAdded
		scanHook := s.onScanCompleted
		s.mu.Unlock()
		changedMu.Lock()
		ids := changedIDs
		addedSample := addedItems
		changedMu.Unlock()
		if hasStatus {
			// The library may have been deleted while it was being scanned.
			if _, err := s.store.GetLibrary(context.WithoutCancel(ctx), lib.ID); errors.Is(err, store.ErrNotFound) {
				s.mu.Lock()
				delete(s.scans, lib.ID)
				delete(s.finishedScans, lib.ID)
				s.mu.Unlock()
			}
			s.persistScans(ctx)
		}
		if hook != nil && len(ids) > 0 {
			hook(ids)
		}
		if addedHook != nil && hasStatus && finalStatus.Added > 0 {
			addedHook(lib, addedSample, finalStatus.Added)
		}
		if scanHook != nil && hasStatus {
			scanHook(lib.ID, finalStatus)
		}
	}()

	existing, err := s.store.ListLibraryFingerprints(ctx, lib.ID)
	if err != nil {
		s.recordScanErr(lib.ID, err)
		return err
	}

	seen := make(map[string]bool, len(existing))
	var toProcess []discoveredFile
	// unchanged holds indexed files whose media file is unchanged; whether their sidecars
	// changed is only known once the walk has seen every folder.
	var unchanged []discoveredFile
	sidecars := newSidecarIndex()
	var sidecarSrc sidecarSource = sidecars
	scanStart := s.clock()

	inspectMediaFile := func(root, path string, info fs.FileInfo) {
		seen[path] = true
		mtime := info.ModTime().UnixNano()
		if fp, ok := existing[path]; ok {
			enrichable := s.enricher != nil && isEnrichableLibraryKind(lib.Kind)
			needsBackfill := enrichable && fp.MetadataVersion < CurrentMetadataVersion
			needsTitle := enrichable && titleRecheckDue(fp, scanStart)
			job := discoveredFile{
				rootPath: root, path: path, size: info.Size(), mtime: mtime, isNew: false, id: fp.ID, existingTMDBID: fp.TMDBID, hasLocks: fp.HasLockedFields,
				fileChanged: fp.FileSize != info.Size() || fp.FileMtime != mtime, storedSidecarSig: fp.SidecarSig,
			}
			if !fp.TitlePendingSince.IsZero() {
				since := fp.TitlePendingSince
				job.titlePendingSince = &since
			}
			if !force && !job.fileChanged && !needsBackfill && !needsTitle {
				unchanged = append(unchanged, job)
				return
			}
			toProcess = append(toProcess, job)
			return
		}

		toProcess = append(toProcess, discoveredFile{
			rootPath: root, path: path, size: info.Size(), mtime: mtime, isNew: true, fileChanged: true, id: uuid.NewString(),
		})
	}

	var unavailableRoots []string

	if targetPath == "" {
		roots := lib.AllPaths()
		for _, root := range roots {
			if ctx.Err() != nil {
				s.recordScanErr(lib.ID, ctx.Err())
				return ctx.Err()
			}
			info, statErr := os.Stat(root)
			if statErr != nil || !info.IsDir() {
				errMsg := statErr
				if errMsg == nil {
					errMsg = errors.New("not a directory")
				}
				s.recordItemErr(lib.ID, root, fmt.Errorf("root unavailable: %w", errMsg), 1)
				unavailableRoots = append(unavailableRoots, root)
				continue
			}
			f, openErr := os.Open(root)
			if openErr != nil {
				s.recordItemErr(lib.ID, root, fmt.Errorf("root unavailable: %w", openErr), 1)
				unavailableRoots = append(unavailableRoots, root)
				continue
			}
			_ = f.Close()

			ignore := NewIgnoreMatcher(root, lib.IgnorePatterns)
			rootFailed := false

			walkErr := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
				if ctx.Err() != nil {
					return ctx.Err()
				}
				if err != nil {
					if filepath.Clean(path) == root {
						rootFailed = true
						s.recordItemErr(lib.ID, root, fmt.Errorf("root unavailable: %w", err), 1)
						return nil
					}
					s.recordItemErr(lib.ID, path, fmt.Errorf("walk: %w", err), 1)
					return nil
				}
				if d.IsDir() {
					if filepath.Clean(path) != root {
						name := d.Name()
						if name != "." && (strings.HasPrefix(name, ".") || name == "@eaDir" || name == "#recycle") {
							return filepath.SkipDir
						}
						ignore.PopTo(path)
						if ignore.MatchEntry(path, true) {
							return filepath.SkipDir
						}
					}
					if lErr := ignore.EnterDir(path); lErr != nil {
						s.logger.Debug("failed to read .luneignore", "dir", path, "error", lErr)
					}
					return nil
				}
				if d.Name() == IgnoreFileName {
					return nil
				}
				ignore.PopTo(filepath.Dir(path))
				if ignore.MatchEntry(path, false) {
					return nil
				}
				if !IsSupportedMedia(path, lib.Kind) {
					if err := sidecars.add(path, d); err != nil {
						s.logger.Debug("failed to stat sidecar", "path", path, "error", err)
					}
					return nil
				}

				fInfo, fStatErr := d.Info()
				if fStatErr != nil {
					s.recordItemErr(lib.ID, path, fmt.Errorf("stat: %w", fStatErr), 1)
					return nil
				}

				inspectMediaFile(root, path, fInfo)
				return nil
			})
			if walkErr != nil {
				if ctx.Err() != nil {
					s.recordScanErr(lib.ID, walkErr)
					return walkErr
				}
				rootFailed = true
				s.recordItemErr(lib.ID, root, fmt.Errorf("walk root: %w", walkErr), 1)
			}
			if rootFailed {
				unavailableRoots = append(unavailableRoots, root)
			}
		}
	} else {
		// Targeted scan within targetRoot (single media file, sidecar file, subfolder, or deleted path).
		sidecarSrc = diskSidecars{}
		if targetRoot == "" {
			targetRoot = filepath.Clean(lib.RootPath)
		}
		var (
			walkRoot        = ""
			singleFilePath  = ""
			nonRecursiveDir = ""
			skipWalk        = false
		)
		info, statErr := os.Stat(targetPath)
		switch {
		case errors.Is(statErr, os.ErrNotExist):
			existing = filterFingerprintsForSubtree(existing, targetPath)
			skipWalk = true
		case statErr != nil:
			s.recordItemErr(lib.ID, targetPath, fmt.Errorf("stat: %w", statErr), 1)
			return statErr
		case info.IsDir():
			walkRoot = targetPath
			existing = filterFingerprintsForSubtree(existing, targetPath)
		default:
			if IsSupportedMedia(targetPath, lib.Kind) {
				singleFilePath = targetPath
				existing = filterFingerprintsForExactPath(existing, targetPath)
			} else {
				// Sidecar file (e.g. .srt/.ass/.nfo/.jpg from Bazarr): scan its containing directory
				// so sibling media files pick up the updated sidecar signature.
				parentDir := filepath.Dir(targetPath)
				if filepath.Clean(parentDir) == targetRoot {
					nonRecursiveDir = targetRoot
					existing = filterFingerprintsForDirectDir(existing, targetRoot)
				} else {
					walkRoot = parentDir
					existing = filterFingerprintsForSubtree(existing, parentDir)
				}
			}
		}

		if !skipWalk {
			ignore := NewIgnoreMatcher(targetRoot, lib.IgnorePatterns)
			seedDir := walkRoot
			if singleFilePath != "" {
				seedDir = filepath.Dir(singleFilePath)
			} else if nonRecursiveDir != "" {
				seedDir = nonRecursiveDir
			}
			// Walk ancestor directories from targetRoot down to seedDir so .luneignore rules
			// and ignored ancestor folders apply identically to full scans.
			ancestorIgnored := false
			for _, anc := range ancestorDirs(targetRoot, seedDir) {
				if anc != targetRoot {
					name := filepath.Base(anc)
					if strings.HasPrefix(name, ".") || name == "@eaDir" || name == "#recycle" {
						ancestorIgnored = true
						break
					}
					ignore.PopTo(anc)
					if ignore.MatchEntry(anc, true) {
						ancestorIgnored = true
						break
					}
				}
				if lErr := ignore.EnterDir(anc); lErr != nil {
					s.logger.Debug("failed to read .luneignore", "dir", anc, "error", lErr)
				}
			}

			var walkErr error
			if !ancestorIgnored {
				switch {
				case singleFilePath != "":
					if filepath.Base(singleFilePath) != IgnoreFileName && !ignore.MatchEntry(singleFilePath, false) {
						fInfo, fStatErr := os.Stat(singleFilePath)
						if fStatErr != nil {
							s.recordItemErr(lib.ID, singleFilePath, fmt.Errorf("stat: %w", fStatErr), 1)
						} else {
							inspectMediaFile(targetRoot, singleFilePath, fInfo)
						}
					}
				case nonRecursiveDir != "":
					entries, readErr := os.ReadDir(nonRecursiveDir)
					if readErr != nil {
						walkErr = readErr
					} else {
						for _, d := range entries {
							if ctx.Err() != nil {
								walkErr = ctx.Err()
								break
							}
							if d.IsDir() || d.Name() == IgnoreFileName {
								continue
							}
							p := filepath.Join(nonRecursiveDir, d.Name())
							if ignore.MatchEntry(p, false) || !IsSupportedMedia(p, lib.Kind) {
								continue
							}
							fInfo, fStatErr := d.Info()
							if fStatErr != nil {
								s.recordItemErr(lib.ID, p, fmt.Errorf("stat: %w", fStatErr), 1)
								continue
							}
							inspectMediaFile(targetRoot, p, fInfo)
						}
					}
				default:
					walkErr = filepath.WalkDir(walkRoot, func(path string, d fs.DirEntry, err error) error {
						if ctx.Err() != nil {
							return ctx.Err()
						}
						if err != nil {
							s.recordItemErr(lib.ID, path, fmt.Errorf("walk: %w", err), 1)
							return nil
						}
						if d.IsDir() {
							if filepath.Clean(path) != walkRoot {
								name := d.Name()
								if name != "." && (strings.HasPrefix(name, ".") || name == "@eaDir" || name == "#recycle") {
									return filepath.SkipDir
								}
								ignore.PopTo(path)
								if ignore.MatchEntry(path, true) {
									return filepath.SkipDir
								}
								if lErr := ignore.EnterDir(path); lErr != nil {
									s.logger.Debug("failed to read .luneignore", "dir", path, "error", lErr)
								}
							}
							return nil
						}
						if d.Name() == IgnoreFileName {
							return nil
						}
						ignore.PopTo(filepath.Dir(path))
						if ignore.MatchEntry(path, false) {
							return nil
						}
						if !IsSupportedMedia(path, lib.Kind) {
							return nil
						}
						fInfo, fStatErr := d.Info()
						if fStatErr != nil {
							s.recordItemErr(lib.ID, path, fmt.Errorf("stat: %w", fStatErr), 1)
							return nil
						}
						inspectMediaFile(targetRoot, path, fInfo)
						return nil
					})
				}
			}
			if walkErr != nil {
				s.recordScanErr(lib.ID, walkErr)
				return walkErr
			}
		}
	}

	// Preserve existing items belonging to any root that was unavailable during this scan
	// (e.g. an unmounted disk or offline NFS share). Items under walked roots or under roots
	// explicitly removed from the library remain eligible for pruning.
	isUnderUnavailableRoot := func(filePath string) bool {
		for _, ur := range unavailableRoots {
			if isSubpath(ur, filePath) {
				return true
			}
		}
		return false
	}

	// Unchanged media files are re-processed only when their sidecars changed. A missing
	// stored signature (items indexed before signatures existed) is recorded as is, so an
	// upgrade does not re-process the whole library.
	for i := range toProcess {
		toProcess[i].sidecarSig = sidecarSignature(toProcess[i].rootPath, toProcess[i].path, sidecarSrc)
	}
	skipped := 0
	recordSigs := map[string]string{}
	for _, job := range unchanged {
		job.sidecarSig = sidecarSignature(job.rootPath, job.path, sidecarSrc)
		switch job.storedSidecarSig {
		case job.sidecarSig:
			skipped++
		case "":
			recordSigs[job.id] = job.sidecarSig
			skipped++
		default:
			toProcess = append(toProcess, job)
		}
	}
	if err := s.store.SetSidecarSignatures(ctx, recordSigs); err != nil {
		s.logger.Warn("failed to record sidecar signatures", "library", lib.Name, "error", err)
	}

	// The walk is done: every candidate is now known, so progress (Scanned/Total) is computable.
	// Skipped files count as scanned; the others advance it as they finish.
	total := len(seen)
	s.incScan(lib.ID, func(st *ScanStatus) {
		st.Total = total
		st.Skipped += skipped
		st.Scanned += skipped
	})

	// Load missing items when the scan has both removals and additions so a file upgrade or
	// rename in the same scan updates the existing media_items row in place.
	var missingIDs []string
	for path, fp := range existing {
		if !seen[path] && !isUnderUnavailableRoot(path) {
			missingIDs = append(missingIDs, fp.ID)
		}
	}
	hasNewFiles := false
	for _, job := range toProcess {
		if job.isNew {
			hasNewFiles = true
			break
		}
	}
	var matcher *missingItemMatcher
	if len(missingIDs) > 0 && hasNewFiles {
		if missingItems, err := s.store.GetMediaItemsByIDs(ctx, missingIDs); err != nil {
			s.logger.Warn("failed to load missing items for replacement matching", "library", lib.Name, "error", err)
		} else if len(missingItems) > 0 {
			matcher = newMissingItemMatcher(missingItems)
		}
	}

	// Probe new or modified files with bounded concurrency and flush DB writes in batches
	// so large scans (10k–100k files) minimize SQLite write lock hold times and fsyncs.
	const (
		workers   = 4
		batchSize = 100
	)
	type scannedItem struct {
		item        store.MediaItem
		collection  *metadata.TMDBCollection
		isNew       bool
		fileChanged bool
		replaced    bool
	}

	jobs := make(chan discoveredFile)
	results := make(chan scannedItem, batchSize)
	var touchedEpisodeIDs []string

	var writerWG sync.WaitGroup
	writerWG.Add(1)
	go func() {
		defer writerWG.Done()
		batch := make([]store.MediaItem, 0, batchSize)
		var newInBatch []store.MediaItem
		var colsInBatch []itemCollectionLink
		addedInBatch := 0
		updatedInBatch := 0
		var changedInBatch []string
		var episodesInBatch []string
		flush := func() {
			if len(batch) == 0 {
				return
			}
			if err := s.store.UpsertMediaItemsBatch(ctx, batch); err != nil {
				s.logger.Warn("failed to save media item batch", "count", len(batch), "error", err)
				first := ""
				if len(batch) > 0 {
					first = batch[0].FilePath
				}
				s.recordItemErr(lib.ID, first, fmt.Errorf("failed to save batch of %d item(s): %w", len(batch), err), len(batch))
			} else {
				if len(newInBatch) > 0 {
					if _, err := s.store.RestoreArchivedUserState(ctx, lib.ID, newInBatch); err != nil {
						s.logger.Warn("failed to restore archived user state", "library", lib.Name, "error", err)
					}
				}
				if len(colsInBatch) > 0 {
					s.syncTMDBCollections(ctx, colsInBatch)
				}
				s.markRequestsAvailableForItems(ctx, batch)
				changedMu.Lock()
				changedIDs = append(changedIDs, changedInBatch...)
				touchedEpisodeIDs = append(touchedEpisodeIDs, episodesInBatch...)
				for _, item := range newInBatch {
					if len(addedItems) < maxAddedNotificationSamples {
						addedItems = append(addedItems, item)
					}
				}
				changedMu.Unlock()
				a, u := addedInBatch, updatedInBatch
				s.incScan(lib.ID, func(st *ScanStatus) {
					st.Added += a
					st.Updated += u
				})
			}
			batch = batch[:0]
			newInBatch = newInBatch[:0]
			colsInBatch = colsInBatch[:0]
			addedInBatch = 0
			updatedInBatch = 0
			changedInBatch = changedInBatch[:0]
			episodesInBatch = episodesInBatch[:0]
		}

		ticker := time.NewTicker(500 * time.Millisecond)
		defer ticker.Stop()

		for {
			select {
			case res, ok := <-results:
				if !ok {
					flush()
					return
				}
				if res.replaced {
					if err := s.store.ReplaceMediaItemByID(ctx, res.item); err != nil {
						s.logger.Warn("failed to update replaced media item", "id", res.item.ID, "path", res.item.FilePath, "error", err)
						s.recordItemErr(lib.ID, res.item.FilePath, fmt.Errorf("replace item: %w", err), 1)
						continue
					}
					if res.collection != nil {
						s.syncTMDBCollections(ctx, []itemCollectionLink{{itemID: res.item.ID, col: res.collection}})
					}
					s.markRequestsAvailableForItems(ctx, []store.MediaItem{res.item})
					if res.fileChanged || res.item.Kind == "episode" {
						changedMu.Lock()
						if res.fileChanged {
							changedIDs = append(changedIDs, res.item.ID)
						}
						if res.item.Kind == "episode" {
							touchedEpisodeIDs = append(touchedEpisodeIDs, res.item.ID)
						}
						changedMu.Unlock()
					}
					s.incScan(lib.ID, func(st *ScanStatus) { st.Updated++ })
					continue
				}
				batch = append(batch, res.item)
				if res.item.Kind == "episode" {
					episodesInBatch = append(episodesInBatch, res.item.ID)
				}
				if res.collection != nil {
					colsInBatch = append(colsInBatch, itemCollectionLink{itemID: res.item.ID, col: res.collection})
				}
				if res.fileChanged {
					changedInBatch = append(changedInBatch, res.item.ID)
				}
				if res.isNew {
					addedInBatch++
					newInBatch = append(newInBatch, res.item)
				} else {
					updatedInBatch++
				}
				if len(batch) >= batchSize {
					flush()
				}
			case <-ticker.C:
				flush()
			}
		}
	}()

	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for job := range jobs {
				if ctx.Err() != nil {
					return
				}
				item, remoteCol, ok := s.buildScannedItem(ctx, lib, job)
				s.incScan(lib.ID, func(st *ScanStatus) { st.Scanned++ })
				if ok {
					replaced := false
					if job.isNew && matcher != nil {
						if oldItem, matched := matcher.claim(item); matched {
							item.ID = oldItem.ID
							if item.TMDBID == "" && oldItem.TMDBID != "" {
								item.TMDBID = oldItem.TMDBID
							}
							if len(oldItem.LockedFields) > 0 {
								applyLockedFields(&item, oldItem)
							}
							item.VersionGroupKey = store.ComputeVersionGroupKey(item)
							replaced = true
						}
					}
					results <- scannedItem{item: item, collection: remoteCol, isNew: job.isNew, fileChanged: job.fileChanged, replaced: replaced}
				}
			}
		}()
	}
	for _, job := range toProcess {
		jobs <- job
	}
	close(jobs)
	wg.Wait()
	close(results)
	writerWG.Wait()

	// Prune files removed from disk since the last scan (preserving watch progress and marks
	// by migrating to a live sibling or archiving for future re-addition).
	var staleIDs []string
	for path, fp := range existing {
		if !seen[path] && !isUnderUnavailableRoot(path) && !matcher.isClaimed(fp.ID) {
			staleIDs = append(staleIDs, fp.ID)
		}
	}
	if len(staleIDs) > 0 {
		removed, err := s.store.PruneMediaItems(ctx, lib.ID, staleIDs)
		if err != nil {
			s.recordScanErr(lib.ID, err)
			return err
		}
		s.incScan(lib.ID, func(st *ScanStatus) { st.Removed += int(removed) })
	}

	// Merge differently spelled series titles of one show (same TMDB series, or the same
	// normalised title) so episodes from mixed releases group into a single series.
	if renamed, err := s.store.CanonicalizeSeriesTitles(ctx, lib.ID); err != nil {
		s.logger.Warn("failed to merge series titles", "library", lib.Name, "error", err)
	} else if renamed > 0 {
		s.logger.Info("merged series title variants", "library", lib.Name, "episodes", renamed)
	}

	st := s.GetScanStatus(lib.ID)
	if len(touchedEpisodeIDs) > 0 {
		s.ensureSeriesHeroBackdropsForItems(ctx, lib.ID, touchedEpisodeIDs)
	}
	if st.Added+st.Updated+st.Removed >= 50 {
		_ = s.store.Optimize(ctx)
	}
	s.logger.Info("library scan completed",
		"library", lib.Name,
		"scanned", st.Scanned,
		"added", st.Added,
		"updated", st.Updated,
		"skipped", st.Skipped,
		"removed", st.Removed,
		"errors", st.Errors,
	)
	return nil
}

func (s *Service) buildScannedItem(ctx context.Context, lib store.Library, job discoveredFile) (store.MediaItem, *metadata.TMDBCollection, bool) {
	itemRoot := job.rootPath
	if itemRoot == "" {
		itemRoot = matchingRoot(lib, job.path)
	}
	parsed := ParseMediaPath(itemRoot, job.path, lib.Kind)

	probeRes, probeErr := s.prober.Probe(ctx, job.path)
	var probedAt *time.Time
	if probeErr == nil {
		now := time.Now().UTC()
		probedAt = &now
	} else if errors.Is(probeErr, metadata.ErrProberUnavailable) {
		s.mu.Lock()
		if !s.warnedNoFFP {
			s.warnedNoFFP = true
			s.logger.Warn("ffprobe not found on PATH; indexing media files without codec inspection")
		}
		s.mu.Unlock()
	} else {
		s.logger.Warn("failed to probe media file", "path", job.path, "error", probeErr)
		s.recordItemErr(lib.ID, job.path, fmt.Errorf("probe: %w", probeErr), 1)
	}

	streamsJSON := "[]"
	if len(probeRes.Streams) > 0 {
		if b, err := json.Marshal(probeRes.Streams); err == nil {
			streamsJSON = string(b)
		}
	}
	chaptersJSON := "[]"
	if len(probeRes.Chapters) > 0 {
		if b, err := json.Marshal(probeRes.Chapters); err == nil {
			chaptersJSON = string(b)
		}
	}
	audioLanguages := strings.Join(metadata.ExtractAudioLanguages(probeRes.Streams), ",")
	subtitlesJSON := "[]"
	if subs := s.discoverSubtitlesForItem(job.id, job.path); len(subs) > 0 {
		if b, err := json.Marshal(subs); err == nil {
			subtitlesJSON = string(b)
		}
	}
	container := probeRes.Container
	if container == "" {
		container = strings.TrimPrefix(strings.ToLower(filepath.Ext(job.path)), ".")
	}

	item := store.MediaItem{
		ID:                    job.id,
		LibraryID:             lib.ID,
		Kind:                  parsed.Kind,
		Title:                 parsed.Title,
		SortTitle:             parsed.SortTitle,
		Year:                  parsed.Year,
		SeriesTitle:           parsed.SeriesTitle,
		SeasonNumber:          parsed.SeasonNumber,
		EpisodeNumber:         parsed.EpisodeNumber,
		AbsoluteEpisodeNumber: parsed.AbsoluteEpisodeNumber,
		ReleaseGroup:          parsed.ReleaseGroup,
		Edition:               parsed.Edition,
		FilePath:              job.path,
		FileSize:              job.size,
		FileMtime:             job.mtime,
		SidecarSig:            job.sidecarSig,
		Container:             container,
		DurationMS:            probeRes.DurationMS,
		Bitrate:               probeRes.Bitrate,
		VideoCodec:            probeRes.VideoCodec,
		VideoWidth:            probeRes.VideoWidth,
		VideoHeight:           probeRes.VideoHeight,
		VideoHDR:              probeRes.VideoHDR,
		AudioCodec:            probeRes.AudioCodec,
		AudioChannels:         probeRes.AudioChannels,
		AudioLanguages:        audioLanguages,
		StreamsJSON:           streamsJSON,
		SubtitlesJSON:         subtitlesJSON,
		ChaptersJSON:          chaptersJSON,
		PosterPath:            parsed.PosterPath,
		BackdropPath:          parsed.BackdropPath,
		TMDBID:                parsed.TMDBID,
		IMDBID:                parsed.IMDBID,
		GenresJSON:            "[]",
		DirectorsJSON:         "[]",
		WritersJSON:           "[]",
		StudiosJSON:           "[]",
		CastJSON:              "[]",
		ProbedAt:              probedAt,
	}

	// 1. Offline local NFO sidecar enrichment (Kodi/Radarr/Sonarr XML, including parent tvshow.nfo for episodes).
	titleFromNFO := false
	if nfo, ok := metadata.ParseLocalNFOForKind(itemRoot, job.path, item.Kind); ok {
		// A "TBA" .nfo title (Sonarr copies TMDB's) is no title: the filename's stays.
		if nfo.Title != "" && !isUnannouncedTitle(nfo.Title) {
			titleFromNFO = true
			item.Title = nfo.Title
			item.SortTitle = makeSortTitle(nfo.Title)
		}
		if nfo.SeriesTitle != "" && item.Kind == "episode" && item.SeriesTitle == "" {
			item.SeriesTitle = nfo.SeriesTitle
		}
		if nfo.OriginalTitle != "" {
			item.OriginalTitle = nfo.OriginalTitle
		}
		if nfo.Year != nil {
			item.Year = nfo.Year
		}
		item.Overview = nfo.Overview
		item.Tagline = nfo.Tagline
		item.Rating = nfo.Rating
		item.RatingVotes = nil // not a TMDB score
		item.ContentRating = nfo.ContentRating
		item.ReleaseDate = nfo.ReleaseDate
		if item.Kind == "episode" {
			item.EpisodeTMDBID, item.EpisodeIMDBID = nfo.EpisodeTMDBID, nfo.EpisodeIMDBID
		}
		if item.TMDBID == "" && nfo.TMDBID != "" {
			item.TMDBID = nfo.TMDBID
		}
		if item.IMDBID == "" && nfo.IMDBID != "" {
			item.IMDBID = nfo.IMDBID
		}
		if len(nfo.Genres) > 0 {
			if gb, err := json.Marshal(nfo.Genres); err == nil {
				item.GenresJSON = string(gb)
			}
		}
		if len(nfo.Directors) > 0 {
			if b, err := json.Marshal(nfo.Directors); err == nil {
				item.DirectorsJSON = string(b)
			}
		}
		if len(nfo.Writers) > 0 {
			if b, err := json.Marshal(nfo.Writers); err == nil {
				item.WritersJSON = string(b)
			}
		}
		if len(nfo.Studios) > 0 {
			if b, err := json.Marshal(nfo.Studios); err == nil {
				item.StudiosJSON = string(b)
			}
		}
		if len(nfo.Cast) > 0 {
			if b, err := json.Marshal(nfo.Cast); err == nil {
				item.CastJSON = string(b)
			}
		}
	}

	// Preserve an existing TMDB binding unless the path or NFO supplies a TMDB ID.
	// An IMDb ID alone cannot select a match in the lookups below.
	if item.TMDBID == "" {
		item.TMDBID = job.existingTMDBID
	}

	// Admin-locked fields keep their stored values. Applying them before enrichment also lets a
	// locked title or year drive the TMDB search; applying them again afterwards undoes anything
	// the enricher filled in or replaced.
	var locked *store.MediaItem
	if job.hasLocks {
		if existing, err := s.store.GetMediaItem(ctx, job.id); err == nil && len(existing.LockedFields) > 0 {
			locked = &existing
			applyLockedFields(&item, existing)
		} else if err != nil {
			s.logger.Warn("failed to load locked metadata fields", "path", job.path, "error", err)
		}
	}

	// 2. Optional remote enricher (TMDB) when configured.
	var remoteCol *metadata.TMDBCollection
	if item.Kind != "movie" && item.Kind != "episode" {
		item.MetadataVersion = CurrentMetadataVersion
	} else if s.enricher != nil {
		if item.Overview == "" || item.PosterPath == "" || item.TMDBID == "" || item.CastJSON == "[]" {
			var (
				remote metadata.EnrichedInfo
				err    error
			)
			animeEnricher, hasAnime := s.enricher.(metadata.AnimeEnricher)
			searchEnricher, hasSearch := s.enricher.(metadata.SearchEnricher)
			switch item.Kind {
			case "movie":
				if item.TMDBID != "" && hasSearch {
					remote, err = searchEnricher.EnrichMovieByTMDBID(ctx, item.ID, item.TMDBID)
				} else if lib.Kind == "anime" && hasAnime {
					remote, err = animeEnricher.EnrichAnimeMovie(ctx, item.ID, item.Title, item.Year)
				} else {
					remote, err = s.enricher.EnrichMovie(ctx, item.ID, item.Title, item.Year)
				}
			case "episode":
				season, episode, absEp := 0, 0, 0
				if item.SeasonNumber != nil {
					season = *item.SeasonNumber
				}
				if item.EpisodeNumber != nil {
					episode = *item.EpisodeNumber
				}
				if item.AbsoluteEpisodeNumber != nil {
					absEp = *item.AbsoluteEpisodeNumber
				}
				// For episodes, the path, series NFO, and retained binding supply the series ID.
				if item.TMDBID != "" && hasSearch {
					remote, err = searchEnricher.EnrichEpisodeByTMDBID(ctx, item.ID, item.TMDBID, season, episode, absEp, lib.Kind == "anime")
				} else if lib.Kind == "anime" && hasAnime {
					remote, err = animeEnricher.EnrichAnimeEpisode(ctx, item.ID, item.SeriesTitle, season, episode, absEp, item.Year)
				} else {
					remote, err = s.enricher.EnrichEpisode(ctx, item.ID, item.SeriesTitle, season, episode, item.Year)
				}
			}
			if err == nil {
				item.MetadataVersion = CurrentMetadataVersion
				if item.Kind == "episode" && preferRemoteEpisodeTitle(item.Title, remote.Title, titleFromNFO,
					item.EpisodeNumber, item.AbsoluteEpisodeNumber, remote.MappedEpisode) {
					item.Title = remote.Title
				}
				if item.OriginalTitle == "" && remote.OriginalTitle != "" {
					item.OriginalTitle = remote.OriginalTitle
				}
				if remote.MappedSeason != nil && remote.MappedEpisode != nil {
					item.SeasonNumber = remote.MappedSeason
					item.EpisodeNumber = remote.MappedEpisode
				}
				if item.Overview == "" && remote.Overview != "" {
					item.Overview = remote.Overview
				}
				if item.Tagline == "" && remote.Tagline != "" {
					item.Tagline = remote.Tagline
				}
				if item.Rating == 0 && remote.Rating > 0 {
					item.Rating = remote.Rating
					item.RatingVotes = remote.RatingVotes
				}
				if item.Kind == "episode" {
					if item.EpisodeIMDBID == "" {
						item.EpisodeIMDBID = remote.EpisodeIMDBID
					}
					s.saveShowRating(ctx, remote)
				}
				if item.DurationMS == 0 && remote.RuntimeMS > 0 {
					item.DurationMS = remote.RuntimeMS
				}
				if item.TMDBID == "" && remote.TMDBID != "" {
					item.TMDBID = remote.TMDBID
				}
				if item.IMDBID == "" && remote.IMDBID != "" {
					item.IMDBID = remote.IMDBID
				}
				if item.GenresJSON == "[]" && len(remote.Genres) > 0 {
					if gb, mErr := json.Marshal(remote.Genres); mErr == nil {
						item.GenresJSON = string(gb)
					}
				}
				if item.ContentRating == "" && remote.ContentRating != "" {
					item.ContentRating = remote.ContentRating
				}
				if item.ReleaseDate == "" && remote.ReleaseDate != "" {
					item.ReleaseDate = remote.ReleaseDate
				}
				if item.DirectorsJSON == "[]" && len(remote.Directors) > 0 {
					if b, mErr := json.Marshal(remote.Directors); mErr == nil {
						item.DirectorsJSON = string(b)
					}
				}
				if item.WritersJSON == "[]" && len(remote.Writers) > 0 {
					if b, mErr := json.Marshal(remote.Writers); mErr == nil {
						item.WritersJSON = string(b)
					}
				}
				if item.StudiosJSON == "[]" && len(remote.Studios) > 0 {
					if b, mErr := json.Marshal(remote.Studios); mErr == nil {
						item.StudiosJSON = string(b)
					}
				}
				if item.CastJSON == "[]" && len(remote.Cast) > 0 {
					if b, mErr := json.Marshal(remote.Cast); mErr == nil {
						item.CastJSON = string(b)
					}
				}
				if item.PosterPath == "" && remote.PosterPath != "" {
					item.PosterPath = remote.PosterPath
				}
				if item.BackdropPath == "" && remote.BackdropPath != "" {
					item.BackdropPath = remote.BackdropPath
				}
				if remote.Collection != nil {
					remoteCol = remote.Collection
				}
			} else {
				s.logger.Warn("remote metadata enrichment failed", "title", item.Title, "error", err)
			}
			var lockedFields []string
			if locked != nil {
				lockedFields = locked.LockedFields
			}
			markTitlePending(&item, lockedFields, err, job.titlePendingSince, s.clock())
		} else {
			item.MetadataVersion = CurrentMetadataVersion
		}
	}

	if locked != nil {
		applyLockedFields(&item, *locked)
	}
	item.VersionGroupKey = store.ComputeVersionGroupKey(item)
	return item, remoteCol, true
}

func (s *Service) incScan(libraryID string, fn func(*ScanStatus)) {
	s.mu.Lock()
	if st, ok := s.scans[libraryID]; ok {
		fn(st)
	}
	s.mu.Unlock()
}

func (s *Service) recordScanErr(libraryID string, err error) {
	s.recordItemErr(libraryID, "", err, 1)
}

// recordItemErr increments the error counter by n, remembers the latest reason, and keeps
// a bounded list of samples (path + message) that the admin UI surfaces.
func (s *Service) recordItemErr(libraryID, path string, err error, n int) {
	if n < 1 {
		n = 1
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	st, ok := s.scans[libraryID]
	if !ok {
		return
	}
	st.Errors += n
	st.LastError = err.Error()
	if len(st.ErrorSamples) < maxScanErrorSamples {
		st.ErrorSamples = append(st.ErrorSamples, ScanError{Path: path, Message: err.Error()})
	}
}

// SearchMetadata queries the configured remote enricher (TMDB) for selectable movie or TV candidates.
func (s *Service) SearchMetadata(ctx context.Context, kind, query string, year *int) ([]metadata.MetadataSearchResult, bool, error) {
	se, ok := s.enricher.(metadata.SearchEnricher)
	if !ok || se == nil {
		return []metadata.MetadataSearchResult{}, false, nil
	}
	results, err := se.SearchMetadata(ctx, kind, query, year)
	if err != nil {
		return nil, true, err
	}
	return results, true, nil
}

// RefreshItem re-probes, re-discovers subtitles/artwork, and re-enriches a single item.
// Optional overrideTitle / overrideYear / overrideTMDBID let admins manually re-match misidentified titles.
func (s *Service) RefreshItem(ctx context.Context, itemID, overrideTitle string, overrideYear *int, overrideTMDBID ...string) (store.MediaItem, error) {
	return s.refreshItem(ctx, itemID, overrideTitle, overrideYear, true, overrideTMDBID...)
}

func (s *Service) refreshItem(ctx context.Context, itemID, overrideTitle string, overrideYear *int, ensureSeriesHero bool, overrideTMDBID ...string) (store.MediaItem, error) {
	tmdbOverride := ""
	if len(overrideTMDBID) > 0 {
		tmdbOverride = strings.TrimSpace(overrideTMDBID[0])
	}
	item, err := s.GetItem(ctx, itemID)
	if err != nil {
		return store.MediaItem{}, err
	}
	stored := item // admin-locked fields are restored from this before saving
	lib, err := s.GetLibrary(ctx, item.LibraryID)
	if err != nil {
		return store.MediaItem{}, err
	}

	info, statErr := os.Stat(item.FilePath)
	if statErr == nil {
		item.FileSize = info.Size()
		item.FileMtime = info.ModTime().UnixNano()
	}
	itemRoot := matchingRoot(lib, item.FilePath)
	item.SidecarSig = sidecarSignature(itemRoot, item.FilePath, diskSidecars{})

	if subs := s.discoverSubtitlesForItem(item.ID, item.FilePath); len(subs) > 0 {
		if b, err := json.Marshal(subs); err == nil {
			item.SubtitlesJSON = string(b)
		}
	} else {
		item.SubtitlesJSON = "[]"
	}

	parsed := ParseMediaPath(itemRoot, item.FilePath, lib.Kind)
	item.Edition = parsed.Edition
	// Episode numbers come from the filename, as in a scan, rather than the stored ones: those
	// may be TMDB's remapped numbers, or from an older parser that missed some (such as the
	// absolute number in "S02E01 - 013 - Title"), which TMDB matching needs. Matching below
	// remaps them to TMDB's again.
	if item.Kind == "episode" && parsed.Kind == "episode" && parsed.SeasonNumber != nil && parsed.EpisodeNumber != nil {
		item.SeasonNumber = parsed.SeasonNumber
		item.EpisodeNumber = parsed.EpisodeNumber
		item.AbsoluteEpisodeNumber = parsed.AbsoluteEpisodeNumber
	}
	if parsed.PosterPath != "" {
		item.PosterPath = parsed.PosterPath
	}
	if parsed.BackdropPath != "" {
		item.BackdropPath = parsed.BackdropPath
	}

	if probeRes, pErr := s.prober.Probe(ctx, item.FilePath); pErr == nil {
		now := time.Now().UTC()
		item.ProbedAt = &now
		item.DurationMS = probeRes.DurationMS
		item.Bitrate = probeRes.Bitrate
		item.VideoCodec = probeRes.VideoCodec
		item.VideoWidth = probeRes.VideoWidth
		item.VideoHeight = probeRes.VideoHeight
		item.VideoHDR = probeRes.VideoHDR
		item.AudioCodec = probeRes.AudioCodec
		item.AudioChannels = probeRes.AudioChannels
		item.AudioLanguages = strings.Join(metadata.ExtractAudioLanguages(probeRes.Streams), ",")
		if b, err := json.Marshal(probeRes.Streams); err == nil {
			item.StreamsJSON = string(b)
		}
		if b, err := json.Marshal(probeRes.Chapters); err == nil {
			item.ChaptersJSON = string(b)
		}
	}

	// An episode stored as "TBA" falls back to its filename title until TMDB names it.
	if item.Kind == "episode" && isUnannouncedTitle(item.Title) && parsed.Title != "" {
		item.Title = parsed.Title
		item.SortTitle = makeSortTitle(parsed.Title)
	}
	queryTitle := item.Title
	if strings.TrimSpace(overrideTitle) != "" {
		queryTitle = strings.TrimSpace(overrideTitle)
		item.Title = queryTitle
		item.SortTitle = makeSortTitle(queryTitle)
	}
	queryYear := item.Year
	if overrideYear != nil && *overrideYear > 0 {
		queryYear = overrideYear
		item.Year = overrideYear
	}

	var remoteCol *metadata.TMDBCollection
	if s.enricher != nil {
		var (
			remote metadata.EnrichedInfo
			eErr   error
		)
		animeEnricher, hasAnime := s.enricher.(metadata.AnimeEnricher)
		searchEnricher, hasSearch := s.enricher.(metadata.SearchEnricher)
		if item.Kind == "episode" {
			seriesQuery := item.SeriesTitle
			if strings.TrimSpace(overrideTitle) != "" {
				seriesQuery = strings.TrimSpace(overrideTitle)
				item.SeriesTitle = seriesQuery
			}
			season, episode, absEp := 0, 0, 0
			if item.SeasonNumber != nil {
				season = *item.SeasonNumber
			}
			if item.EpisodeNumber != nil {
				episode = *item.EpisodeNumber
			}
			if item.AbsoluteEpisodeNumber != nil {
				absEp = *item.AbsoluteEpisodeNumber
			}
			if tmdbOverride != "" && hasSearch {
				remote, eErr = searchEnricher.EnrichEpisodeByTMDBID(ctx, item.ID, tmdbOverride, season, episode, absEp, lib.Kind == "anime")
			} else if lib.Kind == "anime" && hasAnime {
				remote, eErr = animeEnricher.EnrichAnimeEpisode(ctx, item.ID, seriesQuery, season, episode, absEp, queryYear)
			} else {
				remote, eErr = s.enricher.EnrichEpisode(ctx, item.ID, seriesQuery, season, episode, queryYear)
			}
		} else {
			if tmdbOverride != "" && hasSearch {
				remote, eErr = searchEnricher.EnrichMovieByTMDBID(ctx, item.ID, tmdbOverride)
			} else if lib.Kind == "anime" && hasAnime {
				remote, eErr = animeEnricher.EnrichAnimeMovie(ctx, item.ID, queryTitle, queryYear)
			} else {
				remote, eErr = s.enricher.EnrichMovie(ctx, item.ID, queryTitle, queryYear)
			}
		}
		if eErr == nil {
			item.MetadataVersion = CurrentMetadataVersion
			if item.Kind == "episode" && tmdbOverride != "" && remote.SeriesTitle != "" {
				item.SeriesTitle = remote.SeriesTitle
			}
			if remote.Title != "" && !isUnannouncedTitle(remote.Title) && (tmdbOverride != "" || item.Kind != "episode" || strings.TrimSpace(overrideTitle) == "" || isGenericEpisodeTitle(item.Title)) {
				item.Title = remote.Title
				item.SortTitle = makeSortTitle(remote.Title)
			}
			if remote.OriginalTitle != "" || tmdbOverride != "" {
				item.OriginalTitle = remote.OriginalTitle
			}
			if remote.MappedSeason != nil && remote.MappedEpisode != nil {
				item.SeasonNumber = remote.MappedSeason
				item.EpisodeNumber = remote.MappedEpisode
			}
			if remote.Overview != "" {
				item.Overview = remote.Overview
			}
			if remote.Tagline != "" {
				item.Tagline = remote.Tagline
			}
			if remote.Rating > 0 {
				item.Rating = remote.Rating
				item.RatingVotes = remote.RatingVotes
			}
			if item.Kind == "episode" {
				if remote.EpisodeIMDBID != "" {
					item.EpisodeIMDBID = remote.EpisodeIMDBID
				} else if !sameEpisode(stored, item, remote.TMDBID) {
					item.EpisodeIMDBID = ""
				}
				s.saveShowRating(ctx, remote)
			}
			if item.DurationMS == 0 && remote.RuntimeMS > 0 {
				item.DurationMS = remote.RuntimeMS
			}
			if remote.Year != nil {
				item.Year = remote.Year
			}
			if remote.TMDBID != "" {
				item.TMDBID = remote.TMDBID
			}
			if remote.IMDBID != "" {
				item.IMDBID = remote.IMDBID
			}
			if len(remote.Genres) > 0 {
				if gb, err := json.Marshal(remote.Genres); err == nil {
					item.GenresJSON = string(gb)
				}
			}
			if remote.ContentRating != "" {
				item.ContentRating = remote.ContentRating
			}
			if remote.ReleaseDate != "" {
				item.ReleaseDate = remote.ReleaseDate
			}
			if len(remote.Directors) > 0 {
				if b, err := json.Marshal(remote.Directors); err == nil {
					item.DirectorsJSON = string(b)
				}
			}
			if len(remote.Writers) > 0 {
				if b, err := json.Marshal(remote.Writers); err == nil {
					item.WritersJSON = string(b)
				}
			}
			if len(remote.Studios) > 0 {
				if b, err := json.Marshal(remote.Studios); err == nil {
					item.StudiosJSON = string(b)
				}
			}
			if len(remote.Cast) > 0 {
				if b, err := json.Marshal(remote.Cast); err == nil {
					item.CastJSON = string(b)
				}
			}
			if remote.PosterPath != "" {
				item.PosterPath = remote.PosterPath
			}
			if remote.BackdropPath != "" {
				item.BackdropPath = remote.BackdropPath
			}
			if remote.Collection != nil {
				remoteCol = remote.Collection
			}
		}
		markTitlePending(&item, stored.LockedFields, eErr, stored.TitlePendingSince, s.clock())
	}

	applyLockedFields(&item, stored)
	item.VersionGroupKey = store.ComputeVersionGroupKey(item)
	if err := s.store.UpsertMediaItem(ctx, item); err != nil {
		return store.MediaItem{}, err
	}
	if remoteCol != nil {
		s.syncTMDBCollections(ctx, []itemCollectionLink{{itemID: item.ID, col: remoteCol}})
	}
	if ensureSeriesHero && item.Kind == "episode" {
		s.ensureSeriesHeroBackdrop(ctx, item.LibraryID, item.SeriesTitle)
	}
	if _, err := s.store.RestoreArchivedUserState(ctx, item.LibraryID, []store.MediaItem{item}); err != nil {
		s.logger.Warn("failed to restore archived user state after refresh", "item_id", item.ID, "error", err)
	}
	s.markRequestsAvailableForItems(ctx, []store.MediaItem{item})
	return s.GetItem(ctx, item.ID)
}

type itemCollectionLink struct {
	itemID string
	col    *metadata.TMDBCollection
}

func (s *Service) syncTMDBCollections(ctx context.Context, links []itemCollectionLink) {
	if len(links) == 0 {
		return
	}
	cfg, err := s.store.GetCollectionsConfig(ctx)
	if err != nil || !cfg.Enabled || !cfg.AutoTMDBCollections {
		return
	}
	for _, link := range links {
		if link.col == nil || link.col.ID <= 0 || strings.TrimSpace(link.col.Name) == "" {
			continue
		}
		col, err := s.store.UpsertTMDBCollection(ctx, link.col.ID, link.col.Name, link.col.PosterPath, link.col.BackdropPath)
		if err != nil {
			s.logger.Warn("failed to upsert tmdb collection", "tmdb_collection_id", link.col.ID, "name", link.col.Name, "error", err)
			continue
		}
		if err := s.store.AddItemsToCollection(ctx, col.ID, []string{link.itemID}); err != nil {
			s.logger.Warn("failed to add item to tmdb collection", "collection_id", col.ID, "item_id", link.itemID, "error", err)
		}
	}
}

// BackfillTMDBCollections sorts already-indexed movies into their TMDB collections (one light
// TMDB request per distinct movie ID), for when Collections or auto TMDB collections are turned
// on after the library was scanned. Scans only sync collections for files they re-process.
// Runs at most once at a time; returns how many movies were added to a collection.
func (s *Service) BackfillTMDBCollections(ctx context.Context) (int, error) {
	finder, ok := s.enricher.(metadata.CollectionFinder)
	if !ok {
		return 0, nil
	}
	if !s.collectionBackfillRunning.CompareAndSwap(false, true) {
		return 0, nil
	}
	defer s.collectionBackfillRunning.Store(false)

	cfg, err := s.store.GetCollectionsConfig(ctx)
	if err != nil || !cfg.Enabled || !cfg.AutoTMDBCollections {
		return 0, err
	}
	movies, err := s.store.ListMoviesForCollectionBackfill(ctx)
	if err != nil {
		return 0, err
	}
	cache := make(map[string]*metadata.TMDBCollection)
	added := 0
	for _, m := range movies {
		if ctx.Err() != nil {
			return added, ctx.Err()
		}
		col, seen := cache[m.TMDBID]
		if !seen {
			col, err = finder.MovieCollection(ctx, m.TMDBID)
			if err != nil {
				s.logger.Warn("tmdb collection lookup failed", "tmdb_id", m.TMDBID, "error", err)
				continue
			}
			cache[m.TMDBID] = col
		}
		if col == nil {
			continue
		}
		s.syncTMDBCollections(ctx, []itemCollectionLink{{itemID: m.ItemID, col: col}})
		added++
	}
	if added > 0 {
		s.logger.Info("backfilled tmdb collections", "movies_checked", len(movies), "movies_added", added)
	}
	return added, nil
}

func (s *Service) markRequestsAvailableForItems(ctx context.Context, items []store.MediaItem) {
	seen := make(map[string]struct{})
	var fulfilled []store.MediaRequestWithUser
	for _, it := range items {
		if it.TMDBID == "" {
			continue
		}
		tmdbID, err := strconv.Atoi(strings.TrimSpace(it.TMDBID))
		if err != nil || tmdbID <= 0 {
			continue
		}
		mediaType := ""
		switch it.Kind {
		case "movie":
			mediaType = "movie"
		case "episode":
			mediaType = "tv"
		default:
			continue
		}
		key := mediaType + ":" + strconv.Itoa(tmdbID)
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		reqs, err := s.store.MarkRequestsAvailableByTMDBReturning(ctx, tmdbID, mediaType)
		if err == nil && len(reqs) > 0 {
			fulfilled = append(fulfilled, reqs...)
		}
	}
	if len(fulfilled) > 0 {
		s.mu.Lock()
		hook := s.onRequestsAvailable
		s.mu.Unlock()
		if hook != nil {
			hook(fulfilled)
		}
	}
}

func filterFingerprintsForSubtree(all map[string]store.MediaFileFingerprint, target string) map[string]store.MediaFileFingerprint {
	out := make(map[string]store.MediaFileFingerprint)
	for p, fp := range all {
		if p == target || isSubpath(target, p) {
			out[p] = fp
		}
	}
	return out
}

func filterFingerprintsForExactPath(all map[string]store.MediaFileFingerprint, target string) map[string]store.MediaFileFingerprint {
	out := make(map[string]store.MediaFileFingerprint)
	if fp, ok := all[target]; ok {
		out[target] = fp
	}
	return out
}

func filterFingerprintsForDirectDir(all map[string]store.MediaFileFingerprint, dir string) map[string]store.MediaFileFingerprint {
	out := make(map[string]store.MediaFileFingerprint)
	cleanDir := filepath.Clean(dir)
	for p, fp := range all {
		if filepath.Clean(filepath.Dir(p)) == cleanDir {
			out[p] = fp
		}
	}
	return out
}

// ancestorDirs returns every directory from root down to target (inclusive) in top-down order.
func ancestorDirs(root, target string) []string {
	cleanRoot := filepath.Clean(root)
	cleanTarget := filepath.Clean(target)
	if cleanTarget == cleanRoot {
		return []string{cleanRoot}
	}
	rel, err := filepath.Rel(cleanRoot, cleanTarget)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return []string{cleanRoot}
	}
	parts := strings.Split(rel, string(filepath.Separator))
	out := make([]string, 0, len(parts)+1)
	cur := cleanRoot
	out = append(out, cur)
	for _, p := range parts {
		if p == "" || p == "." {
			continue
		}
		cur = filepath.Join(cur, p)
		out = append(out, cur)
	}
	return out
}

func isEnrichableLibraryKind(kind string) bool {
	return kind == "movies" || kind == "shows" || kind == "anime"
}

var reGenericEpisodeTitle = regexp.MustCompile(`(?i)^(?:S\d{1,2}E\d{1,4}|(?:episode|ep\.?|e|#)?\s*\d{1,4}|(?:OVA|OAD|ONA|Special|SP|NCOP|NCED|PV)(?:\s*\d{1,3})?)$`)

// reUnannouncedTitle matches the names TMDB (and Sonarr filenames or .nfo files copied from
// it) use for an episode whose name has not been announced yet.
var reUnannouncedTitle = regexp.MustCompile(`(?i)^(?:TBA|TBD|TBC|To Be (?:Announced|Determined|Confirmed))$`)

// isUnannouncedTitle reports "TBA" style names that stand in for an episode name TMDB does not
// have yet.
func isUnannouncedTitle(title string) bool {
	return reUnannouncedTitle.MatchString(strings.TrimSpace(title))
}

// isGenericEpisodeTitle reports placeholder titles such as "S01E02", "Episode 02", "001",
// "OVA 01" or "TBA" that carry no episode name.
func isGenericEpisodeTitle(title string) bool {
	t := strings.TrimSpace(title)
	return t == "" || reGenericEpisodeTitle.MatchString(t) || isUnannouncedTitle(t)
}

var reBareNumberTitle = regexp.MustCompile(`^\d{1,4}$`)

// isPlaceholderTitle is isGenericEpisodeTitle for the title of a known episode: a bare number is
// a placeholder only when it is one of epNums, the episode's own numbers ("4" for episode 4).
// Any other number is a real name, such as Squid Game S03E04 "222" or "1984". With no known
// numbers every bare number is a placeholder, as in isGenericEpisodeTitle.
func isPlaceholderTitle(title string, epNums ...*int) bool {
	t := strings.TrimSpace(title)
	if !reBareNumberTitle.MatchString(t) {
		return isGenericEpisodeTitle(t)
	}
	n, err := strconv.Atoi(t)
	if err != nil {
		return true
	}
	known := false
	for _, ep := range epNums {
		if ep == nil {
			continue
		}
		known = true
		if *ep == n {
			return true
		}
	}
	return !known
}

// preferRemoteEpisodeTitle decides whether a matched TMDB episode name replaces the title an
// episode got from its filename. TMDB wins over filename text, which is often release junk or
// a fansub's own translation; an explicit .nfo <title> is kept. A placeholder TMDB name such as
// "Episode 5" never replaces a real local title, and "TBA" never replaces any title. epNums are
// the episode's numbers (file and TMDB-mapped), so a numeric TMDB name like "222" counts as a
// name (isPlaceholderTitle).
func preferRemoteEpisodeTitle(local, remote string, localFromNFO bool, epNums ...*int) bool {
	remote = strings.TrimSpace(remote)
	if remote == "" || isUnannouncedTitle(remote) {
		return false
	}
	if isGenericEpisodeTitle(local) {
		return true
	}
	if localFromNFO || isPlaceholderTitle(remote, epNums...) {
		return false
	}
	return true
}
