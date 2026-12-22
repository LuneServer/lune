import test from 'node:test';
import assert from 'node:assert/strict';
import {
  describeMaintenanceHeadline,
  describeManualRun,
  describeTaskState,
  formatExactDateTime,
  formatFrequency,
  formatNextRun,
  formatPastDay,
  formatRelativeExpiry,
  formatRelativeScanTime,
  ratingsLastWorkedAt,
} from '../src/components/console/maintenanceFormat.ts';
import type {
  MaintenanceConfig,
  MaintenanceRunReport,
  MaintenanceStatus,
  RatingsStatus,
  RatingsSyncReport,
} from '../src/lib/api.ts';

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
  assert.equal(describeTaskState('backup', richStatus, null, true, now).detailNote, 'Something went wrong while this was running.');
  assert.equal(describeTaskState('backup', richStatus, null, true, now).technical, 'disk full');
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

  // Running one task by hand without any full run must NOT claim maintenance as a whole ran.
  const singleTaskOnly = describeMaintenanceHeadline(
    {
      ...ranOk,
      last_run: { ...ranOk.last_run!, task: 'backup' },
      task_results: { backup: { finished_at: lastNight, outcome: 'completed', backup_bytes: 1024 } },
    },
    BASE_CFG,
    false,
    now,
  );
  assert.equal(singleTaskOnly.tone, 'idle');
  assert.equal(singleTaskOnly.title, 'Hasn’t run yet');

  // When a full run happened earlier and a single task runs later, overall status still describes the full run.
  const fullPlusSingle = describeMaintenanceHeadline(
    {
      ...ranOk,
      last_full_run: ranOk.last_run,
      last_run: { ...ranOk.last_run!, task: 'backup' },
    },
    BASE_CFG,
    false,
    now,
  );
  assert.equal(fullPlusSingle.tone, 'healthy');
  assert.equal(fullPlusSingle.title, 'Everything ran last night');

  // If any task failed, overall status reports the failure.
  const taskFailed = describeMaintenanceHeadline(
    {
      ...ranOk,
      last_full_run: ranOk.last_run,
      task_results: { backup: { finished_at: lastNight, outcome: 'failed', error: 'disk full' } },
    },
    BASE_CFG,
    false,
    now,
  );
  assert.equal(taskFailed.tone, 'danger');
  assert.equal(taskFailed.title, '1 task failed');

  // When automatic maintenance is turned off and nothing failed, say so plainly.
  const turnedOff = describeMaintenanceHeadline(
    { config: { ...BASE_CFG, enabled: false }, running: false },
    { ...BASE_CFG, enabled: false },
    false,
    now,
  );
  assert.equal(turnedOff.tone, 'idle');
  assert.equal(turnedOff.title, 'Automatic maintenance is off');
});

test('formatRelativeExpiry and formatExactDateTime produce plain invite/key expiry labels', () => {
  const now = new Date(2026, 11, 21, 22, 0, 0);
  assert.equal(formatRelativeExpiry(new Date(2026, 11, 21, 22, 25, 0).toISOString(), now), 'Expires in 25 minutes');
  assert.equal(formatRelativeExpiry(new Date(2026, 11, 22, 4, 0, 0).toISOString(), now), 'Expires in 6 hours');
  assert.equal(formatRelativeExpiry(new Date(2026, 11, 22, 22, 0, 0).toISOString(), now), 'Expires tomorrow');
  assert.equal(formatRelativeExpiry(new Date(2026, 11, 24, 22, 9, 0).toISOString(), now), 'Expires in 3 days');
  assert.equal(formatRelativeExpiry(new Date(2026, 11, 19, 22, 0, 0).toISOString(), now), 'Expired 2 days ago');
  assert.equal(formatExactDateTime(new Date(2026, 11, 24, 22, 9, 0).toISOString()), '24 December 2026, 22:09');
});

test('ratings failure shows last time it worked rather than the failed attempt timestamp', () => {
  const now = new Date(2026, 11, 21, 14, 0, 0);
  const workedAt = new Date(2026, 11, 5, 21, 14, 0).toISOString();
  const failedAt = new Date(2026, 11, 21, 13, 55, 0).toISOString();

  const failedRatings: RatingsStatus = {
    config: { imdb_enabled: true, has_mdblist_api_key: false },
    available_sources: ['imdb', 'tmdb'],
    running: false,
    stats: { total: 76, imdb: 76, rt_critic: 0, rt_audience: 0, metacritic: 0 },
    last_successful_at: workedAt,
    last_sync: {
      started_at: failedAt,
      finished_at: failedAt,
      duration_ms: 200,
      imdb_matched: 0,
      imdb_error: 'HTTP 503',
      mdblist_fetched: 0,
    },
  };

  assert.equal(ratingsLastWorkedAt(failedRatings), workedAt);
  const state = describeTaskState('ratings', { config: BASE_CFG, running: false }, null, true, now, failedRatings);
  assert.equal(state.tone, 'danger');
  assert.equal(state.summary, 'Latest try failed · last worked 5 December');
  assert.equal(state.detailNote, 'Couldn’t get ratings from IMDb.');
  assert.equal(state.technical, 'IMDb: HTTP 503');

  // If no sync ever worked, do not show the failed attempt's time as a success.
  const neverWorked: RatingsStatus = { ...failedRatings, last_successful_at: undefined };
  assert.equal(ratingsLastWorkedAt(neverWorked), undefined);
  const stateNever = describeTaskState('ratings', { config: BASE_CFG, running: false }, null, true, now, neverWorked);
  assert.equal(stateNever.tone, 'danger');
  assert.equal(stateNever.summary, 'Latest try failed');
});

const NOW = new Date(2026, 11, 21, 14, 0, 0);
const AT_3AM = new Date(2026, 11, 21, 3, 0, 0).toISOString();
const AT_9AM = new Date(2026, 11, 21, 9, 0, 0).toISOString();
const RUN: MaintenanceRunReport = {
  started_at: AT_3AM,
  finished_at: AT_3AM,
  duration_ms: 420,
  trigger: 'scheduled',
  outcome: 'completed',
  artwork_files_removed: 0,
  artwork_bytes_freed: 0,
  transcode_items_removed: 0,
  transcode_bytes_freed: 0,
  audit_events_pruned: 0,
  database_optimized: false,
  chapter_thumbnails_generated: 0,
};

function ratings(last_sync: Partial<RatingsSyncReport>, last_successful_at?: string): RatingsStatus {
  return {
    config: { imdb_enabled: true, has_mdblist_api_key: true },
    available_sources: [],
    running: false,
    stats: { imdb: 12, rt_critic: 0, metacritic: 0 },
    last_sync: { started_at: AT_3AM, finished_at: AT_3AM, ...last_sync },
    last_successful_at,
  } as unknown as RatingsStatus;
}

test('a new-media pass is not taken for a full pass', () => {
  const status: MaintenanceStatus = {
    config: BASE_CFG,
    running: false,
    last_run: { ...RUN, trigger: 'new_media', trickplay_total: 3, trickplay_existing: 2, trickplay_generated: 1 },
  };
  assert.equal(describeMaintenanceHeadline(status, BASE_CFG, false, NOW).title, 'Hasn’t run yet');
  assert.equal(describeTaskState('artwork', status, null, true, NOW).summary, 'Not run yet');
  assert.equal(describeTaskState('trickplay', status, null, true, NOW).summary, '2 of 3 titles');
});

test('a ratings failure clears once a later refresh worked', () => {
  const status: MaintenanceStatus = {
    config: BASE_CFG,
    running: false,
    last_full_run: { ...RUN, errors: ['external ratings: imdb: offline'] },
    task_results: { ratings: { finished_at: AT_3AM, outcome: 'failed', error: 'imdb: offline' } },
  };
  const failing = ratings({ imdb_error: 'offline' });
  assert.equal(describeMaintenanceHeadline(status, BASE_CFG, false, NOW, failing).title, '1 task failed');
  assert.equal(describeTaskState('ratings', status, null, true, NOW, failing).tone, 'danger');

  const fixed = ratings({ finished_at: AT_9AM }, AT_9AM);
  const head = describeMaintenanceHeadline(status, BASE_CFG, false, NOW, fixed);
  assert.equal(head.title, 'Last full run had a problem last night');
  assert.equal(head.tone, 'warning');
  const row = describeTaskState('ratings', status, null, true, NOW, fixed);
  assert.equal(row.tone, 'healthy');
  assert.equal(row.summary, 'Today, 12 matched');
});

test('a task that is switched off does not count as failing', () => {
  const status: MaintenanceStatus = {
    config: BASE_CFG,
    running: false,
    last_full_run: RUN,
    task_results: { backup: { finished_at: AT_3AM, outcome: 'failed', error: 'disk full' } },
  };
  const off = { ...BASE_CFG, backup_database: false };
  assert.equal(describeMaintenanceHeadline(status, off, false, NOW).title, 'Everything ran last night');
  assert.deepEqual(describeTaskState('backup', status, null, false, NOW), {
    tone: 'idle',
    summary: 'Off',
    detailNote: 'The last try failed.',
    technical: 'disk full',
  });
});

test('reaching MDBList’s daily limit is not a failure', () => {
  const limited = ratings({ mdblist_rate_limited: true, imdb_matched: 12 }, AT_3AM);
  for (const result of [
    { finished_at: AT_3AM, outcome: 'completed', imdb_matched: 12 },
    // As older servers saved it.
    { finished_at: AT_3AM, outcome: 'failed', error: 'mdblist rate limit reached', imdb_matched: 12 },
  ]) {
    const status = {
      config: BASE_CFG,
      running: false,
      last_full_run: { ...RUN, errors: result.error ? [`external ratings: ${result.error}`] : undefined },
      task_results: { ratings: result },
    } as MaintenanceStatus;
    assert.equal(describeMaintenanceHeadline(status, BASE_CFG, false, NOW, limited).title, 'Everything ran last night');
    const row = describeTaskState('ratings', status, null, true, NOW, limited);
    assert.equal(row.tone, 'healthy');
    assert.equal(row.summary, 'Last night, 12 matched');
    assert.match(row.detailNote ?? '', /daily limit/);
  }
  // With IMDb off, a refresh that stopped at once did not update anything.
  assert.equal(ratingsLastWorkedAt(ratings({ mdblist_rate_limited: true })), undefined);
});

test('expiry goes by the calendar day', () => {
  const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 0, 0).toISOString();
  const morning = new Date(2026, 11, 21, 8, 0, 0);
  const evening = new Date(2026, 11, 21, 22, 0, 0);
  assert.equal(formatRelativeExpiry(at(22, 9), morning), 'Expires tomorrow');
  assert.equal(formatRelativeExpiry(at(23, 6), evening), 'Expires in 2 days');
  assert.equal(formatRelativeExpiry(at(20, 23), morning), 'Expired yesterday');
  assert.equal(formatRelativeExpiry(at(19, 23), morning), 'Expired 2 days ago');
});

test('a manual run names what failed as well as what was skipped', () => {
  const skipped = [{ task: 'trickplay', reason: 'Playback in progress' }];
  assert.deepEqual(describeManualRun('Maintenance', { ...RUN, outcome: 'partial', skipped, errors: ['database backup: disk full'] }), {
    text: 'Maintenance finished, but part of it didn’t work. Some tasks paused (Scrubbing previews: Playback in progress).',
    warn: true,
    technical: 'database backup: disk full',
  });
  assert.equal(
    describeManualRun('Maintenance', { ...RUN, outcome: 'partial', skipped }).text,
    'Maintenance finished with paused tasks (Scrubbing previews: Playback in progress).',
  );
  assert.equal(describeManualRun('Scrubbing previews', { ...RUN, task: 'trickplay', outcome: 'skipped', skipped }).text, 'Scrubbing previews paused (Scrubbing previews: Playback in progress).');
  assert.deepEqual(describeManualRun('Maintenance', RUN), { text: 'Maintenance finished.', warn: false });
});
