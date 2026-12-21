import type {
  MaintenanceConfig,
  MaintenanceRunReport,
  MaintenanceStatus,
  MaintenanceTask,
  MaintenanceTaskResult,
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

export type TaskDotTone = 'healthy' | 'warning' | 'danger' | 'live' | 'idle';

export interface TaskDisplayState {
  tone: TaskDotTone;
  pulse?: boolean;
  summary: string;
  detailNote?: string;
}

/** Derive a per-task result from `status.task_results`, falling back to `status.last_run` for older servers. */
export function resolveTaskResult(
  task: MaintenanceTask,
  status: MaintenanceStatus | null,
): MaintenanceTaskResult | undefined {
  if (!status) return undefined;
  const direct = status.task_results?.[task];
  if (direct) return direct;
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
  const fullPass = !run.task;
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
export function describeTaskState(
  task: MaintenanceTask,
  status: MaintenanceStatus | null,
  runningTask: MaintenanceTask | 'all' | null,
  enabled: boolean,
  now: Date = new Date(),
): TaskDisplayState {
  const isRunningThis =
    runningTask === task ||
    (Boolean(status?.running) && status?.progress?.stage === task);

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
  if (!res) {
    if (!enabled) {
      return { tone: 'idle', summary: 'Off' };
    }
    return { tone: 'idle', summary: 'Not run yet' };
  }

  const when = formatPastDay(res.finished_at, now);

  if (res.outcome === 'failed' || res.error) {
    return {
      tone: 'danger',
      summary: when ? `Failed (${when.toLowerCase()})` : 'Failed',
      detailNote: res.error,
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
        return { tone: 'healthy', summary: `${when}, ${matched} matched` };
      }
      return { tone: 'healthy', summary: when || 'Up to date' };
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

export function describeMaintenanceHeadline(
  status: MaintenanceStatus | null,
  cfg: MaintenanceConfig,
  runningNow: boolean,
  now: Date = new Date(),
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

  const nextLine = cfg.enabled
    ? status?.next_run_at
      ? `Next run ${formatNextRun(status.next_run_at, now)} · ${formatFrequency(cfg.interval_hours)}`
      : `Runs ${formatFrequency(cfg.interval_hours)}`
    : 'Automatic schedule is off · run tasks manually whenever you need';

  const lastRun: MaintenanceRunReport | undefined = status?.last_run;
  if (!lastRun) {
    return {
      tone: cfg.enabled ? 'idle' : 'idle',
      title: cfg.enabled ? 'Hasn’t run yet' : 'Automatic maintenance is off',
      subtitle: nextLine,
    };
  }

  const when = formatPastDay(lastRun.finished_at, now);
  const whenLower = when === 'Last night' || when === 'Today' || when === 'Yesterday' ? when.toLowerCase() : `on ${when}`;

  if (lastRun.canceled || lastRun.outcome === 'canceled') {
    return {
      tone: 'warning',
      title: `Last run was cancelled ${whenLower}`,
      subtitle: nextLine,
    };
  }
  if (lastRun.errors && lastRun.errors.length > 0) {
    return {
      tone: 'danger',
      title: `Last run had errors ${whenLower}`,
      subtitle: nextLine,
    };
  }
  if (lastRun.outcome === 'skipped' || lastRun.outcome === 'partial') {
    return {
      tone: 'warning',
      title: `Some tasks paused ${whenLower}`,
      subtitle: nextLine,
    };
  }
  const singleTaskName =
    lastRun.task && lastRun.task in TASK_NAMES ? TASK_NAMES[lastRun.task as MaintenanceTask] : undefined;
  if (singleTaskName) {
    return {
      tone: cfg.enabled ? 'healthy' : 'idle',
      title: when ? `${singleTaskName} ran ${whenLower}` : `${singleTaskName} finished`,
      subtitle: nextLine,
    };
  }
  return {
    tone: cfg.enabled ? 'healthy' : 'idle',
    title: when ? `Everything ran ${whenLower}` : 'Last run completed',
    subtitle: nextLine,
  };
}
