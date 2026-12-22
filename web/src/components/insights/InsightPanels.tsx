import { useMemo, type ReactNode } from 'react';
import type { InsightSubject, PlaybackStats, PlaybackTitleStat } from '../../lib/api';
import { episodeLabel, formatWatched } from '../../lib/playbackFormat';

/*
 * Statistics panels shared by Console › Insights and the personal History page.
 */

export const PANEL_CLASS = 'rounded-[24px] bg-surface border border-tone/[0.08]';

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "4 Dec 2026" from a YYYY-MM-DD day, read as a local calendar date. */
function dayDate(day: string): Date {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1);
}

/** Change against the previous range: "+18%", "−4%", "new", or undefined when there's nothing to compare. */
export function change(cur: number, prev: number | undefined): { text: string; up: boolean | null } | undefined {
  if (prev === undefined) return undefined;
  if (prev === 0) return cur > 0 ? { text: 'new', up: true } : undefined;
  const pct = Math.round(((cur - prev) / prev) * 100);
  if (pct === 0) return { text: 'no change', up: null };
  return { text: `${pct > 0 ? '+' : '−'}${Math.abs(pct)}%`, up: pct > 0 };
}

/** Change in a rate, in percentage points. */
export function changePts(cur: number, prev: number | undefined): { text: string; up: boolean | null } | undefined {
  if (prev === undefined) return undefined;
  const pts = Math.round(cur - prev);
  if (pts === 0) return { text: 'no change', up: null };
  return { text: `${pts > 0 ? '+' : '−'}${Math.abs(pts)} pts`, up: pts > 0 };
}

export const rate = (n: number, d: number) => (d > 0 ? (n / d) * 100 : 0);
export const pctLabel = (n: number, d: number) => (d > 0 ? `${Math.round((n / d) * 100)}%` : '–');

export function Panel({
  title,
  aside,
  children,
  className = '',
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`${PANEL_CLASS} p-5 sm:p-6 space-y-4 min-w-0 ${className}`}>
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-[16px] font-semibold tracking-[-0.02em] text-ink">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

export interface BarRow {
  key: string;
  label: string;
  sub?: string;
  value: number;
  detail: string;
  lead?: ReactNode;
  onSelect?: () => void;
  selectHint?: string;
}

/** Ranked rows with a thin neutral bar; an optional poster or avatar leads each row. */
export function Bars({ rows }: { rows: BarRow[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="space-y-3.5">
      {rows.map((r) => (
        <li key={r.key} className="flex items-center gap-3">
          {r.lead}
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <div className="min-w-0">
                {r.onSelect ? (
                  <button
                    type="button"
                    onClick={r.onSelect}
                    title={r.selectHint}
                    className="block max-w-full font-medium text-ink truncate text-left hover:underline underline-offset-4 cursor-pointer"
                  >
                    {r.label}
                  </button>
                ) : (
                  <span className="block font-medium text-ink truncate">{r.label}</span>
                )}
                {r.sub && <span className="block text-xs text-ink-secondary truncate">{r.sub}</span>}
              </div>
              <span className="text-xs text-ink-secondary tabular-nums shrink-0">{r.detail}</span>
            </div>
            <div className="h-1 rounded-full bg-tone/[0.08] mt-2 overflow-hidden">
              <div className="h-full rounded-full bg-ink/55" style={{ width: `${Math.max(2, (r.value / max) * 100)}%` }} />
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

type Bucket = { key: string; label: string; plays: number; watched_ms: number };
type BucketUnit = 'day' | 'week' | 'month';

/** Long ranges read better as weeks or months than as hundreds of one-pixel days. */
function bucketDaily(daily: PlaybackStats['daily']): { unit: BucketUnit; buckets: Bucket[] } {
  const unit: BucketUnit = daily.length <= 92 ? 'day' : daily.length <= 730 ? 'week' : 'month';
  const fmtDay = (d: Date) => d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  const out: Bucket[] = [];
  for (const d of daily) {
    const date = dayDate(d.day);
    let key = d.day;
    let label = date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    if (unit === 'week') {
      // Weeks start on Monday.
      const start = new Date(date);
      start.setDate(date.getDate() - ((date.getDay() + 6) % 7));
      key = `${start.getFullYear()}-${start.getMonth()}-${start.getDate()}`;
      label = `Week of ${fmtDay(start)} ${start.getFullYear()}`;
    } else if (unit === 'month') {
      key = `${date.getFullYear()}-${date.getMonth()}`;
      label = date.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    }
    const last = out[out.length - 1];
    if (last && last.key === key) {
      last.plays += d.plays;
      last.watched_ms += d.watched_ms;
    } else {
      out.push({ key, label, plays: d.plays, watched_ms: d.watched_ms });
    }
  }
  return { unit, buckets: out };
}

export function WatchTimeChart({ daily, footer }: { daily: PlaybackStats['daily']; footer?: ReactNode }) {
  const { unit, buckets } = useMemo(() => bucketDaily(daily), [daily]);
  const max = Math.max(1, ...buckets.map((b) => b.watched_ms));
  const peak = buckets.reduce((best, b) => (b.watched_ms > best.watched_ms ? b : best), buckets[0]);
  const edge = (day: string) =>
    dayDate(day).toLocaleDateString(undefined, unit === 'month' ? { month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' });
  return (
    <Panel
      title={`Watch time per ${unit}`}
      aside={<span className="text-xs text-ink-secondary tabular-nums">Peak {formatWatched(peak?.watched_ms ?? 0)}</span>}
    >
      <div
        className="flex items-end gap-[3px] h-32 border-b border-tone/[0.08]"
        role="img"
        aria-label={`Watch time per ${unit}, peaking at ${formatWatched(peak?.watched_ms ?? 0)} (${peak?.label ?? ''})`}
      >
        {buckets.map((b) => (
          <div
            key={b.key}
            title={`${b.label}: ${formatWatched(b.watched_ms)} · ${plural(b.plays, 'play')}`}
            className={`flex-1 min-w-[2px] rounded-t-sm transition-colors ${
              b.watched_ms > 0 ? 'bg-ink/35 hover:bg-ink/85' : 'bg-transparent'
            }`}
            style={{ height: b.watched_ms > 0 ? `${Math.max(4, (b.watched_ms / max) * 100)}%` : 0 }}
          />
        ))}
      </div>
      <div className="flex justify-between text-xs text-ink-secondary tabular-nums">
        <span>{daily[0] && edge(daily[0].day)}</span>
        <span>{daily.length > 0 && edge(daily[daily.length - 1].day)}</span>
      </div>
      {footer}
    </Panel>
  );
}

export function sameSubject(a?: InsightSubject, b?: InsightSubject): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === 'user' && b.kind === 'user') return a.userId === b.userId;
  if (a.kind === 'item' && b.kind === 'item') return a.itemId === b.itemId;
  if (a.kind === 'series' && b.kind === 'series') return a.libraryId === b.libraryId && a.title === b.title;
  return false;
}

/** The drill-down a "most watched" row leads to. */
export function titleStatSubject(t: PlaybackTitleStat): InsightSubject {
  return t.kind === 'series'
    ? { kind: 'series', libraryId: t.library_id, title: t.title }
    : { kind: 'item', itemId: t.item_id };
}

export function titleRow(t: PlaybackTitleStat, inSeries: boolean): { label: string; sub: string } {
  if (t.kind === 'series') return { label: t.title, sub: 'Series' };
  if (t.kind === 'episode') {
    const ep = episodeLabel(t.season_number, t.episode_number);
    return inSeries ? { label: t.title, sub: ep } : { label: t.series_title || t.title, sub: [ep, t.title].filter(Boolean).join(' · ') };
  }
  return { label: t.title, sub: t.year ? String(t.year) : '' };
}
