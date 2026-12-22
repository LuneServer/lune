import type {
  MaintenanceConfig,
  MaintenanceRunReport,
  MaintenanceStatus,
  MaintenanceTask,
  MaintenanceTaskResult,
  RatingsStatus,
  RatingsSyncReport,
} from '../../lib/api';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return i === 0 ? `${Math.round(v)} B` : `${v.toFixed(1)} ${units[i]}`;
}

export interface MaintenanceTaskMeta {
  id: MaintenanceTask;
  name: string;
  shortDescription: string;
}

export const MAINTENANCE_TASKS: MaintenanceTaskMeta[] = [
  {
    id: 'artwork',
    name: 'Tidy unused artwork',
    shortDescription: 'Deletes posters and photos nothing uses any more',
  },
  {
    id: 'transcode_cache',
    name: 'Clear temporary video files',
    shortDescription: 'Leftovers from converting video and subtitles',
  },
  {
    id: 'audit',
    name: 'Trim the activity log',
    shortDescription: 'Removes older sign-in and server activity entries',
  },
  {
    id: 'chapter_thumbnails',
    name: 'Chapter pictures',
    shortDescription: 'Still frames for the chapter list',
  },
  {
    id: 'trickplay',
    name: 'Scrubbing previews',
    shortDescription: 'Thumbnails shown while you drag the timeline',
  },
  {
    id: 'ratings',
    name: 'Refresh ratings',
    shortDescription: 'IMDb and MDBList',
  },
  {
    id: 'optimize_db',
    name: 'Optimise the database',
    shortDescription: 'Keeps search and browsing quick',
  },
  {
    id: 'backup',
    name: 'Back up the database',
    shortDescription: 'Saves a copy of your Lune database',
  },
];

export const TASK_NAMES: Record<MaintenanceTask, string> = Object.fromEntries(
  MAINTENANCE_TASKS.map((t) => [t.id, t.name]),
) as Record<MaintenanceTask, string>;

export function taskEnabledInConfig(task: MaintenanceTask, cfg: MaintenanceConfig): boolean {
  switch (task) {
    case 'artwork':
      return cfg.cleanup_orphaned_artwork;
    case 'transcode_cache':
      return cfg.cleanup_transcode_cache;
    case 'audit':
      return cfg.prune_audit_logs;
    case 'chapter_thumbnails':
      return cfg.generate_chapter_thumbnails;
    case 'trickplay':
      return Boolean(cfg.generate_trickplay);
    case 'ratings':
      return cfg.sync_external_ratings ?? true;
    case 'optimize_db':
      return cfg.optimize_database;
    case 'backup':
      return cfg.backup_database ?? true;
  }
}

/** The line shown after someone ran one task, or all of them, by hand. */
export function describeManualRun(
  label: string,
  run: MaintenanceRunReport | undefined,
): { text: string; warn: boolean; technical?: string } {
  if (!run) return { text: `${label} finished.`, warn: false };
  if (run.canceled || run.outcome === 'canceled') return { text: `${label} cancelled.`, warn: true };
  const skipped = run.skipped ?? [];
  const errors = (run.errors ?? []).filter((e) => !isDailyLimitOnly(e)).join('; ');
  const failed = run.task ? `${label} didn’t finish.` : `${label} finished, but part of it didn’t work.`;
  if (skipped.length === 0) {
    return errors
      ? { text: failed, warn: true, technical: errors }
      : { text: `${label} finished.`, warn: false };
  }
  const reasons = skipped
    .map((s) => `${s.task in TASK_NAMES ? TASK_NAMES[s.task as MaintenanceTask] : s.task}: ${s.reason}`)
    .join('; ');
  if (errors) {
    return { text: `${failed} Some tasks paused (${reasons}).`, warn: true, technical: errors };
  }
  const allSkipped = run.outcome ? run.outcome === 'skipped' : Boolean(run.task);
  return {
    text: allSkipped ? `${label} paused (${reasons}).` : `${label} finished with paused tasks (${reasons}).`,
    warn: true,
  };
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Whole calendar days from `now` to `d`, whatever the time of day: 1 is tomorrow, -1 yesterday. */
function calendarDaysFrom(now: Date, d: Date): number {
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  return Math.round((start(d) - start(now)) / 86400000);
}

function sameCalendarDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/**
 * Plain human time for a completed past event:
 * - Today (00:00–05:59 when now is >= 06:00): "Last night"
 * - Same day: "Today" (or "Just now" / "12 min ago" if `preferRelative` is true)
 * - Yesterday: "Yesterday"
 * - Older: "5 December"
 */
export function formatPastDay(iso?: string, now: Date = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);

  if (sameCalendarDay(d, now)) {
    if (d.getHours() < 6 && now.getHours() >= 6) return 'Last night';
    return 'Today';
  }
  if (sameCalendarDay(d, yesterday)) {
    return d.getHours() >= 21 ? 'Last night' : 'Yesterday';
  }
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** Plain relative scan time ("just now", "12 min ago", "2 hours ago", "yesterday", "5 December"). */
export function formatRelativeScanTime(iso?: string, now: Date = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const diffSec = Math.max(0, Math.floor((now.getTime() - d.getTime()) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} min ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24 && sameCalendarDay(d, now)) {
    return diffHr === 1 ? '1 hour ago' : `${diffHr} hours ago`;
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameCalendarDay(d, yesterday)) return 'yesterday';
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** Plain frequency phrasing ("every day", "every 12 hours", "every 3 days", "every week"). */
export function formatFrequency(intervalHours: number): string {
  if (intervalHours === 24) return 'every day';
  if (intervalHours === 168) return 'every week';
  if (intervalHours % 24 === 0) {
    const days = intervalHours / 24;
    return `every ${days} days`;
  }
  return intervalHours === 1 ? 'every hour' : `every ${intervalHours} hours`;
}

/** Plain next-run phrasing ("tomorrow at 03:00", "today at 15:00", "24 December at 03:00"). */
export function formatNextRun(iso?: string, now: Date = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const hhmm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (sameCalendarDay(d, now)) return `today at ${hhmm}`;
  if (sameCalendarDay(d, tomorrow)) return `tomorrow at ${hhmm}`;
  return `${d.getDate()} ${MONTHS[d.getMonth()]} at ${hhmm}`;
}

/** Plain relative expiry phrasing for invites and API keys ("Expires in 3 days", "Expires tomorrow", "Expired 2 days ago"). */
export function formatRelativeExpiry(iso?: string, now: Date = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';

  const diffMs = d.getTime() - now.getTime();
  const absMin = Math.floor(Math.abs(diffMs) / 60000);
  const absHr = Math.round(Math.abs(diffMs) / 3600000);
  const absDays = Math.abs(calendarDaysFrom(now, d));
  const dateLabel =
    d.getFullYear() === now.getFullYear()
      ? `${d.getDate()} ${MONTHS[d.getMonth()]}`
      : `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;

  if (diffMs >= 0) {
    if (absMin < 1) return 'Expires in under a minute';
    if (absMin < 60) return `Expires in ${absMin} ${absMin === 1 ? 'minute' : 'minutes'}`;
    if (Math.abs(diffMs) < 24 * 3600000) {
      return `Expires in ${absHr} ${absHr === 1 ? 'hour' : 'hours'}`;
    }
    if (absDays === 1) return 'Expires tomorrow';
    if (absDays <= 60) return `Expires in ${absDays} days`;
    return `Expires ${dateLabel}`;
  }

  if (absMin < 1) return 'Expired just now';
  if (absMin < 60) return `Expired ${absMin} ${absMin === 1 ? 'minute' : 'minutes'} ago`;
  if (Math.abs(diffMs) < 24 * 3600000 && sameCalendarDay(d, now)) {
    return `Expired ${absHr} ${absHr === 1 ? 'hour' : 'hours'} ago`;
  }
  if (absDays === 1) return 'Expired yesterday';
  if (absDays <= 60) return `Expired ${absDays} days ago`;
  return `Expired ${dateLabel}`;
}

/** Exact local timestamp for tooltips and screen readers ("24 December 2026, 22:09"). */
export function formatExactDateTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** True when a provider failed. Stopping at MDBList's daily limit is normal on a free key, not a failure. */
export function ratingsSyncHasError(sync?: RatingsSyncReport | null): boolean {
  return Boolean(sync && (sync.imdb_error || sync.mdblist_error));
}

const DAILY_LIMIT_NOTE = 'Reached MDBList’s daily limit. The rest will be refreshed next time.';

/** Older servers saved the daily limit as an error. */
function isDailyLimitOnly(error?: string): boolean {
  return (error ?? '').replace(/^external ratings: /, '').trim() === 'mdblist rate limit reached';
}

/** Returns the timestamp of the last ratings sync that actually worked, never a failed attempt. */
export function ratingsLastWorkedAt(ratings?: RatingsStatus | null): string | undefined {
  if (!ratings) return undefined;
  if (ratings.last_successful_at) return ratings.last_successful_at;
  const sync = ratings.last_sync;
  if (sync?.finished_at && !ratingsSyncHasError(sync)) {
    const didNothing = sync.mdblist_rate_limited && !sync.mdblist_fetched && !sync.imdb_matched;
    if (!didNothing) return sync.finished_at;
  }
  return undefined;
}

/** What a failed ratings sync couldn't do, in plain words. */
export function ratingsProblem(sync?: RatingsSyncReport | null): string {
  if (!sync) return '';
  const parts: string[] = [];
  if (sync.imdb_error) parts.push('Couldn’t get ratings from IMDb.');
  if (sync.mdblist_error) {
    parts.push(
      /authentication failed/.test(sync.mdblist_error)
        ? 'MDBList didn’t accept your API key.'
        : 'Couldn’t get ratings from MDBList.',
    );
  }
  return parts.join(' ');
}

/** The exact errors of a failed ratings sync, for "Show details". */
export function ratingsErrorSummary(sync?: RatingsSyncReport | null): string {
  if (!sync) return '';
  const parts: string[] = [];
  if (sync.imdb_error) parts.push(`IMDb: ${sync.imdb_error}`);
  if (sync.mdblist_error) parts.push(`MDBList: ${sync.mdblist_error}`);
  return parts.join(' · ');
}

export type TaskDotTone = 'healthy' | 'warning' | 'danger' | 'live' | 'idle';

export interface TaskDisplayState {
  tone: TaskDotTone;
  pulse?: boolean;
  summary: string;
  detailNote?: string;
  /** The exact error, for "Show details". */
  technical?: string;
}

/** A pass over every task. A new-media pass names no task either, but only builds pictures. */
function isFullPass(run: MaintenanceRunReport): boolean {
  return !run.task && run.trigger !== 'new_media';
}

/** Derive a per-task result from `status.task_results`, falling back to `status.last_run` for older servers. */
export function resolveTaskResult(
  task: MaintenanceTask,
  status: MaintenanceStatus | null,
): MaintenanceTaskResult | undefined {
  if (!status) return undefined;
  const direct = status.task_results?.[task];
  if (direct) {
    return task === 'ratings' && isDailyLimitOnly(direct.error)
      ? { ...direct, outcome: 'completed', error: undefined }
      : direct;
  }
  const run = status.last_run;
  if (!run || !run.finished_at) return undefined;

  const skipped = run.skipped?.find((s) => s.task === task);
  if (skipped) {
    return { finished_at: run.finished_at, outcome: 'skipped', reason: skipped.reason };
  }
  if (task === 'artwork' && run.skipped_artwork_scan_busy) {
    return { finished_at: run.finished_at, outcome: 'skipped', reason: 'Library scan in progress' };
  }
  if (task === 'chapter_thumbnails' && run.skipped_chapters_busy) {
    return { finished_at: run.finished_at, outcome: 'skipped', reason: 'Scan or playback in progress' };
  }
  if (task === 'trickplay' && run.skipped_trickplay_busy) {
    return { finished_at: run.finished_at, outcome: 'skipped', reason: 'Scan or playback in progress' };
  }

  const singleTaskMatches = run.task === task;
  const fullPass =
    isFullPass(run) || (!run.task && (task === 'chapter_thumbnails' || task === 'trickplay'));
  if (!singleTaskMatches && !fullPass) return undefined;

  if (run.canceled || run.outcome === 'canceled') {
    return singleTaskMatches ? { finished_at: run.finished_at, outcome: 'canceled' } : undefined;
  }

  switch (task) {
    case 'artwork':
      if (singleTaskMatches || run.artwork_files_removed > 0 || run.artwork_bytes_freed > 0 || run.outcome === 'completed') {
        return {
          finished_at: run.finished_at,
          outcome: 'completed',
          items_removed: run.artwork_files_removed,
          bytes_freed: run.artwork_bytes_freed,
        };
      }
      return undefined;
    case 'transcode_cache':
      if (singleTaskMatches || run.transcode_items_removed > 0 || run.transcode_bytes_freed > 0 || run.outcome === 'completed') {
        return {
          finished_at: run.finished_at,
          outcome: 'completed',
          items_removed: run.transcode_items_removed,
          bytes_freed: run.transcode_bytes_freed,
        };
      }
      return undefined;
    case 'audit':
      if (singleTaskMatches || run.audit_events_pruned > 0 || run.outcome === 'completed') {
        return {
          finished_at: run.finished_at,
          outcome: 'completed',
          events_pruned: run.audit_events_pruned,
        };
      }
      return undefined;
    case 'chapter_thumbnails':
      if (singleTaskMatches || (run.chapter_thumbnails_total ?? 0) > 0 || run.chapter_thumbnails_generated > 0) {
        return {
          finished_at: run.finished_at,
          outcome: 'completed',
          generated: run.chapter_thumbnails_generated,
          existing: run.chapter_thumbnails_existing,
          total: run.chapter_thumbnails_total,
          missing_files: run.chapter_thumbnails_missing_files,
          failed: run.chapter_thumbnails_failed,
        };
      }
      return undefined;
    case 'trickplay':
      if (singleTaskMatches || (run.trickplay_total ?? 0) > 0 || (run.trickplay_generated ?? 0) > 0) {
        return {
          finished_at: run.finished_at,
          outcome: 'completed',
          generated: run.trickplay_generated,
          existing: run.trickplay_existing,
          total: run.trickplay_total,
          failed: run.trickplay_failed,
          total_bytes: run.trickplay_bytes,
        };
      }
      return undefined;
    case 'ratings':
      if (run.ratings_synced) {
        return {
          finished_at: run.finished_at,
          outcome: 'completed',
          imdb_matched: run.ratings_imdb_matched,
          mdblist_fetched: run.ratings_mdblist_fetched,
        };
      }
      return undefined;
    case 'optimize_db':
      if (run.database_optimized) {
        return { finished_at: run.finished_at, outcome: 'completed' };
      }
      return undefined;
    case 'backup':
      if (run.database_backed_up) {
        return {
          finished_at: run.finished_at,
          outcome: 'completed',
          backup_file: run.backup_file,
          total_bytes: run.backups_bytes,
          backups_pruned: run.backups_pruned,
        };
      }
      return undefined;
  }
}

/**
 * Whether a task needs attention now: its latest try failed, it is still switched on, and for
 * ratings, no later refresh (from Libraries, for example) has worked.
 */
export function isTaskFailing(
  task: MaintenanceTask,
  status: MaintenanceStatus | null,
  enabled: boolean,
  ratingsStatus?: RatingsStatus | null,
): boolean {
  if (!enabled) return false;
  if (task === 'ratings' && ratingsSyncHasError(ratingsStatus?.last_sync)) return true;
  const res = resolveTaskResult(task, status);
  if (!res || (res.outcome !== 'failed' && !res.error)) return false;
  const workedAt = task === 'ratings' ? ratingsLastWorkedAt(ratingsStatus) : undefined;
  return !(workedAt && new Date(workedAt).getTime() > new Date(res.finished_at).getTime());
}

function plainSkipReason(reason?: string): string {
  const raw = (reason ?? '').trim();
  if (!raw) return 'Paused';
  const lower = raw.toLowerCase();
  if (lower.includes('playback')) return 'Paused, someone is watching';
  if (lower.includes('scan')) return 'Paused, library scan running';
  if (lower.includes('ffmpeg')) return 'Needs FFmpeg on this server';
  return `Paused, ${raw.charAt(0).toLowerCase()}${raw.slice(1)}`;
}

/**
 * Formats one maintenance task's status dot and single-line summary strictly from real server state.
 */
const TASK_PROBLEM = 'Something went wrong while this was running.';

export function describeTaskState(
  task: MaintenanceTask,
  status: MaintenanceStatus | null,
  runningTask: MaintenanceTask | 'all' | null,
  enabled: boolean,
  now: Date = new Date(),
  ratingsStatus?: RatingsStatus | null,
): TaskDisplayState {
  const isRunningThis =
    runningTask === task ||
    (Boolean(status?.running) && status?.progress?.stage === task) ||
    (task === 'ratings' && Boolean(ratingsStatus?.running));

  if (isRunningThis) {
    const pct = status?.progress?.stage === task ? status.progress.percent : undefined;
    return {
      tone: 'live',
      pulse: true,
      summary: pct !== undefined && pct > 0 ? `Running… ${pct}%` : 'Running…',
      detailNote: status?.progress?.stage === task ? status.progress.detail : undefined,
    };
  }

  if (task === 'chapter_thumbnails' && status?.chapters_resume_pending) {
    return {
      tone: 'warning',
      summary: 'Paused, will resume when idle',
    };
  }

  const res = resolveTaskResult(task, status);
  const resFailed = Boolean(res && (res.outcome === 'failed' || res.error));
  const failing = isTaskFailing(task, status, enabled, ratingsStatus);
  const workedAt = task === 'ratings' ? ratingsLastWorkedAt(ratingsStatus) : undefined;
  const limitNote = task === 'ratings' && ratingsStatus?.last_sync?.mdblist_rate_limited ? DAILY_LIMIT_NOTE : undefined;

  if (failing && task === 'ratings' && ratingsStatus) {
    const workedWhen = formatPastDay(workedAt, now);
    return {
      tone: 'danger',
      summary: workedWhen
        ? `Latest try failed · last worked ${workedWhen === 'Last night' || workedWhen === 'Today' || workedWhen === 'Yesterday' ? workedWhen.toLowerCase() : workedWhen}`
        : 'Latest try failed',
      detailNote: ratingsProblem(ratingsStatus.last_sync) || TASK_PROBLEM,
      technical: ratingsErrorSummary(ratingsStatus.last_sync) || res?.error,
    };
  }

  if (!enabled && (!res || resFailed)) {
    return { tone: 'idle', summary: 'Off', ...(res?.error ? { detailNote: 'The last try failed.', technical: res.error } : {}) };
  }

  // Ratings are also refreshed outside maintenance, which can be the only or the latest news.
  if (workedAt && (!res || resFailed)) {
    const workedWhen = formatPastDay(workedAt, now);
    const matched = ratingsStatus?.stats?.imdb ?? 0;
    return {
      tone: 'healthy',
      summary: matched > 0 ? `${workedWhen}, ${matched} matched` : workedWhen || 'Up to date',
      detailNote: limitNote,
    };
  }

  if (!res) return { tone: 'idle', summary: 'Not run yet' };

  const when = formatPastDay(res.finished_at, now);

  if (failing) {
    return {
      tone: 'danger',
      summary: when ? `Failed (${when.toLowerCase()})` : 'Failed',
      detailNote: TASK_PROBLEM,
      technical: res.error,
    };
  }
  if (res.outcome === 'skipped') {
    return {
      tone: 'warning',
      summary: plainSkipReason(res.reason),
      detailNote: res.reason,
    };
  }
  if (res.outcome === 'canceled') {
    return {
      tone: 'warning',
      summary: when ? `Cancelled (${when.toLowerCase()})` : 'Cancelled',
    };
  }

  switch (task) {
    case 'artwork': {
      if ((res.bytes_freed ?? 0) > 0) {
        return { tone: 'healthy', summary: `${when}, freed ${formatBytes(res.bytes_freed ?? 0)}` };
      }
      if ((res.items_removed ?? 0) > 0) {
        const n = res.items_removed ?? 0;
        return { tone: 'healthy', summary: `${when}, removed ${n} ${n === 1 ? 'file' : 'files'}` };
      }
      return { tone: 'healthy', summary: when ? `${when}, nothing to remove` : 'Nothing to remove' };
    }
    case 'transcode_cache': {
      if ((res.bytes_freed ?? 0) > 0) {
        return { tone: 'healthy', summary: `${when}, freed ${formatBytes(res.bytes_freed ?? 0)}` };
      }
      if ((res.items_removed ?? 0) > 0) {
        const n = res.items_removed ?? 0;
        return { tone: 'healthy', summary: `${when}, cleared ${n} ${n === 1 ? 'item' : 'items'}` };
      }
      return { tone: 'healthy', summary: when ? `${when}, nothing to clear` : 'Nothing to clear' };
    }
    case 'audit': {
      const pruned = res.events_pruned ?? 0;
      if (pruned > 0) {
        return { tone: 'healthy', summary: `${when}, trimmed ${pruned}` };
      }
      return { tone: 'healthy', summary: when || 'Completed' };
    }
    case 'chapter_thumbnails': {
      const total = res.total ?? 0;
      const existing = res.existing ?? 0;
      if (total > 0) {
        return { tone: 'healthy', summary: `${existing} of ${total} chapters` };
      }
      const gen = res.generated ?? 0;
      if (gen > 0) {
        return { tone: 'healthy', summary: `${when}, ${gen} new` };
      }
      return { tone: 'healthy', summary: when || 'Up to date' };
    }
    case 'trickplay': {
      const total = res.total ?? 0;
      const existing = res.existing ?? 0;
      if (total > 0) {
        return { tone: 'healthy', summary: `${existing} of ${total} titles` };
      }
      const gen = res.generated ?? 0;
      if (gen > 0) {
        return { tone: 'healthy', summary: `${when}, ${gen} new` };
      }
      return { tone: 'healthy', summary: when || 'Up to date' };
    }
    case 'ratings': {
      const matched = res.imdb_matched ?? 0;
      if (matched > 0) {
        return { tone: 'healthy', summary: `${when}, ${matched} matched`, detailNote: limitNote };
      }
      return { tone: 'healthy', summary: when || 'Up to date', detailNote: limitNote };
    }
    case 'optimize_db':
      return { tone: 'healthy', summary: when || 'Completed' };
    case 'backup': {
      const size = (res.backup_bytes ?? 0) > 0 ? res.backup_bytes : res.total_bytes;
      if ((size ?? 0) > 0) {
        return { tone: 'healthy', summary: `${when}, ${formatBytes(size ?? 0)}` };
      }
      return { tone: 'healthy', summary: when || 'Completed' };
    }
  }
}

export interface MaintenanceHeadline {
  tone: TaskDotTone;
  pulse?: boolean;
  title: string;
  subtitle: string;
}

function lowerWhen(when: string): string {
  if (!when) return '';
  return when === 'Last night' || when === 'Today' || when === 'Yesterday' ? when.toLowerCase() : `on ${when}`;
}

export function describeMaintenanceHeadline(
  status: MaintenanceStatus | null,
  cfg: MaintenanceConfig,
  runningNow: boolean,
  now: Date = new Date(),
  ratingsStatus?: RatingsStatus | null,
): MaintenanceHeadline {
  const isRunning = Boolean(status?.running || runningNow);
  if (isRunning) {
    const label = status?.progress?.label ?? 'Running maintenance tasks…';
    const pct = status?.progress?.percent;
    return {
      tone: 'live',
      pulse: true,
      title: 'Running maintenance…',
      subtitle: pct !== undefined ? `${label} · ${pct}%` : label,
    };
  }

  const fullRun: MaintenanceRunReport | undefined =
    status?.last_full_run ?? (status?.last_run && isFullPass(status.last_run) ? status.last_run : undefined);
  const fullWhen = fullRun ? formatPastDay(fullRun.finished_at, now) : '';
  const fullWhenLower = lowerWhen(fullWhen);

  const nextLine = cfg.enabled
    ? status?.next_run_at
      ? `Next run ${formatNextRun(status.next_run_at, now)} · ${formatFrequency(cfg.interval_hours)}`
      : `Runs ${formatFrequency(cfg.interval_hours)}`
    : fullWhenLower
      ? `Last full run ${fullWhenLower} · Automatic schedule is off`
      : 'Automatic schedule is off · run tasks by hand whenever you need';

  const count = MAINTENANCE_TASKS.filter((t) =>
    isTaskFailing(t.id, status, taskEnabledInConfig(t.id, cfg), ratingsStatus),
  ).length;
  if (count > 0) {
    return {
      tone: 'danger',
      title: count === 1 ? '1 task failed' : `${count} tasks failed`,
      subtitle: nextLine,
    };
  }

  if (fullRun?.errors?.some((e) => !isDailyLimitOnly(e))) {
    return {
      // With results for each task, what failed then has worked since or is switched off.
      tone: status?.task_results ? 'warning' : 'danger',
      title: fullWhenLower ? `Last full run had a problem ${fullWhenLower}` : 'Last full run had a problem',
      subtitle: nextLine,
    };
  }

  if (!cfg.enabled) {
    return {
      tone: 'idle',
      title: 'Automatic maintenance is off',
      subtitle: nextLine,
    };
  }

  if (!fullRun) {
    return {
      tone: 'idle',
      title: 'Hasn’t run yet',
      subtitle: nextLine,
    };
  }

  if (fullRun.canceled || fullRun.outcome === 'canceled') {
    return {
      tone: 'warning',
      title: fullWhenLower ? `Last full run was cancelled ${fullWhenLower}` : 'Last full run was cancelled',
      subtitle: nextLine,
    };
  }
  if (fullRun.outcome === 'skipped' || fullRun.outcome === 'partial') {
    return {
      tone: 'warning',
      title: fullWhenLower ? `Some tasks paused ${fullWhenLower}` : 'Some tasks paused',
      subtitle: nextLine,
    };
  }

  return {
    tone: 'healthy',
    title: fullWhenLower ? `Everything ran ${fullWhenLower}` : 'Last full run completed',
    subtitle: nextLine,
  };
}
