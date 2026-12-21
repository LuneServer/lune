package maintenance

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/store"
)

func TestService_RunNowGuardrailsAndCleanup(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	// Seed a library and one media item referencing a poster and one cast portrait.
	lib := store.Library{ID: "lib-1", Name: "Movies", Kind: "movies", RootPath: t.TempDir()}
	if err := db.CreateLibrary(ctx, lib); err != nil {
		t.Fatalf("CreateLibrary: %v", err)
	}

	artDir := filepath.Join(dataDir, "artwork")
	refPoster := filepath.Join(artDir, "item-1", "poster.jpg")
	refW1280Backdrop := filepath.Join(artDir, "tmdb", "w1280", "du", "DuneBG.jpg")
	upgradedOrigBackdrop := filepath.Join(artDir, "tmdb", "original", "du", "DuneBG.jpg")
	orphanOldPoster := filepath.Join(artDir, "deleted-item", "poster.jpg")
	orphanRecentPoster := filepath.Join(artDir, "brand-new", "poster.jpg")
	refPerson := filepath.Join(artDir, "people", "actor1.jpg")
	orphanOldPerson := filepath.Join(artDir, "people", "old-actor.jpg")

	// Resized-artwork thumbnails: never counted as orphans, pruned only once idle for 30+ days.
	activeThumb := filepath.Join(artDir, "thumbs", "ab", "abcd_w360.jpg")
	activeMarker := filepath.Join(artDir, "thumbs", "ab", "abcd_w1280.jpg.orig")
	idleThumb := filepath.Join(artDir, "thumbs", "cd", "cdef_w360.jpg")

	for _, p := range []string{refPoster, refW1280Backdrop, upgradedOrigBackdrop, orphanOldPoster, orphanRecentPoster, refPerson, orphanOldPerson, activeThumb, activeMarker, idleThumb} {
		_ = os.MkdirAll(filepath.Dir(p), 0o755)
		_ = os.WriteFile(p, []byte("jpeg-data"), 0o644)
	}
	oldTime := time.Now().Add(-72 * time.Hour)
	for _, p := range []string{refPoster, refW1280Backdrop, upgradedOrigBackdrop, orphanOldPoster, refPerson, orphanOldPerson, activeThumb, activeMarker} {
		_ = os.Chtimes(p, oldTime, oldTime)
	}
	idleTime := time.Now().Add(-31 * 24 * time.Hour)
	_ = os.Chtimes(idleThumb, idleTime, idleTime)

	if err := db.UpsertMediaItem(ctx, store.MediaItem{
		ID:           "item-1",
		LibraryID:    lib.ID,
		Kind:         "movie",
		Title:        "Dune",
		SortTitle:    "Dune",
		FilePath:     filepath.Join(lib.RootPath, "Dune.mkv"),
		PosterPath:   refPoster,
		BackdropPath: refW1280Backdrop,
		CastJSON:     `[{"name":"Actor One","profile_path":"/actor1.jpg"}]`,
	}); err != nil {
		t.Fatalf("UpsertMediaItem: %v", err)
	}

	// Seed transcode dirs: one active, one old abandoned, plus one old and one recent extracted .vtt.
	transDir := filepath.Join(dataDir, "transcode")
	activeSessionDir := filepath.Join(transDir, "active-sess")
	staleSessionDir := filepath.Join(transDir, "stale-sess")
	subsDir := filepath.Join(transDir, "subs")
	oldSub := filepath.Join(subsDir, "old.vtt")
	freshSub := filepath.Join(subsDir, "fresh.vtt")

	for _, d := range []string{activeSessionDir, staleSessionDir, subsDir} {
		_ = os.MkdirAll(d, 0o755)
	}
	_ = os.WriteFile(filepath.Join(activeSessionDir, "index.m3u8"), []byte("#EXTM3U"), 0o644)
	_ = os.WriteFile(filepath.Join(staleSessionDir, "index.m3u8"), []byte("#EXTM3U"), 0o644)
	_ = os.WriteFile(oldSub, []byte("WEBVTT"), 0o644)
	_ = os.WriteFile(freshSub, []byte("WEBVTT"), 0o644)

	veryOld := time.Now().Add(-45 * 24 * time.Hour)
	_ = os.Chtimes(activeSessionDir, oldTime, oldTime)
	_ = os.Chtimes(staleSessionDir, oldTime, oldTime)
	_ = os.Chtimes(oldSub, veryOld, veryOld)

	// Seed one old audit event and one recent audit event.
	_ = db.InsertAuditEvent(ctx, store.AuditEvent{EventType: "auth.login", ClientIP: "127.0.0.1", Detail: "recent"})
	_ = db.InsertAuditEvent(ctx, store.AuditEvent{EventType: "auth.login", ClientIP: "127.0.0.1", Detail: "old"})
	// Age the "old" event directly via PruneAuditEventsBefore boundary test: wait, use a separate check or update via setting?
	// We can test retention with a custom service config and verify recent event survives while old pruned works via SQLite.
	scanBusy := true
	svc := NewService(ctx, db, Options{
		DataDir:       dataDir,
		IsScanRunning: func() bool { return scanBusy },
		ActiveTranscodeDirs: func() map[string]struct{} {
			return map[string]struct{}{filepath.Clean(activeSessionDir): {}}
		},
	})

	// 1. When a scan is running, artwork cleanup must be skipped while transcode & DB still run.
	st, err := svc.RunNow(ctx)
	if err != nil {
		t.Fatalf("RunNow (scan busy): %v", err)
	}
	if st.LastRun == nil || !st.LastRun.SkippedArtworkScanBusy {
		t.Fatalf("expected SkippedArtworkScanBusy=true, got %+v", st.LastRun)
	}
	if _, err := os.Stat(orphanOldPoster); err != nil {
		t.Fatalf("expected orphan poster untouched while scan busy: %v", err)
	}
	if st.LastRun.TranscodeItemsRemoved != 2 {
		t.Fatalf("expected 2 stale transcode items removed (stale session + old sub), got %d", st.LastRun.TranscodeItemsRemoved)
	}
	if !st.LastRun.DatabaseOptimized {
		t.Fatalf("expected DatabaseOptimized=true")
	}
	if _, err := os.Stat(activeSessionDir); err != nil {
		t.Fatalf("expected active transcode dir preserved: %v", err)
	}
	if _, err := os.Stat(staleSessionDir); !os.IsNotExist(err) {
		t.Fatalf("expected stale transcode dir removed")
	}
	if _, err := os.Stat(oldSub); !os.IsNotExist(err) {
		t.Fatalf("expected old cached .vtt removed")
	}
	if _, err := os.Stat(freshSub); err != nil {
		t.Fatalf("expected fresh cached .vtt preserved: %v", err)
	}

	// 2. Once scan finishes, artwork cleanup removes old orphans while preserving referenced & recent files.
	scanBusy = false
	st, err = svc.RunNow(ctx)
	if err != nil {
		t.Fatalf("RunNow (scan idle): %v", err)
	}
	if st.LastRun == nil || st.LastRun.SkippedArtworkScanBusy {
		t.Fatalf("expected artwork sweep to run when scan idle: %+v", st.LastRun)
	}
	if st.LastRun.ArtworkFilesRemoved != 2 {
		t.Fatalf("expected 2 orphaned artwork files removed, got %d", st.LastRun.ArtworkFilesRemoved)
	}
	if _, err := os.Stat(refPoster); err != nil {
		t.Fatalf("expected referenced poster preserved: %v", err)
	}
	if _, err := os.Stat(upgradedOrigBackdrop); err != nil {
		t.Fatalf("expected lazily upgraded TMDB original backdrop preserved while w1280 sibling is referenced: %v", err)
	}
	if _, err := os.Stat(refPerson); err != nil {
		t.Fatalf("expected referenced person photo preserved: %v", err)
	}
	if _, err := os.Stat(orphanRecentPoster); err != nil {
		t.Fatalf("expected recent orphan within grace window preserved: %v", err)
	}
	if _, err := os.Stat(orphanOldPoster); !os.IsNotExist(err) {
		t.Fatalf("expected old orphan poster removed")
	}
	if _, err := os.Stat(orphanOldPerson); !os.IsNotExist(err) {
		t.Fatalf("expected old orphan person photo removed")
	}
	for _, p := range []string{activeThumb, activeMarker} {
		if _, err := os.Stat(p); err != nil {
			t.Fatalf("expected recently served thumbnail %s preserved: %v", p, err)
		}
	}
	if _, err := os.Stat(idleThumb); !os.IsNotExist(err) {
		t.Fatalf("expected idle thumbnail pruned")
	}

	// 3. Config validation & persistence across restart.
	bad := DefaultConfig()
	bad.IntervalHours = 0
	if _, err := svc.UpdateConfig(ctx, bad); err == nil {
		t.Fatal("expected invalid interval_hours to fail validation")
	}

	custom := DefaultConfig()
	custom.Enabled = false
	custom.IntervalHours = 72
	custom.AuditRetentionDays = 30
	if _, err := svc.UpdateConfig(ctx, custom); err != nil {
		t.Fatalf("UpdateConfig: %v", err)
	}

	reloaded := NewService(ctx, db, Options{DataDir: dataDir})
	got := reloaded.Status()
	if got.Config.Enabled || got.Config.IntervalHours != 72 || got.Config.AuditRetentionDays != 30 {
		t.Fatalf("expected persisted maintenance config after reload, got %+v", got.Config)
	}
	if got.LastRun == nil || got.LastRun.ArtworkFilesRemoved != 2 {
		t.Fatalf("expected persisted last_run after reload, got %+v", got.LastRun)
	}
}

func TestScheduleTimeValidationAndNextRun(t *testing.T) {
	for _, valid := range []string{"", "00:00", "03:00", "23:59"} {
		cfg := DefaultConfig()
		cfg.ScheduleTime = valid
		if err := cfg.Validate(); err != nil {
			t.Fatalf("expected schedule_time %q to be valid, got %v", valid, err)
		}
	}
	for _, invalid := range []string{"3:00", "24:00", "12:60", "ab:cd", "03:00:00"} {
		cfg := DefaultConfig()
		cfg.ScheduleTime = invalid
		if err := cfg.Validate(); err == nil {
			t.Fatalf("expected schedule_time %q to fail validation", invalid)
		}
	}

	loc := time.UTC
	cfg := DefaultConfig()
	cfg.IntervalHours = 24
	cfg.ScheduleTime = "03:00"

	// Before 03:00 -> runs today at 03:00.
	nowBefore := time.Date(2026, 11, 26, 1, 30, 0, 0, loc)
	next := computeNextRun(nowBefore, cfg, nil, time.Time{}, loc)
	want := time.Date(2026, 11, 26, 3, 0, 0, 0, loc)
	if !next.Equal(want) {
		t.Fatalf("before 03:00: got %v, want %v", next, want)
	}

	// After 03:00 -> runs tomorrow at 03:00.
	nowAfter := time.Date(2026, 11, 26, 10, 0, 0, 0, loc)
	next = computeNextRun(nowAfter, cfg, nil, time.Time{}, loc)
	want = time.Date(2026, 11, 27, 3, 0, 0, 0, loc)
	if !next.Equal(want) {
		t.Fatalf("after 03:00: got %v, want %v", next, want)
	}

	// Multi-day interval (72h = 3 days) after a scheduled run -> 3 days later at 03:00,
	// even if a manual run happened later that day and overwrote lastRun.
	cfg3d := DefaultConfig()
	cfg3d.IntervalHours = 72
	cfg3d.ScheduleTime = "03:00"
	scheduledAt := time.Date(2026, 11, 26, 3, 0, 5, 0, loc)
	laterManual := &RunReport{
		Trigger:    "manual",
		FinishedAt: time.Date(2026, 11, 26, 14, 0, 0, 0, loc),
	}
	next = computeNextRun(time.Date(2026, 11, 26, 14, 5, 0, 0, loc), cfg3d, laterManual, scheduledAt, loc)
	want = time.Date(2026, 11, 29, 3, 0, 0, 0, loc)
	if !next.Equal(want) {
		t.Fatalf("72h scheduled preserved across manual run: got %v, want %v", next, want)
	}

	// Sub-day interval (12h) anchored at 03:00 -> 15:00 when now is 10:00.
	cfg12h := DefaultConfig()
	cfg12h.IntervalHours = 12
	cfg12h.ScheduleTime = "03:00"
	next = computeNextRun(nowAfter, cfg12h, nil, time.Time{}, loc)
	want = time.Date(2026, 11, 26, 15, 0, 0, 0, loc)
	if !next.Equal(want) {
		t.Fatalf("12h anchored at 03:00: got %v, want %v", next, want)
	}
}

func TestRollingScheduleTimePersistsAndCanceledRunPersistsReport(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	svc := NewService(ctx, db, Options{DataDir: dataDir})

	// Explicit empty schedule_time (Rolling) must survive reload instead of reverting to "03:00".
	rolling := DefaultConfig()
	rolling.ScheduleTime = ""
	if _, err := svc.UpdateConfig(ctx, rolling); err != nil {
		t.Fatalf("UpdateConfig rolling: %v", err)
	}
	reloaded := NewService(ctx, db, Options{DataDir: dataDir})
	if reloaded.Status().Config.ScheduleTime != "" {
		t.Fatalf("expected empty schedule_time to persist across reload, got %q", reloaded.Status().Config.ScheduleTime)
	}

	// A run whose operation context is already canceled must still persist its terminal RunReport.
	canceledCtx, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := svc.RunNow(canceledCtx); err != nil {
		t.Fatalf("RunNow with canceled ctx: %v", err)
	}
	reloadedAfterCancel := NewService(ctx, db, Options{DataDir: dataDir})
	if reloadedAfterCancel.Status().LastRun == nil {
		t.Fatal("expected terminal RunReport to be persisted even when run context was canceled")
	}
}

func TestTaskResultsPersistAcrossSingleTaskRunsAndReload(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	svc := NewService(ctx, db, Options{
		DataDir: dataDir,
		SyncExternalRatings: func(context.Context) (RatingsResult, error) {
			return RatingsResult{IMDbMatched: 42}, nil
		},
	})

	// Run database optimize, then run ratings alone; both tasks should remain recorded in TaskResults.
	if _, err := svc.RunTask(ctx, TaskOptimizeDB); err != nil {
		t.Fatalf("RunTask optimize_db: %v", err)
	}
	st, err := svc.RunTask(ctx, TaskRatings)
	if err != nil {
		t.Fatalf("RunTask ratings: %v", err)
	}
	if st.TaskResults[TaskOptimizeDB].Outcome != OutcomeCompleted {
		t.Fatalf("expected optimize_db outcome %q to remain after running ratings, got %+v", OutcomeCompleted, st.TaskResults[TaskOptimizeDB])
	}
	if st.TaskResults[TaskRatings].Outcome != OutcomeCompleted || st.TaskResults[TaskRatings].IMDbMatched != 42 {
		t.Fatalf("expected ratings outcome completed with 42 matched, got %+v", st.TaskResults[TaskRatings])
	}

	// Reload from SQLite and verify TaskResults persisted without a migration.
	reloaded := NewService(ctx, db, Options{DataDir: dataDir})
	got := reloaded.Status().TaskResults
	if got[TaskOptimizeDB].Outcome != OutcomeCompleted {
		t.Fatalf("reloaded optimize_db outcome = %q, want %q", got[TaskOptimizeDB].Outcome, OutcomeCompleted)
	}
	if got[TaskRatings].IMDbMatched != 42 {
		t.Fatalf("reloaded ratings imdb_matched = %d, want 42", got[TaskRatings].IMDbMatched)
	}
	if reloaded.Status().LastFullRun != nil {
		t.Fatalf("single-task runs must not populate LastFullRun, got %+v", reloaded.Status().LastFullRun)
	}

	// Running a full pass populates LastFullRun, and a subsequent single-task run leaves it intact.
	if _, err := svc.RunNow(ctx); err != nil {
		t.Fatalf("RunNow full pass: %v", err)
	}
	fullAt := svc.Status().LastFullRun
	if fullAt == nil || fullAt.Task != "" {
		t.Fatalf("expected full pass in LastFullRun, got %+v", fullAt)
	}
	if _, err := svc.RunTask(ctx, TaskOptimizeDB); err != nil {
		t.Fatalf("RunTask after full pass: %v", err)
	}
	reloaded2 := NewService(ctx, db, Options{DataDir: dataDir})
	if reloaded2.Status().LastFullRun == nil || !reloaded2.Status().LastFullRun.FinishedAt.Equal(fullAt.FinishedAt) {
		t.Fatalf("reloaded LastFullRun = %+v, want FinishedAt %v", reloaded2.Status().LastFullRun, fullAt.FinishedAt)
	}
}
