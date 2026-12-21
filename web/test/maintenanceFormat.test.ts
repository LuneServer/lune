import test from 'node:test';
import assert from 'node:assert/strict';
import {
  describeMaintenanceHeadline,
  describeTaskState,
  formatFrequency,
  formatNextRun,
  formatPastDay,
  formatRelativeScanTime,
} from '../src/components/console/maintenanceFormat.ts';
import type { MaintenanceConfig, MaintenanceStatus } from '../src/lib/api.ts';

const BASE_CFG: MaintenanceConfig = {
  enabled: true,
  interval_hours: 24,
  schedule_time: '03:00',
  cleanup_orphaned_artwork: true,
  artwork_grace_hours: 24,
  cleanup_transcode_cache: true,
  subtitle_cache_days: 30,
  prune_audit_logs: true,
  audit_retention_days: 90,
  optimize_database: true,
  generate_chapter_thumbnails: true,
  generate_trickplay: true,
  trickplay_interval_seconds: 10,
  trickplay_width: 320,
  sync_external_ratings: true,
  backup_database: true,
  backup_retention_count: 7,
};

test('formatPastDay uses Last night, Today, Yesterday, and day-month labels', () => {
  const now = new Date(2026, 11, 21, 14, 0, 0); // 21 Dec 2026 14:00 local
  assert.equal(formatPastDay(new Date(2026, 11, 21, 3, 0, 0).toISOString(), now), 'Last night');
  assert.equal(formatPastDay(new Date(2026, 11, 21, 11, 30, 0).toISOString(), now), 'Today');
  assert.equal(formatPastDay(new Date(2026, 11, 20, 15, 0, 0).toISOString(), now), 'Yesterday');
  assert.equal(formatPastDay(new Date(2026, 11, 5, 3, 0, 0).toISOString(), now), '5 December');
});

test('formatFrequency and formatNextRun read in plain English', () => {
  const now = new Date(2026, 11, 21, 14, 0, 0);
  assert.equal(formatFrequency(24), 'every day');
  assert.equal(formatFrequency(12), 'every 12 hours');
  assert.equal(formatFrequency(72), 'every 3 days');
  assert.equal(formatFrequency(168), 'every week');
  assert.equal(formatNextRun(new Date(2026, 11, 22, 3, 0, 0).toISOString(), now), 'tomorrow at 03:00');
  assert.equal(formatNextRun(new Date(2026, 11, 21, 18, 30, 0).toISOString(), now), 'today at 18:30');
});

test('formatRelativeScanTime formats recent and older library scans', () => {
  const now = new Date(2026, 11, 21, 14, 0, 0);
  assert.equal(formatRelativeScanTime(new Date(2026, 11, 21, 13, 59, 40).toISOString(), now), 'just now');
  assert.equal(formatRelativeScanTime(new Date(2026, 11, 21, 13, 48, 0).toISOString(), now), '12 min ago');
  assert.equal(formatRelativeScanTime(new Date(2026, 11, 21, 11, 0, 0).toISOString(), now), '3 hours ago');
  assert.equal(formatRelativeScanTime(new Date(2026, 11, 20, 10, 0, 0).toISOString(), now), 'yesterday');
});

test('describeTaskState distinguishes never run, running, skipped, failed, and real completed results', () => {
  const now = new Date(2026, 11, 21, 14, 0, 0);
  const lastNight = new Date(2026, 11, 21, 3, 0, 0).toISOString();

  // Never run
  const emptyStatus: MaintenanceStatus = { config: BASE_CFG, running: false };
  assert.deepEqual(describeTaskState('artwork', emptyStatus, null, true, now), {
    tone: 'idle',
    summary: 'Not run yet',
  });
  assert.deepEqual(describeTaskState('artwork', emptyStatus, null, false, now), {
    tone: 'idle',
    summary: 'Off',
  });

  // Running
  const runningStatus: MaintenanceStatus = {
    config: BASE_CFG,
    running: true,
    progress: { stage: 'trickplay', label: 'Generating scrubbing previews', completed: 4, total: 10, percent: 40, step: 1, total_steps: 1 },
  };
  const runningState = describeTaskState('trickplay', runningStatus, 'trickplay', true, now);
  assert.equal(runningState.tone, 'live');
  assert.equal(runningState.summary, 'Running… 40%');

  // Completed, skipped, and failed per-task results
  const richStatus: MaintenanceStatus = {
    config: BASE_CFG,
    running: false,
    task_results: {
      artwork: { finished_at: lastNight, outcome: 'completed', items_removed: 4, bytes_freed: 10 * 1024 * 1024 },
      trickplay: { finished_at: lastNight, outcome: 'skipped', reason: 'Playback in progress' },
      backup: { finished_at: lastNight, outcome: 'failed', error: 'disk full' },
      chapter_thumbnails: { finished_at: lastNight, outcome: 'completed', existing: 12, total: 15, generated: 2 },
    },
  };
  assert.equal(describeTaskState('artwork', richStatus, null, true, now).summary, 'Last night, freed 10.0 MB');
  assert.equal(describeTaskState('trickplay', richStatus, null, true, now).tone, 'warning');
  assert.equal(describeTaskState('trickplay', richStatus, null, true, now).summary, 'Paused, someone is watching');
  assert.equal(describeTaskState('backup', richStatus, null, true, now).tone, 'danger');
  assert.equal(describeTaskState('backup', richStatus, null, true, now).detailNote, 'disk full');
  assert.equal(describeTaskState('chapter_thumbnails', richStatus, null, true, now).summary, '12 of 15 chapters');
});

test('describeMaintenanceHeadline reports real state without inventing past runs', () => {
  const now = new Date(2026, 11, 21, 14, 0, 0);
  const tomorrow3am = new Date(2026, 11, 22, 3, 0, 0).toISOString();
  const neverRun: MaintenanceStatus = { config: BASE_CFG, running: false, next_run_at: tomorrow3am };
  const h1 = describeMaintenanceHeadline(neverRun, BASE_CFG, false, now);
  assert.equal(h1.title, 'Hasn’t run yet');
  assert.equal(h1.subtitle, 'Next run tomorrow at 03:00 · every day');

  const lastNight = new Date(2026, 11, 21, 3, 0, 0).toISOString();
  const ranOk: MaintenanceStatus = {
    config: BASE_CFG,
    running: false,
    next_run_at: tomorrow3am,
    last_run: {
      started_at: lastNight,
      finished_at: lastNight,
      duration_ms: 420,
      trigger: 'scheduled',
      outcome: 'completed',
      artwork_files_removed: 0,
      artwork_bytes_freed: 0,
      transcode_items_removed: 0,
      transcode_bytes_freed: 0,
      audit_events_pruned: 0,
      database_optimized: true,
      chapter_thumbnails_generated: 0,
    },
  };
  const h2 = describeMaintenanceHeadline(ranOk, BASE_CFG, false, now);
  assert.equal(h2.tone, 'healthy');
  assert.equal(h2.title, 'Everything ran last night');

  const singleTask = describeMaintenanceHeadline(
    { ...ranOk, last_run: { ...ranOk.last_run!, task: 'backup' } },
    BASE_CFG,
    false,
    now,
  );
  assert.equal(singleTask.title, 'Back up the database ran last night');
});
