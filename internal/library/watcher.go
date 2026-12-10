package library

import (
	"context"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/fsnotify/fsnotify"

	"github.com/LuneServer/lune/internal/store"
)

type watchedDir struct {
	libID    string
	rootPath string
}

// Watcher monitors registered library directories with fsnotify + debouncing and runs
// an optional periodic fallback scan (useful on FUSE/network filesystems like Unraid /mnt/user).
type Watcher struct {
	svc      *Service
	debounce time.Duration
	interval time.Duration

	mu      sync.Mutex
	fsw     *fsnotify.Watcher
	dirInfo map[string]watchedDir
	libCfg  map[string]store.Library
	timers  map[string]*time.Timer
	syncCh  chan struct{}
}

// NewWatcher constructs a background library watcher.
func NewWatcher(svc *Service, periodicInterval time.Duration) *Watcher {
	return &Watcher{
		svc:      svc,
		debounce: 5 * time.Second,
		interval: periodicInterval,
		dirInfo:  make(map[string]watchedDir),
		libCfg:   make(map[string]store.Library),
		timers:   make(map[string]*time.Timer),
		syncCh:   make(chan struct{}, 1),
	}
}

// NotifyLibrariesChanged triggers a watch-set refresh after a library is added, updated, or removed.
func (w *Watcher) NotifyLibrariesChanged() {
	if w == nil {
		return
	}
	select {
	case w.syncCh <- struct{}{}:
	default:
	}
}

// Run blocks until ctx is canceled, watching library roots and triggering debounced incremental scans.
func (w *Watcher) Run(ctx context.Context) {
	fsw, err := fsnotify.NewWatcher()
	if err != nil {
		w.svc.logger.Warn("fsnotify unavailable; falling back to periodic scans only", "error", err)
	} else {
		w.mu.Lock()
		w.fsw = fsw
		w.mu.Unlock()
		defer fsw.Close()
		w.syncWatches(ctx)
	}

	if w.svc.HasEnricher() {
		go func() {
			if err := w.svc.BackfillStaleLibraries(ctx); err != nil && ctx.Err() == nil {
				w.svc.logger.Warn("startup metadata backfill check failed", "error", err)
			}
		}()
	}

	var periodicCh <-chan time.Time
	if w.interval > 0 {
		t := time.NewTicker(w.interval)
		defer t.Stop()
		periodicCh = t.C
	}

	var eventsCh <-chan fsnotify.Event
	var errsCh <-chan error
	if fsw != nil {
		eventsCh = fsw.Events
		errsCh = fsw.Errors
	}

	for {
		select {
		case <-ctx.Done():
			w.stopTimers()
			return

		case <-w.syncCh:
			if fsw != nil {
				w.syncWatches(ctx)
			}

		case <-periodicCh:
			w.scanAll(ctx)

		case ev, ok := <-eventsCh:
			if !ok {
				return
			}
			w.handleEvent(ctx, ev)

		case err, ok := <-errsCh:
			if !ok {
				return
			}
			w.svc.logger.Warn("library watcher error", "error", err)
		}
	}
}

func (w *Watcher) handleEvent(ctx context.Context, ev fsnotify.Event) {
	if ev.Op&(fsnotify.Create|fsnotify.Write|fsnotify.Remove|fsnotify.Rename) == 0 {
		return
	}
	info, lib, ok := w.watchInfoForPath(ev.Name)
	if !ok {
		return
	}

	// Creating, editing, or deleting a .luneignore file must always refresh watches
	// and trigger a debounced scan so newly ignored/un-ignored files update automatically.
	if filepath.Base(ev.Name) == IgnoreFileName {
		w.syncWatches(ctx)
		w.scheduleScan(ctx, info.libID)
		return
	}

	st, statErr := os.Stat(ev.Name)
	isDir := statErr == nil && st.IsDir()

	// Skip events for paths matched by ignore rules.
	matcher := NewIgnoreMatcherForPath(info.rootPath, lib.IgnorePatterns, ev.Name)
	if matcher.MatchPath(ev.Name, isDir) {
		return
	}

	// If a new non-ignored subdirectory was created, watch it too.
	if ev.Op&fsnotify.Create != 0 && isDir {
		w.watchSubtree(ev.Name, info.rootPath, lib)
	}
	if ev.Op&(fsnotify.Remove|fsnotify.Rename) != 0 {
		w.removeWatchIfPresent(filepath.Clean(ev.Name))
	}
	w.scheduleScan(ctx, info.libID)
}

func (w *Watcher) syncWatches(ctx context.Context) {
	libs, err := w.svc.ListLibraries(ctx)
	if err != nil {
		return
	}

	desired := make(map[string]watchedDir)
	nextCfg := make(map[string]store.Library, len(libs))
	for _, lib := range libs {
		nextCfg[lib.ID] = lib
		for _, root := range lib.AllPaths() {
			collectWatchDirs(root, root, lib, desired)
		}
	}

	w.mu.Lock()
	defer w.mu.Unlock()
	w.libCfg = nextCfg
	if w.fsw == nil {
		return
	}
	// Remove stale watches for deleted libraries, removed roots, or newly ignored directories.
	for dir := range w.dirInfo {
		if _, keep := desired[dir]; !keep {
			_ = w.fsw.Remove(dir)
			delete(w.dirInfo, dir)
		}
	}
	// Add watches for any newly desired directories.
	for dir, info := range desired {
		if _, exists := w.dirInfo[dir]; !exists {
			if err := w.fsw.Add(dir); err == nil {
				w.dirInfo[dir] = info
			}
		} else {
			w.dirInfo[dir] = info
		}
	}
}

func (w *Watcher) watchSubtree(startDir, rootPath string, lib store.Library) {
	desired := make(map[string]watchedDir)
	collectWatchDirs(startDir, rootPath, lib, desired)

	w.mu.Lock()
	defer w.mu.Unlock()
	if w.fsw == nil {
		return
	}
	for dir, info := range desired {
		if _, exists := w.dirInfo[dir]; !exists {
			if err := w.fsw.Add(dir); err == nil {
				w.dirInfo[dir] = info
			}
		}
	}
}

func (w *Watcher) removeWatchIfPresent(dir string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if _, ok := w.dirInfo[dir]; ok {
		if w.fsw != nil {
			_ = w.fsw.Remove(dir)
		}
		delete(w.dirInfo, dir)
	}
}

func collectWatchDirs(startDir, rootPath string, lib store.Library, out map[string]watchedDir) {
	cleanRoot := filepath.Clean(rootPath)
	cleanStart := filepath.Clean(startDir)

	var ignore *IgnoreMatcher
	if cleanStart == cleanRoot {
		ignore = NewIgnoreMatcher(cleanRoot, lib.IgnorePatterns)
	} else {
		ignore = NewIgnoreMatcherForPath(cleanRoot, lib.IgnorePatterns, cleanStart)
		if ignore.MatchPath(cleanStart, true) {
			return
		}
	}

	_ = filepath.WalkDir(cleanStart, func(path string, d fs.DirEntry, err error) error {
		if err != nil || !d.IsDir() {
			return nil
		}
		cleanPath := filepath.Clean(path)
		if cleanPath != cleanRoot {
			name := d.Name()
			if name != "." && (strings.HasPrefix(name, ".") || name == "@eaDir" || name == "#recycle") {
				return filepath.SkipDir
			}
			ignore.PopTo(cleanPath)
			if ignore.MatchEntry(cleanPath, true) {
				return filepath.SkipDir
			}
		}
		_ = ignore.EnterDir(cleanPath)
		out[cleanPath] = watchedDir{libID: lib.ID, rootPath: cleanRoot}
		return nil
	})
}

func (w *Watcher) watchInfoForPath(path string) (watchedDir, store.Library, bool) {
	w.mu.Lock()
	defer w.mu.Unlock()

	dir := filepath.Clean(path)
	for {
		if info, ok := w.dirInfo[dir]; ok {
			return info, w.libCfg[info.libID], true
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return watchedDir{}, store.Library{}, false
		}
		dir = parent
	}
}

func (w *Watcher) watchedDirsSnapshot() map[string]string {
	w.mu.Lock()
	defer w.mu.Unlock()
	out := make(map[string]string, len(w.dirInfo))
	for dir, info := range w.dirInfo {
		out[dir] = info.libID
	}
	return out
}

func (w *Watcher) scheduleScan(ctx context.Context, libID string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if t, ok := w.timers[libID]; ok {
		t.Reset(w.debounce)
		return
	}
	w.timers[libID] = time.AfterFunc(w.debounce, func() {
		w.mu.Lock()
		delete(w.timers, libID)
		w.mu.Unlock()
		if ctx.Err() != nil {
			return
		}
		w.svc.logger.Info("auto-scanning library after filesystem change", "library_id", libID)
		_, _ = w.svc.StartScanAsync(ctx, libID, false)
	})
}

func (w *Watcher) scanAll(ctx context.Context) {
	libs, err := w.svc.ListLibraries(ctx)
	if err != nil {
		return
	}
	for _, lib := range libs {
		_, _ = w.svc.StartScanAsync(ctx, lib.ID, false)
	}
}

func (w *Watcher) stopTimers() {
	w.mu.Lock()
	defer w.mu.Unlock()
	for id, t := range w.timers {
		t.Stop()
		delete(w.timers, id)
	}
}
