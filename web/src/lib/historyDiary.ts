import type { PlaybackHistoryEntry } from './api';

/** One line of the diary: a title on one day, however many times it was played. */
export interface DiaryRow {
  key: string;
  /** The latest play of the day, whose time and position the row shows. */
  entry: PlaybackHistoryEntry;
  plays: number;
  watched_ms: number;
}

export interface DiaryDay {
  /** YYYY-MM-DD on the viewer's calendar. */
  day: string;
  rows: DiaryRow[];
}

/** The calendar day a moment falls on, on this device's clock. */
export function localDay(at: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

/**
 * Groups plays (newest first) by the day each one started, so a film begun before midnight stays on
 * that day. With `merge`, a title played several times in a day is one row.
 */
export function diaryDays(entries: PlaybackHistoryEntry[], merge = true): DiaryDay[] {
  const days: DiaryDay[] = [];
  const byKey = new Map<string, DiaryRow>();
  for (const entry of entries) {
    const day = localDay(new Date(entry.started_at));
    const key = merge ? `${day}:${entry.item_id}` : entry.id;
    const row = byKey.get(key);
    if (row) {
      row.plays += 1;
      row.watched_ms += entry.watched_ms;
      continue;
    }
    const added: DiaryRow = { key, entry, plays: 1, watched_ms: entry.watched_ms };
    byKey.set(key, added);
    if (days[days.length - 1]?.day !== day) days.push({ day, rows: [] });
    days[days.length - 1].rows.push(added);
  }
  return days;
}

/** "Today", "Yesterday", "Saturday 19 December"; the year too when it isn't this one. */
export function dayHeading(day: string, now = new Date(), locale?: string): string {
  if (day === localDay(now)) return 'Today';
  if (day === localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return 'Yesterday';
  const [y, m, d] = day.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const named = date.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' });
  // en-GB writes "Saturday, 19 December" in some browsers and not in others.
  return [named.replace(/^(\p{L}+),/u, '$1'), y === now.getFullYear() ? '' : String(y)].filter(Boolean).join(' ');
}

export type Outcome =
  | { kind: 'gone' }
  | { kind: 'finished' }
  /** `fromMS`: start here, because the server has no resume point of its own. */
  | { kind: 'resume'; pct: number; fromMS?: number };

/**
 * What can be done about a play now. It counts what happened later: a film left on Tuesday and
 * finished on Friday reads as finished on both days. A resume point the viewer has cleared since
 * (Remove from Continue watching) falls back to where this play stopped.
 */
export function outcomeOf(e: PlaybackHistoryEntry): Outcome {
  if (!e.item) return { kind: 'gone' };
  if (e.completed || e.status === 'watched' || e.progress?.completed) return { kind: 'finished' };
  const saved = e.progress && e.progress.position_ms > 0 ? e.progress : undefined;
  const at = saved ?? e;
  const pct = at.duration_ms > 0 ? Math.min(100, Math.round((at.position_ms / at.duration_ms) * 100)) : 0;
  return { kind: 'resume', pct, ...(saved ? {} : { fromMS: e.position_ms }) };
}

/** "23 titles and 31 hours in the last 30 days" */
export function historySummary(
  stats: { unique_items: number; watched_ms: number; plays: number },
  range: '7' | '30' | '365' | 'all' | 'custom',
  /** On a title's own page there is only one title, so its plays are counted instead. */
  onePlayed: boolean,
): string {
  const n = (count: number, one: string) => `${count.toLocaleString()} ${count === 1 ? one : `${one}s`}`;
  const hours = Math.round(stats.watched_ms / 3_600_000);
  const minutes = Math.round(stats.watched_ms / 60_000);
  const time = minutes >= 60 ? n(hours, 'hour') : n(minutes, 'minute');
  const when = {
    '7': 'in the last 7 days',
    '30': 'in the last 30 days',
    '365': 'in the last year',
    all: 'in all',
    custom: 'in this period',
  }[range];
  return `${onePlayed ? n(stats.plays, 'play') : n(stats.unique_items, 'title')} and ${time} ${when}`;
}
