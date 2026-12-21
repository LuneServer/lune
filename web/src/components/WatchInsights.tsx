import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowDown,
  ArrowDownRight,
  ArrowUp,
  ArrowUpDown,
  ArrowUpRight,
  CalendarDays,
  Clock,
  Globe,
  Home,
  Loader2,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  api,
  ApiError,
  subjectFilters,
  type HistoryFilters,
  type HistoryOptions,
  type HistorySortField,
  type HistoryStatus,
  type InsightSubject,
  type PlaybackHistoryEntry,
  type PlaybackStats,
  type PlaybackTitleStat,
} from '../lib/api';
import {
  MODE_LABEL,
  clock,
  episodeLabel,
  formatSession,
  formatWatched,
  mbps,
  modeBadgeClass,
  noVideoTranscodePct,
  playbackMix,
  videoSummary,
} from '../lib/playbackFormat';
import { Ambient } from './detail/Ambient';
import { DetailMenu } from './detail/DetailMenu';
import { BAR_PILL } from './detail/DetailTabs';
import { MetaLine } from './MetaLine';
import { Poster } from './Poster';
import { ProfileAvatar } from './ProfileAvatar';

const PAGE = 25;

const RANGES = [
  { id: '7', label: '7d', days: 7, prior: 'prior 7 days' },
  { id: '30', label: '30d', days: 30, prior: 'prior 30 days' },
  { id: '365', label: '1y', days: 365, prior: 'prior year' },
  { id: 'all', label: 'All', days: 0, prior: '' },
  { id: 'custom', label: 'Custom', days: 0, prior: 'prior period' },
] as const;
type RangeId = (typeof RANGES)[number]['id'];

/** Outcome labels: the API's status values, worded for people rather than analytics. */
const STATUS_LABEL: Record<HistoryStatus, string> = {
  watched: 'Finished',
  engaged: 'In progress',
  abandoned: 'Stopped early',
};
const STATUS_DOT: Record<HistoryStatus, string> = {
  watched: 'bg-healthy',
  engaged: 'bg-ink-secondary',
  abandoned: 'bg-ink-muted',
};

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const SEGMENT_COLORS = ['bg-ink/75', 'bg-ink/45', 'bg-ink/25', 'bg-healthy', 'bg-warning'];

const PANEL_CLASS = 'rounded-[24px] bg-surface border border-tone/[0.08]';
/** Non-glass pill for controls on opaque panels or flat canvas (Console, empty state, inside Sessions). */
const CANVAS_PILL =
  'relative inline-flex items-center gap-2 h-10 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] border border-tone/[0.1] text-sm font-semibold text-ink disabled:opacity-50 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50';
const FILTER_CHIP =
  'lune-hit inline-flex items-center gap-1.5 h-8 px-3.5 shrink-0 rounded-full border text-sm whitespace-nowrap transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50';
const FILTER_CHIP_OFF = 'bg-tone/[0.07] border-tone/[0.08] text-ink/80 font-medium hover:bg-tone/[0.13] hover:text-ink';
const FILTER_CHIP_ON = 'bg-ink border-transparent text-canvas font-semibold';

function filterChip(on: boolean) {
  return `${FILTER_CHIP} ${on ? FILTER_CHIP_ON : FILTER_CHIP_OFF}`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "4 Dec 2026" from a YYYY-MM-DD day, read as a local calendar date. */
function dayDate(day: string): Date {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1);
}

/** Change against the previous range: "+18%", "−4%", "new", or undefined when there's nothing to compare. */
function change(cur: number, prev: number | undefined): { text: string; up: boolean | null } | undefined {
  if (prev === undefined) return undefined;
  if (prev === 0) return cur > 0 ? { text: 'new', up: true } : undefined;
  const pct = Math.round(((cur - prev) / prev) * 100);
  if (pct === 0) return { text: 'no change', up: null };
  return { text: `${pct > 0 ? '+' : '−'}${Math.abs(pct)}%`, up: pct > 0 };
}

/** Change in a rate, in percentage points. */
function changePts(cur: number, prev: number | undefined): { text: string; up: boolean | null } | undefined {
  if (prev === undefined) return undefined;
  const pts = Math.round(cur - prev);
  if (pts === 0) return { text: 'no change', up: null };
  return { text: `${pts > 0 ? '+' : '−'}${Math.abs(pts)} pts`, up: pts > 0 };
}

const rate = (n: number, d: number) => (d > 0 ? (n / d) * 100 : 0);
const pctLabel = (n: number, d: number) => (d > 0 ? `${Math.round((n / d) * 100)}%` : '–');

interface MetricSpec {
  label: string;
  value: string;
  delta?: { text: string; up: boolean | null };
}

function Metric({ label, value, delta, prior }: MetricSpec & { prior: string }) {
  const Arrow = delta?.up === true ? ArrowUpRight : delta?.up === false ? ArrowDownRight : null;
  return (
    <div className="min-w-0">
      <div className="text-[30px] sm:text-[36px] font-bold tracking-[-0.035em] text-ink tabular-nums leading-none">
        {value}
      </div>
      <div className="mt-2 text-sm font-medium text-ink-secondary">{label}</div>
      {delta && prior && (
        <div className="mt-0.5 text-xs text-ink-secondary tabular-nums inline-flex items-center gap-0.5">
          {Arrow && <Arrow className="w-3 h-3" aria-hidden="true" />}
          {delta.text} vs {prior}
        </div>
      )}
    </div>
  );
}

function Panel({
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

interface BarRow {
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
function Bars({ rows, columns = 1 }: { rows: BarRow[]; columns?: 1 | 2 }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className={columns === 2 ? 'grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-4' : 'space-y-3.5'}>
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

/**
 * One stacked horizontal bar with a legend; segments follow the order given. A part's pct, when
 * given (e.g. from playbackMix), is what the legend shows and what the segment is sized by.
 */
function Stacked({
  title,
  parts,
}: {
  title: string;
  parts: { label: string; value: number; color?: string; pct?: number }[];
}) {
  const total = parts.reduce((n, p) => n + p.value, 0);
  if (total === 0) return null;
  const shown = parts.filter((p) => p.value > 0);
  return (
    <div>
      <div className="text-xs font-medium text-ink-secondary mb-2">{title}</div>
      <div className="flex h-2 rounded-full overflow-hidden bg-tone/[0.08] gap-px" role="img" aria-label={title}>
        {shown.map((p, i) => (
          <div
            key={p.label}
            className={`min-w-[3px] ${p.color ?? SEGMENT_COLORS[i % SEGMENT_COLORS.length]}`}
            style={{ flexGrow: p.pct ?? p.value, flexBasis: 0 }}
            title={`${p.label}: ${p.value}`}
          />
        ))}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-xs text-ink-secondary">
        {shown.map((p, i) => (
          <span key={p.label} className="inline-flex items-center gap-1.5 tabular-nums">
            <span className={`w-2 h-2 rounded-full ${p.color ?? SEGMENT_COLORS[i % SEGMENT_COLORS.length]}`} />
            {p.label} {p.pct ?? Math.round((p.value / total) * 100)}%
          </span>
        ))}
      </div>
    </div>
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

function WatchTimeChart({ daily }: { daily: PlaybackStats['daily'] }) {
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
    </Panel>
  );
}

function Heatmap({ grid }: { grid: number[][] }) {
  const max = Math.max(1, ...grid.flat());
  return (
    <div className="overflow-x-auto">
      <div className="min-w-[300px]">
        <div className="grid gap-[3px]" style={{ gridTemplateColumns: '2.25rem repeat(24, minmax(0, 1fr))' }}>
          {grid.map((row, d) => (
            <div key={DAYS[d]} className="contents">
              <span className="text-xs text-ink-secondary self-center">{DAYS[d]}</span>
              {row.map((n, h) => (
                <div
                  key={h}
                  title={`${DAYS[d]} ${String(h).padStart(2, '0')}:00 — ${plural(n, 'play')}`}
                  className={`aspect-square rounded-[4px] ${n > 0 ? 'bg-ink' : 'bg-tone/[0.06]'}`}
                  style={n > 0 ? { opacity: 0.16 + 0.76 * (n / max) } : undefined}
                />
              ))}
            </div>
          ))}
          <span />
          {Array.from({ length: 24 }, (_, h) => (
            <span key={h} className="text-[11px] text-ink-secondary text-center tabular-nums pt-0.5">
              {h % 6 === 0 ? h : ''}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

interface FilterState {
  user_id: string;
  mode: string;
  kind: string;
  status: string;
  client: string;
}
const NO_FILTERS: FilterState = { user_id: '', mode: '', kind: '', status: '', client: '' };

function FilterGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label}>
      <div className="px-1 pb-2 text-[13px] font-medium text-ink-secondary">{label}</div>
      <div className="flex flex-wrap gap-1.5">{children}</div>
    </div>
  );
}

function FiltersMenu({
  value,
  onChange,
  options,
  showUser,
  showKind,
  overWash,
}: {
  value: FilterState;
  onChange: (v: FilterState) => void;
  options: HistoryOptions | null;
  showUser: boolean;
  showKind: boolean;
  overWash: boolean;
}) {
  const [open, setOpen] = useState(false);
  const active = Object.values(value).filter(Boolean).length;
  const set = (patch: Partial<FilterState>) => onChange({ ...value, ...patch });

  return (
    <DetailMenu
      open={open}
      onOpenChange={setOpen}
      popup="dialog"
      label="History filters"
      align="end"
      panelClassName="sm:w-[340px]"
      trigger={
        <>
          <SlidersHorizontal className="w-4 h-4" aria-hidden="true" />
          Filters
          {active > 0 && (
            <span className="min-w-5 h-5 px-1.5 -mr-1 rounded-full bg-ink text-canvas text-[11px] font-bold tabular-nums grid place-items-center">
              {active}
            </span>
          )}
        </>
      }
      triggerClassName={`${overWash ? BAR_PILL : CANVAS_PILL} ${open ? 'bg-tone/12' : ''}`}
    >
      <div className="p-2.5 flex flex-col gap-4">
        {showUser && options?.users && options.users.length > 0 && (
          <FilterGroup label="User">
            <button
              type="button"
              aria-pressed={!value.user_id}
              onClick={() => set({ user_id: '' })}
              className={filterChip(!value.user_id)}
            >
              All
            </button>
            {options.users.map((u) => {
              const name = u.display_name || u.username || 'Deleted user';
              return (
                <button
                  key={u.user_id}
                  type="button"
                  aria-pressed={value.user_id === u.user_id}
                  onClick={() => set({ user_id: value.user_id === u.user_id ? '' : u.user_id })}
                  className={filterChip(value.user_id === u.user_id)}
                >
                  {name}
                </button>
              );
            })}
          </FilterGroup>
        )}

        {showKind && (
          <FilterGroup label="Content">
            {([
              ['', 'Anything'],
              ['movie', 'Movies'],
              ['episode', 'Episodes'],
            ] as const).map(([v, label]) => (
              <button
                key={label}
                type="button"
                aria-pressed={value.kind === v}
                onClick={() => set({ kind: v })}
                className={filterChip(value.kind === v)}
              >
                {label}
              </button>
            ))}
          </FilterGroup>
        )}

        <FilterGroup label="Outcome">
          {([
            ['', 'Any'],
            ['watched', STATUS_LABEL.watched],
            ['engaged', STATUS_LABEL.engaged],
            ['abandoned', STATUS_LABEL.abandoned],
          ] as const).map(([v, label]) => (
            <button
              key={label}
              type="button"
              aria-pressed={value.status === v}
              onClick={() => set({ status: v })}
              className={filterChip(value.status === v)}
            >
              {label}
            </button>
          ))}
        </FilterGroup>

        <FilterGroup label="Playback">
          {([
            ['', 'Any'],
            ['direct', 'Direct Play'],
            ['remux', 'Direct Stream'],
            ['transcode', 'Transcode'],
          ] as const).map(([v, label]) => (
            <button
              key={label}
              type="button"
              aria-pressed={value.mode === v}
              onClick={() => set({ mode: v })}
              className={filterChip(value.mode === v)}
            >
              {label}
            </button>
          ))}
        </FilterGroup>

        {options && options.clients.length > 0 && (
          <FilterGroup label="Device">
            <button
              type="button"
              aria-pressed={!value.client}
              onClick={() => set({ client: '' })}
              className={filterChip(!value.client)}
            >
              Any
            </button>
            {options.clients.map((c) => (
              <button
                key={c}
                type="button"
                aria-pressed={value.client === c}
                onClick={() => set({ client: value.client === c ? '' : c })}
                className={filterChip(value.client === c)}
              >
                {c}
              </button>
            ))}
          </FilterGroup>
        )}

        {active > 0 && (
          <button
            type="button"
            onClick={() => onChange(NO_FILTERS)}
            className="lune-hit self-start inline-flex items-center gap-1.5 h-8 px-3 -ml-1 rounded-full text-sm font-medium text-ink-secondary hover:text-ink hover:bg-tone/10 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
            Clear all filters
          </button>
        )}
      </div>
    </DetailMenu>
  );
}

function SortHeader({
  label,
  field,
  sort,
  onSort,
}: {
  label: string;
  field?: HistorySortField;
  sort: { field: HistorySortField; order: 'asc' | 'desc' };
  onSort: (f: HistorySortField) => void;
}) {
  const base = 'py-3 px-4 font-medium text-xs text-ink-secondary';
  if (!field) return <th className={base}>{label}</th>;
  const on = sort.field === field;
  const Icon = !on ? ArrowUpDown : sort.order === 'asc' ? ArrowUp : ArrowDown;
  return (
    <th className={base} aria-sort={on ? (sort.order === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button
        type="button"
        onClick={() => onSort(field)}
        className={`inline-flex items-center gap-1.5 cursor-pointer hover:text-ink transition-colors ${on ? 'text-ink font-semibold' : ''}`}
      >
        {label}
        <Icon className={`w-3 h-3 ${on ? '' : 'opacity-45'}`} aria-hidden="true" />
      </button>
    </th>
  );
}

function formatDate(iso: string): { day: string; time: string } {
  const d = new Date(iso);
  return {
    day: d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }),
    time: d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }),
  };
}

function sameSubject(a?: InsightSubject, b?: InsightSubject): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === 'user' && b.kind === 'user') return a.userId === b.userId;
  if (a.kind === 'item' && b.kind === 'item') return a.itemId === b.itemId;
  if (a.kind === 'series' && b.kind === 'series') return a.libraryId === b.libraryId && a.title === b.title;
  return false;
}

/** The drill-down a "most watched" row leads to. */
function titleStatSubject(t: PlaybackTitleStat): InsightSubject {
  return t.kind === 'series'
    ? { kind: 'series', libraryId: t.library_id, title: t.title }
    : { kind: 'item', itemId: t.item_id };
}

/** The drill-down a history row's title leads to: its series, or within a series page the episode. */
function entrySubject(e: PlaybackHistoryEntry, current?: InsightSubject): InsightSubject {
  if (e.kind === 'episode' && e.series_title && current?.kind !== 'series') {
    return { kind: 'series', libraryId: e.library_id ?? '', title: e.series_title };
  }
  return { kind: 'item', itemId: e.item_id };
}

function HistoryRow({
  e,
  admin,
  showUser,
  subject,
  onOpenTitle,
  onOpenUser,
}: {
  e: PlaybackHistoryEntry;
  admin: boolean;
  showUser: boolean;
  subject?: InsightSubject;
  onOpenTitle?: (s: InsightSubject) => void;
  onOpenUser?: (userId: string) => void;
}) {
  const when = formatDate(e.started_at);
  const isEpisode = e.kind === 'episode' && e.series_title;
  const name = isEpisode && subject?.kind !== 'series' ? e.series_title! : e.title;
  const sub = isEpisode
    ? [episodeLabel(e.season_number, e.episode_number), subject?.kind !== 'series' ? e.title : ''].filter(Boolean).join(' · ')
    : e.year
      ? String(e.year)
      : '';
  const pct = e.duration_ms > 0 ? Math.min(100, Math.round((e.position_ms / e.duration_ms) * 100)) : 0;
  const video = videoSummary({ ...e, mode: undefined });
  const target = entrySubject(e, subject);
  const open = onOpenTitle && !sameSubject(target, subject) ? () => onOpenTitle(target) : undefined;
  const userName = e.display_name || e.username || 'Deleted user';

  return (
    <tr className="border-t border-tone/[0.06] hover:bg-tone/[0.03] transition-colors">
      <td className="py-3.5 px-4 whitespace-nowrap align-middle">
        <div className="text-sm text-ink">{when.day}</div>
        <div className="text-xs text-ink-secondary tabular-nums">{when.time}</div>
      </td>
      {showUser && (
        <td className="py-3.5 px-4 align-middle">
          {onOpenUser && e.user_id ? (
            <button
              type="button"
              onClick={() => onOpenUser(e.user_id)}
              title={`View ${userName}'s insights`}
              className="flex items-center gap-2 text-left rounded-full hover:bg-tone/[0.06] -mx-1.5 px-1.5 py-0.5 cursor-pointer transition-colors"
            >
              <ProfileAvatar displayName={e.display_name} username={e.username} avatarUrl={e.avatar_url} avatarIcon={e.avatar_icon} size="sm" />
              <span className="text-sm text-ink truncate max-w-[8rem]">{userName}</span>
            </button>
          ) : (
            <div className="flex items-center gap-2">
              <ProfileAvatar displayName={e.display_name} username={e.username} avatarUrl={e.avatar_url} avatarIcon={e.avatar_icon} size="sm" />
              <span className="text-sm text-ink truncate max-w-[8rem]">{userName}</span>
            </div>
          )}
        </td>
      )}
      <td className="py-3.5 px-4 align-middle min-w-[16rem]">
        <div className="flex items-center gap-3">
          <Poster itemId={e.item_id} className="w-9 aspect-[2/3] !rounded-lg" />
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              {open ? (
                <button type="button" onClick={open} className="text-sm font-semibold text-ink hover:underline underline-offset-4 text-left cursor-pointer">
                  {name}
                </button>
              ) : (
                <span className="text-sm font-semibold text-ink">{name}</span>
              )}
              <span className="inline-flex items-center gap-1.5 rounded-full bg-tone/[0.06] px-2 py-0.5 text-[11px] font-medium text-ink-secondary">
                <span className={`w-1.5 h-1.5 rounded-full ${STATUS_DOT[e.status]}`} />
                {STATUS_LABEL[e.status]}
              </span>
            </div>
            {sub && <div className="text-xs text-ink-secondary truncate max-w-[22rem] mt-0.5">{sub}</div>}
          </div>
        </div>
      </td>
      <td className="py-3.5 px-4 align-middle whitespace-nowrap">
        <div className="text-sm text-ink">{e.client_name || 'Unknown'}</div>
        {e.network && (
          <div className="flex items-center gap-1 text-xs text-ink-secondary tabular-nums" title={e.network === 'local' ? 'Local network' : 'Remote'}>
            {e.network === 'local' ? <Home className="w-3 h-3" aria-hidden="true" /> : <Globe className="w-3 h-3" aria-hidden="true" />}
            {e.client_ip || (e.network === 'local' ? 'Local' : 'Remote')}
          </div>
        )}
      </td>
      <td className="py-3.5 px-4 align-middle whitespace-nowrap">
        {e.mode ? (
          <span
            className={`px-2.5 py-0.5 rounded-full text-xs font-medium ${
              !admin && e.mode === 'remux' ? 'bg-tone/[0.08] text-ink-secondary' : modeBadgeClass(e.mode)
            }`}
          >
            {MODE_LABEL[e.mode] ?? e.mode}
          </span>
        ) : (
          <span className="text-sm text-ink-secondary">–</span>
        )}
        {(video || e.bitrate) && (
          <div className="text-xs text-ink-secondary mt-1 tabular-nums">{[video, mbps(e.bitrate)].filter(Boolean).join(' · ')}</div>
        )}
      </td>
      <td className="py-3.5 px-4 align-middle whitespace-nowrap text-sm text-ink tabular-nums">{formatSession(e.watched_ms)}</td>
      <td className="py-3.5 px-4 align-middle whitespace-nowrap">
        <div className="flex items-center gap-2.5" title={e.duration_ms > 0 ? `${clock(e.position_ms)} / ${clock(e.duration_ms)}` : undefined}>
          <div className="h-1.5 w-20 rounded-full bg-tone/[0.1] overflow-hidden">
            <div className="h-full rounded-full bg-ink/70" style={{ width: `${pct}%` }} />
          </div>
          <span className="text-xs text-ink-secondary tabular-nums w-8 text-right">{pct}%</span>
        </div>
      </td>
    </tr>
  );
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

function titleRow(t: PlaybackTitleStat, inSeries: boolean): { label: string; sub: string } {
  if (t.kind === 'series') return { label: t.title, sub: 'Series' };
  if (t.kind === 'episode') {
    const ep = episodeLabel(t.season_number, t.episode_number);
    return inSeries ? { label: t.title, sub: ep } : { label: t.series_title || t.title, sub: [ep, t.title].filter(Boolean).join(' · ') };
  }
  return { label: t.title, sub: t.year ? String(t.year) : '' };
}

interface Props {
  /** `admin` reads server-wide data; `me` reads the signed-in profile only. */
  scope: 'admin' | 'me';
  /** Optional page heading rendered inline beside the time-range switch on desktop. */
  header?: ReactNode;
  /** Pins the view to one user or title (the drill-down pages). */
  subject?: InsightSubject;
  /** Opens a user's insights page (admin). */
  onOpenUser?: (userId: string) => void;
  /** Opens a title's insights page. */
  onOpenTitle?: (subject: InsightSubject) => void;
}

/**
 * Playback history and statistics, filterable and searchable. Shared by Console › Insights, the
 * personal History page and their per-user and per-title drill-downs.
 */
export function WatchInsights({ scope, header, subject, onOpenUser, onOpenTitle }: Props) {
  const admin = scope === 'admin';
  const userPage = subject?.kind === 'user';
  const titlePage = subject?.kind === 'item' || subject?.kind === 'series';
  const serverWide = admin && !subject;
  const showUsers = admin && !userPage;

  const [range, setRange] = useState<RangeId>('30');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const q = useDebounced(searchInput, 300);
  const [filter, setFilter] = useState<FilterState>(NO_FILTERS);
  const [sort, setSort] = useState<{ field: HistorySortField; order: 'asc' | 'desc' }>({ field: 'date', order: 'desc' });
  const [showShort, setShowShort] = useState(false);
  const [options, setOptions] = useState<HistoryOptions | null>(null);

  const [stats, setStats] = useState<PlaybackStats | null>(null);
  const [entries, setEntries] = useState<PlaybackHistoryEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [asOf, setAsOf] = useState<string | undefined>();
  const [statsLoading, setStatsLoading] = useState(true);
  const [listLoading, setListLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [statsErr, setStatsErr] = useState('');
  const [listErr, setListErr] = useState('');
  // Bumped whenever the list restarts, so a "Show more" still in flight can't append a stale page.
  const listGen = useRef(0);

  const rangeInfo = RANGES.find((r) => r.id === range) ?? RANGES[1];
  const filters: HistoryFilters = useMemo(
    () => ({
      days: rangeInfo.days,
      ...(range === 'custom' ? { from, to } : {}),
      q,
      mode: filter.mode,
      kind: titlePage ? '' : filter.kind,
      status: filter.status,
      client: filter.client,
      ...(showUsers ? { user_id: filter.user_id } : {}),
      ...subjectFilters(subject),
    }),
    [rangeInfo.days, range, from, to, q, filter, titlePage, showUsers, subject],
  );

  useEffect(() => {
    const load = admin ? api.adminGetPlaybackHistoryOptions : api.getPlaybackHistoryOptions;
    load()
      .then(setOptions)
      .catch(() => {});
  }, [admin]);

  // Statistics follow the filters (never the sort or the short-session toggle).
  useEffect(() => {
    let cancelled = false;
    setStatsLoading(true);
    setStatsErr('');
    (admin ? api.adminGetPlaybackStats : api.getPlaybackStats)(filters)
      .then((s) => !cancelled && setStats(s))
      .catch((e) => !cancelled && setStatsErr(e instanceof ApiError ? e.message : 'Failed to load statistics'))
      .finally(() => !cancelled && setStatsLoading(false));
    return () => {
      cancelled = true;
    };
  }, [filters, admin]);

  useEffect(() => {
    const gen = ++listGen.current;
    setListLoading(true);
    setListErr('');
    (admin ? api.adminListPlaybackHistory : api.listPlaybackHistory)(filters, {
      limit: PAGE,
      sort: sort.field,
      order: sort.order,
      plays_only: !showShort,
    })
      .then((h) => {
        if (gen !== listGen.current) return;
        setEntries(h.entries);
        setTotal(h.total);
        setAsOf(h.as_of);
      })
      .catch((e) => gen === listGen.current && setListErr(e instanceof ApiError ? e.message : 'Failed to load watch history'))
      .finally(() => gen === listGen.current && setListLoading(false));
  }, [filters, sort, showShort, admin]);

  const loadMore = useCallback(async () => {
    const gen = listGen.current;
    setLoadingMore(true);
    try {
      const h = await (admin ? api.adminListPlaybackHistory : api.listPlaybackHistory)(filters, {
        limit: PAGE,
        offset: entries.length,
        sort: sort.field,
        order: sort.order,
        plays_only: !showShort,
        as_of: asOf,
      });
      if (gen !== listGen.current) return;
      setEntries((prev) => {
        // Rows can still move between pages when a live session's progress changes its sort key.
        const seen = new Set(prev.map((e) => e.id));
        return [...prev, ...h.entries.filter((e) => !seen.has(e.id))];
      });
      setTotal(h.total);
    } catch (e) {
      if (gen === listGen.current) setListErr(e instanceof ApiError ? e.message : 'Failed to load more history');
    } finally {
      setLoadingMore(false);
    }
  }, [admin, filters, entries.length, sort, showShort, asOf]);

  function toggleSort(field: HistorySortField) {
    setSort((s) =>
      s.field === field ? { field, order: s.order === 'asc' ? 'desc' : 'asc' } : { field, order: field === 'content' || field === 'user' ? 'asc' : 'desc' },
    );
  }

  const prev = stats?.previous;
  const prior = range === 'custom' && !(from && to) ? '' : rangeInfo.prior;
  const finishedRate = stats ? rate(stats.completed_plays, stats.plays) : 0;
  const prevFinishedRate = prev ? rate(prev.completed_plays, prev.plays) : undefined;

  const metrics: MetricSpec[] = useMemo(() => {
    if (!stats) return [];
    const plays: MetricSpec = {
      label: 'Plays',
      value: String(stats.plays),
      delta: change(stats.plays, prev?.plays),
    };
    const watched: MetricSpec = {
      label: 'Watch time',
      value: formatWatched(stats.watched_ms),
      delta: change(stats.watched_ms, prev?.watched_ms),
    };
    const titles: MetricSpec = {
      label: subject?.kind === 'series' ? 'Episodes' : 'Titles',
      value: String(stats.unique_items),
      delta: change(stats.unique_items, prev?.unique_items),
    };
    const people: MetricSpec = {
      label: titlePage ? 'Viewers' : 'Active users',
      value: String(stats.unique_users),
      delta: change(stats.unique_users, prev?.unique_users),
    };
    const finished: MetricSpec = {
      label: 'Finished',
      value: pctLabel(stats.completed_plays, stats.plays),
      delta: stats.plays > 0 && prev && prev.plays > 0 ? changePts(finishedRate, prevFinishedRate) : undefined,
    };
    const avg: MetricSpec = {
      label: 'Avg. play',
      value: formatWatched(stats.avg_session_ms),
      delta: change(stats.avg_session_ms, prev?.avg_session_ms),
    };
    if (serverWide) return [plays, watched, people, titles];
    if (subject?.kind === 'item') return [plays, watched, admin ? people : avg, finished];
    if (subject?.kind === 'series') return [plays, watched, admin ? people : titles, finished];
    return [plays, watched, titles, finished];
  }, [stats, prev, subject, titlePage, serverWide, admin, finishedRate, prevFinishedRate]);

  // Plays with no recorded playback type are left out of the mix percentages and counted separately.
  const mix = playbackMix(stats?.by_mode ?? []);
  const untypedPlays =
    (stats?.by_mode.reduce((n, m) => n + m.plays, 0) ?? 0) - (mix?.reduce((n, p) => n + p.plays, 0) ?? 0);
  const hasFilters = Boolean(q.trim()) || Object.values(filter).some(Boolean);
  const empty = stats !== null && stats.plays === 0 && total === 0 && !listLoading && !showShort;
  const busy = statsLoading || listLoading;
  const err = statsErr || listErr;
  const inSeries = subject?.kind === 'series';

  // On the personal History page (not Console or a detail drill-down which paints its own tint),
  // tint the room gently with the top-watched or most recent poster.
  const leadItemId = !admin && !subject ? (stats?.top_titles[0]?.item_id || entries[0]?.item_id) : undefined;
  const ambientSrc = leadItemId ? `/api/v1/items/${encodeURIComponent(leadItemId)}/artwork/poster` : undefined;
  // Glass controls only float where an ambient artwork wash sits behind them (not on flat canvas or Console).
  const overWash = !admin && Boolean(ambientSrc || subject);

  const rangeSwitcher = (
    <div
      className={`${overWash ? 'lune-glass' : 'bg-tone/[0.07] border border-tone/[0.08]'} inline-flex items-center gap-0.5 p-1 rounded-full`}
      role="group"
      aria-label="Time range"
    >
      {RANGES.map((r) => (
        <button
          key={r.id}
          type="button"
          onClick={() => setRange(r.id)}
          aria-pressed={range === r.id}
          className={`lune-hit h-8 px-3.5 text-sm rounded-full transition-colors cursor-pointer inline-flex items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50 ${
            range === r.id ? 'bg-ink text-canvas font-semibold' : 'text-ink-secondary font-medium hover:text-ink'
          }`}
        >
          {r.id === 'custom' && <CalendarDays className="w-3.5 h-3.5" aria-hidden="true" />}
          {r.label}
        </button>
      ))}
    </div>
  );

  const customDates = range === 'custom' && (
    <div className="inline-flex items-center gap-2 text-sm text-ink-secondary">
      <input
        type="date"
        value={from}
        max={to || undefined}
        onChange={(e) => setFrom(e.target.value)}
        aria-label="From date"
        className="date-field h-10 rounded-full bg-tone/[0.07] border border-tone/[0.12] px-3.5 text-sm text-ink focus:outline-none focus:border-tone/40"
      />
      <span aria-hidden="true">–</span>
      <input
        type="date"
        value={to}
        min={from || undefined}
        onChange={(e) => setTo(e.target.value)}
        aria-label="To date"
        className="date-field h-10 rounded-full bg-tone/[0.07] border border-tone/[0.12] px-3.5 text-sm text-ink focus:outline-none focus:border-tone/40"
      />
    </div>
  );

  const searchAndFilters = (
    <div className="flex flex-wrap items-center gap-2.5 flex-1 sm:flex-initial justify-end">
      <div className="relative flex-1 sm:flex-initial sm:w-64 min-w-[12rem]">
        <Search className="w-4 h-4 text-ink-secondary pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
        <input
          type="search"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder={showUsers ? 'Search titles, users, devices…' : 'Search titles, devices…'}
          aria-label="Search history"
          className="w-full h-10 rounded-full bg-tone/[0.07] border border-tone/[0.12] focus:border-tone/40 pl-10 pr-4 text-sm text-ink placeholder:text-ink-secondary focus:outline-none transition-colors"
        />
      </div>
      <FiltersMenu value={filter} onChange={setFilter} options={options} showUser={showUsers} showKind={!titlePage} overWash={overWash} />
      {busy && <Loader2 className="w-4 h-4 animate-spin text-ink-secondary shrink-0" aria-label="Loading" />}
    </div>
  );

  const secondaryStats: ReactNode[] = stats
    ? [
        subject?.kind !== 'item' ? (
          <span key="avg" title="Mean watch time of a play">
            Avg. play <span className="text-ink font-medium">{formatWatched(stats.avg_session_ms)}</span>
          </span>
        ) : null,
        serverWide ? (
          <span key="fin" title="Plays that reached 90% or were marked watched">
            Finished <span className="text-ink font-medium">{pctLabel(stats.completed_plays, stats.plays)}</span>
          </span>
        ) : null,
        serverWide ? (
          <span key="peak" title="Most simultaneous streams in this range">
            Peak concurrent <span className="text-ink font-medium">{stats.peak_concurrent}</span>
          </span>
        ) : null,
        admin ? (
          <span key="rem" title="Plays from outside the local network (Tailscale counts as local)">
            Remote <span className="text-ink font-medium">{pctLabel(stats.remote_plays, stats.local_plays + stats.remote_plays)}</span>
          </span>
        ) : null,
        stats.last_played_at ? (
          <span key="last">
            Last played{' '}
            <span className="text-ink font-medium">
              {new Date(stats.last_played_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}
            </span>
          </span>
        ) : null,
      ]
    : [];

  return (
    <div className="relative space-y-7">
      {ambientSrc && <Ambient src={ambientSrc} />}

      {header ? (
        <div className="relative z-20 space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
            {header}
            <div className="flex flex-wrap items-center gap-2.5">
              {rangeSwitcher}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            {customDates ? <div>{customDates}</div> : <span className="hidden sm:block" />}
            {searchAndFilters}
          </div>
        </div>
      ) : (
        <div className="relative z-20 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            {rangeSwitcher}
            {customDates}
          </div>
          {searchAndFilters}
        </div>
      )}

      {err && (
        <div className="relative rounded-2xl bg-danger/10 border border-danger/25 px-4 py-3 text-sm text-danger" role="alert">
          {err}
        </div>
      )}

      {empty ? (() => {
        const rangeEmptyTitle =
          range === '7'
            ? 'Nothing watched in the last 7 days'
            : range === '30'
              ? 'Nothing watched in the last 30 days'
              : range === '365'
                ? 'Nothing watched in the last year'
                : range === 'custom'
                  ? 'Nothing watched in this period'
                  : 'Nothing watched yet';
        return (
          <div className="relative py-20 flex flex-col items-center text-center">
            <div className="w-12 h-12 rounded-full bg-tone/[0.07] border border-tone/[0.08] grid place-items-center text-ink-secondary mb-4">
              <Clock className="w-5 h-5" aria-hidden="true" />
            </div>
            <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink">
              {hasFilters ? 'No plays match' : rangeEmptyTitle}
            </h2>
            <p className="mt-1.5 text-[15px] text-ink-secondary max-w-md leading-relaxed">
              {hasFilters
                ? 'Try a wider time range or clear your filters.'
                : range !== 'all'
                  ? 'Your watch history appears here once you play something, or you can view all history.'
                  : 'Your watch history and personal insights appear here once you play something.'}
            </p>
            {(hasFilters || range !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setRange('all');
                  setSearchInput('');
                  setFilter(NO_FILTERS);
                }}
                className={`${CANVAS_PILL} mt-6`}
              >
                {hasFilters ? 'Clear filters' : 'Show all history'}
              </button>
            )}
          </div>
        );
      })() : (
        <>
          {/* Headline figures: calm editorial strip, no boxed icon-tile grid */}
          {stats ? (
            <div className={`relative space-y-5 transition-opacity ${statsLoading ? 'opacity-60' : ''}`}>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-x-8 gap-y-6 py-2">
                {metrics.map((m) => (
                  <Metric key={m.label} {...m} prior={prior} />
                ))}
              </div>
              {secondaryStats.some(Boolean) && (
                <MetaLine className="text-sm text-ink-secondary tabular-nums" items={secondaryStats} />
              )}
            </div>
          ) : (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-8 py-2">
              {Array.from({ length: 4 }, (_, i) => (
                <div key={i} className="space-y-2 animate-pulse">
                  <div className="h-9 w-20 rounded-xl bg-tone/[0.08]" />
                  <div className="h-4 w-24 rounded-full bg-tone/[0.06]" />
                </div>
              ))}
            </div>
          )}

          {stats && (() => {
            const showDaily = stats.daily.length > 1;
            const showHeatmap = stats.heatmap.some((r) => r.some((n) => n > 0));
            const showTopTitles = subject?.kind !== 'item' && stats.top_titles.length > 0;
            const showTopUsers = showUsers && Boolean(stats.by_user && stats.by_user.length > 0);
            const showDevices = admin && stats.by_client.length > 0;
            const showStreamMix = admin;
            const panelCount = [showDaily, showHeatmap, showTopTitles, showTopUsers, showDevices, showStreamMix].filter(Boolean).length;
            const wideTopTitles = showTopTitles && panelCount % 2 === 1 && !showTopUsers && !showDevices && !showStreamMix;
            return (
            <div className={`relative grid grid-cols-1 gap-4 lg:grid-cols-2 transition-opacity ${statsLoading ? 'opacity-60' : ''}`}>
              {showDaily && <WatchTimeChart daily={stats.daily} />}
              {showHeatmap && (
                <Panel title="When it gets watched">
                  <Heatmap grid={stats.heatmap} />
                </Panel>
              )}
              {showTopTitles && (
                <Panel
                  title={inSeries ? 'Most watched episodes' : 'Most watched'}
                  className={wideTopTitles ? 'lg:col-span-2' : ''}
                >
                  <Bars
                    columns={wideTopTitles ? 2 : 1}
                    rows={stats.top_titles.map((t) => {
                      const target = titleStatSubject(t);
                      const { label, sub } = titleRow(t, inSeries);
                      return {
                        key: `${t.kind}:${t.library_id}:${t.item_id}:${t.title}`,
                        label,
                        sub,
                        value: t.watched_ms,
                        detail: `${formatWatched(t.watched_ms)} · ${plural(t.plays, 'play')}`,
                        lead: <Poster itemId={t.item_id} className="w-9 aspect-[2/3] !rounded-lg" />,
                        onSelect: onOpenTitle && !sameSubject(target, subject) ? () => onOpenTitle(target) : undefined,
                        selectHint: `View insights for ${label}`,
                      };
                    })}
                  />
                </Panel>
              )}
              {showTopUsers && stats.by_user && (
                <Panel title={titlePage ? 'Who watched' : 'Most active users'}>
                  <Bars
                    rows={stats.by_user.slice(0, 8).map((u) => {
                      const name = u.display_name || u.username || 'Deleted user';
                      return {
                        key: u.user_id,
                        label: name,
                        value: u.watched_ms,
                        detail: `${formatWatched(u.watched_ms)} · ${plural(u.plays, 'play')}`,
                        lead: (
                          <ProfileAvatar displayName={u.display_name} username={u.username} avatarUrl={u.avatar_url} avatarIcon={u.avatar_icon} size="sm" />
                        ),
                        onSelect: onOpenUser && u.user_id ? () => onOpenUser(u.user_id) : undefined,
                        selectHint: `View ${name}'s insights`,
                      };
                    })}
                  />
                </Panel>
              )}
              {showDevices && (
                <Panel title="Devices">
                  <Bars
                    rows={stats.by_client.map((c) => ({
                      key: c.client,
                      label: c.client,
                      value: c.plays,
                      detail: `${plural(c.plays, 'play')} · ${formatWatched(c.watched_ms)}`,
                    }))}
                  />
                </Panel>
              )}
              {showStreamMix && (
                <Panel title="Stream mix">
                  <div className="space-y-4">
                    {mix && (
                      <Stacked
                        title="Playback type"
                        parts={mix.map((p) => ({ label: p.label, value: p.plays, color: p.color, pct: p.pct }))}
                      />
                    )}
                    <Stacked title="Video quality" parts={stats.quality.map((x) => ({ label: x.label, value: x.plays }))} />
                    <Stacked
                      title="Network"
                      parts={[
                        { label: 'Local', value: stats.local_plays, color: 'bg-ink/75' },
                        { label: 'Remote', value: stats.remote_plays, color: 'bg-ink/30' },
                      ]}
                    />
                    {(mix || untypedPlays > 0) && (
                      <p className="text-xs text-ink-muted tabular-nums">
                        {mix && `${noVideoTranscodePct(mix)}% of plays needed no video transcoding.`}
                        {mix && untypedPlays > 0 && ' '}
                        {untypedPlays > 0 &&
                          `${plural(untypedPlays, 'play')} with no recorded playback type ${untypedPlays === 1 ? 'is' : 'are'} not counted.`}
                      </p>
                    )}
                  </div>
                </Panel>
              )}
            </div>
            );
          })()}

          {/* Sessions table */}
          <section className={`relative ${PANEL_CLASS} overflow-hidden`}>
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 sm:px-6 pt-5 pb-3.5">
              <div className="flex items-baseline gap-3">
                <h3 className="text-[16px] font-semibold tracking-[-0.02em] text-ink">Sessions</h3>
                <span className="text-xs text-ink-secondary tabular-nums">{plural(total, showShort ? 'session' : 'play')}</span>
              </div>
              <button
                type="button"
                aria-pressed={showShort}
                onClick={() => setShowShort((s) => !s)}
                className={filterChip(showShort)}
              >
                Short sessions
              </button>
            </div>
            <div className={`overflow-x-auto transition-opacity ${listLoading ? 'opacity-60' : ''}`}>
              <table className="w-full text-left min-w-[56rem]">
                <thead>
                  <tr className="border-t border-tone/[0.08]">
                    <SortHeader label="Date" field="date" sort={sort} onSort={toggleSort} />
                    {showUsers && <SortHeader label="User" field="user" sort={sort} onSort={toggleSort} />}
                    <SortHeader label="Content" field="content" sort={sort} onSort={toggleSort} />
                    <SortHeader label="Device" sort={sort} onSort={toggleSort} />
                    <SortHeader label="Stream" sort={sort} onSort={toggleSort} />
                    <SortHeader label="Watched" field="duration" sort={sort} onSort={toggleSort} />
                    <SortHeader label="Progress" field="progress" sort={sort} onSort={toggleSort} />
                  </tr>
                </thead>
                <tbody>
                  {entries.map((e) => (
                    <HistoryRow
                      key={e.id}
                      e={e}
                      admin={admin}
                      showUser={showUsers}
                      subject={subject}
                      onOpenTitle={onOpenTitle}
                      onOpenUser={onOpenUser}
                    />
                  ))}
                </tbody>
              </table>
            </div>
            {entries.length === 0 && !listLoading && (
              <div className="px-6 py-10 text-center text-sm text-ink-secondary">
                {showShort ? 'No sessions match.' : 'No plays match. Short sessions are hidden.'}
              </div>
            )}
            {entries.length < total && (
              <div className="px-6 py-4 border-t border-tone/[0.06]">
                <button
                  type="button"
                  onClick={() => void loadMore()}
                  disabled={loadingMore}
                  className={CANVAS_PILL}
                >
                  {loadingMore ? 'Loading…' : `Show more (${total - entries.length})`}
                </button>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
