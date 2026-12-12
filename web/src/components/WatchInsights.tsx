import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowDown,
  ArrowDownRight,
  ArrowUp,
  ArrowUpDown,
  ArrowUpRight,
  CalendarDays,
  CheckCircle2,
  Clock,
  Film,
  Globe,
  Home,
  Loader2,
  Play,
  Search,
  SlidersHorizontal,
  Users,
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
  videoSummary,
} from '../lib/playbackFormat';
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
const SEGMENT_COLORS = ['bg-ink-secondary', 'bg-ink-muted', 'bg-telemetry', 'bg-healthy', 'bg-warning'];

const card = 'rounded-xl bg-surface border border-tone/[0.08]';
const selectClass =
  'w-full rounded-lg bg-canvas border border-hairline h-9 px-2.5 text-sm text-ink focus:outline-none focus:border-tone/50';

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

interface TileSpec {
  icon: ReactNode;
  label: string;
  value: string;
  delta?: { text: string; up: boolean | null };
}

function Tile({ icon, label, value, delta, prior }: TileSpec & { prior: string }) {
  const Arrow = delta?.up === true ? ArrowUpRight : delta?.up === false ? ArrowDownRight : null;
  return (
    <div className={`${card} px-4 py-3.5 flex items-center gap-3.5`}>
      <span className="w-10 h-10 rounded-lg bg-tone/[0.06] text-ink-secondary flex items-center justify-center shrink-0">
        {icon}
      </span>
      <div className="min-w-0">
        <div className="text-2xl font-semibold text-ink tabular-nums leading-tight">{value}</div>
        <div className="text-sm text-ink-secondary">{label}</div>
        {delta && prior && (
          <div className="text-xs text-ink-muted tabular-nums inline-flex items-center gap-0.5 mt-0.5">
            {Arrow && <Arrow className="w-3 h-3" aria-hidden="true" />}
            {delta.text} vs {prior}
          </div>
        )}
      </div>
    </div>
  );
}

function Chip({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg bg-tone/[0.04] border border-tone/[0.06] px-3 py-2 min-w-[8.5rem]" title={hint}>
      <div className="text-[11px] uppercase tracking-[0.06em] text-ink-muted">{label}</div>
      <div className="text-base font-semibold text-ink tabular-nums mt-0.5">{value}</div>
    </div>
  );
}

function Panel({ title, children, className = '' }: { title: string; children: ReactNode; className?: string }) {
  return (
    <section className={`${card} p-5 space-y-3 min-w-0 ${className}`}>
      <h3 className="text-sm font-semibold text-ink">{title}</h3>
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
function Bars({ rows }: { rows: BarRow[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="space-y-3">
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
                    className="block max-w-full text-ink truncate text-left hover:underline cursor-pointer"
                  >
                    {r.label}
                  </button>
                ) : (
                  <span className="block text-ink truncate">{r.label}</span>
                )}
                {r.sub && <span className="block text-xs text-ink-muted truncate">{r.sub}</span>}
              </div>
              <span className="text-ink-secondary tabular-nums shrink-0">{r.detail}</span>
            </div>
            <div className="h-1 rounded-full bg-tone/[0.08] mt-1.5 overflow-hidden">
              <div className="h-full rounded-full bg-ink-secondary/60" style={{ width: `${Math.max(2, (r.value / max) * 100)}%` }} />
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** One stacked horizontal bar with a legend; segments follow the order given. */
function Stacked({ title, parts }: { title: string; parts: { label: string; value: number; color?: string }[] }) {
  const total = parts.reduce((n, p) => n + p.value, 0);
  if (total === 0) return null;
  const shown = parts.filter((p) => p.value > 0);
  return (
    <div>
      <div className="text-xs text-ink-muted mb-1.5">{title}</div>
      <div className="flex h-2.5 rounded-full overflow-hidden bg-tone/[0.08] gap-px" role="img" aria-label={title}>
        {shown.map((p, i) => (
          <div
            key={p.label}
            className={p.color ?? SEGMENT_COLORS[i % SEGMENT_COLORS.length]}
            style={{ width: `${(p.value / total) * 100}%` }}
            title={`${p.label}: ${p.value}`}
          />
        ))}
      </div>
      <div className="flex flex-wrap gap-x-3.5 gap-y-1 mt-1.5 text-xs text-ink-secondary">
        {shown.map((p, i) => (
          <span key={p.label} className="inline-flex items-center gap-1.5 tabular-nums">
            <span className={`w-2 h-2 rounded-full ${p.color ?? SEGMENT_COLORS[i % SEGMENT_COLORS.length]}`} />
            {p.label} {Math.round((p.value / total) * 100)}%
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
    <Panel title={`Watch time per ${unit}`}>
      <div className="text-xs text-ink-muted tabular-nums">Peak {formatWatched(peak?.watched_ms ?? 0)}</div>
      <div
        className="flex items-end gap-[2px] h-28 border-b border-tone/[0.08]"
        role="img"
        aria-label={`Watch time per ${unit}, peaking at ${formatWatched(peak?.watched_ms ?? 0)} (${peak?.label ?? ''})`}
      >
        {buckets.map((b) => (
          <div
            key={b.key}
            title={`${b.label}: ${formatWatched(b.watched_ms)} · ${plural(b.plays, 'play')}`}
            className={`flex-1 min-w-[2px] rounded-t-sm transition-colors ${
              b.watched_ms > 0 ? 'bg-ink-secondary/45 hover:bg-telemetry' : 'bg-transparent'
            }`}
            style={{ height: b.watched_ms > 0 ? `${Math.max(3, (b.watched_ms / max) * 100)}%` : 0 }}
          />
        ))}
      </div>
      <div className="flex justify-between text-[11px] text-ink-muted tabular-nums">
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
        <div className="grid gap-[3px]" style={{ gridTemplateColumns: '2rem repeat(24, minmax(0, 1fr))' }}>
          {grid.map((row, d) => (
            <div key={DAYS[d]} className="contents">
              <span className="text-[11px] text-ink-muted self-center">{DAYS[d]}</span>
              {row.map((n, h) => (
                <div
                  key={h}
                  title={`${DAYS[d]} ${String(h).padStart(2, '0')}:00 — ${plural(n, 'play')}`}
                  className={`aspect-square rounded-[3px] ${n > 0 ? 'bg-telemetry' : 'bg-tone/[0.06]'}`}
                  style={n > 0 ? { opacity: 0.18 + 0.82 * (n / max) } : undefined}
                />
              ))}
            </div>
          ))}
          <span />
          {Array.from({ length: 24 }, (_, h) => (
            <span key={h} className="text-[10px] text-ink-muted text-center tabular-nums">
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

function FiltersMenu({
  value,
  onChange,
  options,
  showUser,
  showKind,
}: {
  value: FilterState;
  onChange: (v: FilterState) => void;
  options: HistoryOptions | null;
  showUser: boolean;
  showKind: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const active = Object.values(value).filter(Boolean).length;
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const set = (patch: Partial<FilterState>) => onChange({ ...value, ...patch });
  const field = (label: string, control: ReactNode) => (
    <label className="block">
      <span className="block text-xs text-ink-muted mb-1">{label}</span>
      {control}
    </label>
  );

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="inline-flex items-center gap-2 h-10 px-3.5 rounded-lg bg-canvas border border-hairline text-sm text-ink hover:border-tone/40 cursor-pointer"
      >
        <SlidersHorizontal className="w-4 h-4" aria-hidden="true" />
        Filters
        {active > 0 && (
          <span className="min-w-5 h-5 px-1.5 rounded-full bg-tone/[0.1] text-ink text-xs font-medium inline-flex items-center justify-center tabular-nums">
            {active}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute z-20 left-0 sm:right-0 sm:left-auto mt-2 w-72 rounded-xl bg-elevated border border-tone/[0.12] shadow-xl p-4 space-y-3">
          {showUser &&
            field(
              'User',
              <select className={selectClass} value={value.user_id} onChange={(e) => set({ user_id: e.target.value })}>
                <option value="">All users</option>
                {options?.users?.map((u) => (
                  <option key={u.user_id} value={u.user_id}>
                    {u.display_name || u.username || 'Deleted user'}
                  </option>
                ))}
              </select>,
            )}
          {field(
            'Playback type',
            <select className={selectClass} value={value.mode} onChange={(e) => set({ mode: e.target.value })}>
              <option value="">Any</option>
              <option value="direct">Direct Play</option>
              <option value="remux">Direct Stream</option>
              <option value="transcode">Transcode</option>
            </select>,
          )}
          {showKind &&
            field(
              'Content',
              <select className={selectClass} value={value.kind} onChange={(e) => set({ kind: e.target.value })}>
                <option value="">Anything</option>
                <option value="movie">Movies</option>
                <option value="episode">Episodes</option>
              </select>,
            )}
          {field(
            'Outcome',
            <select className={selectClass} value={value.status} onChange={(e) => set({ status: e.target.value })}>
              <option value="">Any</option>
              <option value="watched">{STATUS_LABEL.watched} (90%+)</option>
              <option value="engaged">{STATUS_LABEL.engaged}</option>
              <option value="abandoned">{STATUS_LABEL.abandoned} (under 25%)</option>
            </select>,
          )}
          {field(
            'Device',
            <select className={selectClass} value={value.client} onChange={(e) => set({ client: e.target.value })}>
              <option value="">Any</option>
              {options?.clients.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>,
          )}
          {active > 0 && (
            <button
              type="button"
              onClick={() => onChange(NO_FILTERS)}
              className="inline-flex items-center gap-1.5 text-sm text-ink-secondary hover:text-ink cursor-pointer"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" /> Clear filters
            </button>
          )}
        </div>
      )}
    </div>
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
  const base = 'py-3 px-3 font-medium uppercase tracking-[0.06em] text-[11px]';
  if (!field) return <th className={base}>{label}</th>;
  const on = sort.field === field;
  const Icon = !on ? ArrowUpDown : sort.order === 'asc' ? ArrowUp : ArrowDown;
  return (
    <th className={base} aria-sort={on ? (sort.order === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button
        type="button"
        onClick={() => onSort(field)}
        className={`inline-flex items-center gap-1.5 uppercase tracking-[0.06em] cursor-pointer hover:text-ink ${on ? 'text-ink' : ''}`}
      >
        {label}
        <Icon className={`w-3 h-3 ${on ? '' : 'opacity-50'}`} aria-hidden="true" />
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
  showUser,
  subject,
  onOpenTitle,
  onOpenUser,
}: {
  e: PlaybackHistoryEntry;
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
    <tr className="border-t border-tone/[0.06] hover:bg-tone/[0.03]">
      <td className="py-3 px-3 whitespace-nowrap align-middle">
        <div className="text-sm text-ink">{when.day}</div>
        <div className="text-xs text-ink-muted tabular-nums">{when.time}</div>
      </td>
      {showUser && (
        <td className="py-3 px-3 align-middle">
          {onOpenUser && e.user_id ? (
            <button
              type="button"
              onClick={() => onOpenUser(e.user_id)}
              title={`View ${userName}'s insights`}
              className="flex items-center gap-2 text-left rounded-md hover:bg-tone/[0.06] -mx-1 px-1 py-0.5 cursor-pointer"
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
      <td className="py-3 px-3 align-middle min-w-[16rem]">
        <div className="flex items-center gap-3">
          <Poster itemId={e.item_id} className="w-8 aspect-[2/3]" />
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              {open ? (
                <button type="button" onClick={open} className="text-sm font-medium text-ink hover:underline text-left cursor-pointer">
                  {name}
                </button>
              ) : (
                <span className="text-sm font-medium text-ink">{name}</span>
              )}
              <span className="inline-flex items-center gap-1.5 rounded-md bg-tone/[0.06] px-1.5 py-0.5 text-[11px] text-ink-secondary">
                <span className={`w-1.5 h-1.5 rounded-full ${STATUS_DOT[e.status]}`} />
                {STATUS_LABEL[e.status]}
              </span>
            </div>
            {sub && <div className="text-xs text-ink-secondary truncate max-w-[22rem]">{sub}</div>}
          </div>
        </div>
      </td>
      <td className="py-3 px-3 align-middle whitespace-nowrap">
        <div className="text-sm text-ink">{e.client_name || 'Unknown'}</div>
        {e.network && (
          <div className="flex items-center gap-1 text-xs text-ink-muted tabular-nums" title={e.network === 'local' ? 'Local network' : 'Remote'}>
            {e.network === 'local' ? <Home className="w-3 h-3" aria-hidden="true" /> : <Globe className="w-3 h-3" aria-hidden="true" />}
            {e.client_ip || (e.network === 'local' ? 'Local' : 'Remote')}
          </div>
        )}
      </td>
      <td className="py-3 px-3 align-middle whitespace-nowrap">
        {e.mode ? (
          <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${modeBadgeClass(e.mode)}`}>{MODE_LABEL[e.mode] ?? e.mode}</span>
        ) : (
          <span className="text-sm text-ink-muted">–</span>
        )}
        {(video || e.bitrate) && (
          <div className="text-xs text-ink-muted mt-1 tabular-nums">{[video, mbps(e.bitrate)].filter(Boolean).join(' · ')}</div>
        )}
      </td>
      <td className="py-3 px-3 align-middle whitespace-nowrap text-sm text-ink tabular-nums">{formatSession(e.watched_ms)}</td>
      <td className="py-3 px-3 align-middle whitespace-nowrap">
        <div className="flex items-center gap-2" title={e.duration_ms > 0 ? `${clock(e.position_ms)} / ${clock(e.duration_ms)}` : undefined}>
          <div className="h-1.5 w-20 rounded-full bg-tone/[0.1] overflow-hidden">
            <div className="h-full rounded-full bg-ink-secondary/70" style={{ width: `${pct}%` }} />
          </div>
          <span className="text-sm text-ink-secondary tabular-nums w-9 text-right">{pct}%</span>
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
  /** Pins the view to one user or title (the drill-down pages). */
  subject?: InsightSubject;
  /** Opens a user's insights page (admin). */
  onOpenUser?: (userId: string) => void;
  /** Opens a title's insights page. */
  onOpenTitle?: (subject: InsightSubject) => void;
}

/** Playback history and statistics, filterable and searchable. Shared by Console › Insights, the
 * personal History page and their per-user and per-title drill-downs. */
export function WatchInsights({ scope, subject, onOpenUser, onOpenTitle }: Props) {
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

  const tiles: TileSpec[] = useMemo(() => {
    if (!stats) return [];
    const plays: TileSpec = {
      icon: <Play className="w-5 h-5" />,
      label: 'Plays',
      value: String(stats.plays),
      delta: change(stats.plays, prev?.plays),
    };
    const watched: TileSpec = {
      icon: <Clock className="w-5 h-5" />,
      label: 'Watch time',
      value: formatWatched(stats.watched_ms),
      delta: change(stats.watched_ms, prev?.watched_ms),
    };
    const titles: TileSpec = {
      icon: <Film className="w-5 h-5" />,
      label: subject?.kind === 'series' ? 'Episodes' : 'Titles',
      value: String(stats.unique_items),
      delta: change(stats.unique_items, prev?.unique_items),
    };
    const people: TileSpec = {
      icon: <Users className="w-5 h-5" />,
      label: titlePage ? 'Viewers' : 'Active users',
      value: String(stats.unique_users),
      delta: change(stats.unique_users, prev?.unique_users),
    };
    const finished: TileSpec = {
      icon: <CheckCircle2 className="w-5 h-5" />,
      label: 'Finished',
      value: pctLabel(stats.completed_plays, stats.plays),
      delta: stats.plays > 0 && prev && prev.plays > 0 ? changePts(finishedRate, prevFinishedRate) : undefined,
    };
    const avg: TileSpec = {
      icon: <Clock className="w-5 h-5" />,
      label: 'Avg. play',
      value: formatWatched(stats.avg_session_ms),
      delta: change(stats.avg_session_ms, prev?.avg_session_ms),
    };
    if (serverWide) return [plays, watched, people, titles];
    if (subject?.kind === 'item') return [plays, watched, admin ? people : avg, finished];
    if (subject?.kind === 'series') return [plays, watched, admin ? people : titles, finished];
    return [plays, watched, titles, finished];
  }, [stats, prev, subject, titlePage, serverWide, admin, finishedRate, prevFinishedRate]);

  const modeCount = (m: string) => stats?.by_mode.find((x) => x.mode === m)?.plays ?? 0;
  const modePlays = stats?.by_mode.reduce((n, m) => n + m.plays, 0) ?? 0;
  const hasFilters = Boolean(q.trim()) || Object.values(filter).some(Boolean);
  const empty = stats !== null && stats.plays === 0 && total === 0 && !listLoading && !showShort;
  const busy = statsLoading || listLoading;
  const err = statsErr || listErr;
  const inSeries = subject?.kind === 'series';

  return (
    <div className="space-y-6">
      {/* Headline numbers */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {stats
          ? tiles.map((t) => <Tile key={t.label} {...t} prior={prior} />)
          : Array.from({ length: 4 }, (_, i) => <div key={i} className={`${card} h-[4.75rem] animate-pulse`} />)}
      </div>

      {/* Range, search, filters */}
      <div className={`${card} p-4 flex flex-wrap items-center gap-3`}>
        <div className="inline-flex rounded-lg bg-canvas border border-hairline p-0.5" role="group" aria-label="Time range">
          {RANGES.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => setRange(r.id)}
              aria-pressed={range === r.id}
              className={`px-3 h-9 text-sm rounded-md transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                range === r.id ? 'bg-tone/[0.1] text-ink font-medium' : 'text-ink-secondary hover:text-ink'
              }`}
            >
              {r.id === 'custom' && <CalendarDays className="w-3.5 h-3.5" aria-hidden="true" />}
              {r.label}
            </button>
          ))}
        </div>
        {range === 'custom' && (
          <div className="inline-flex items-center gap-2 text-sm text-ink-secondary">
            <input
              type="date"
              value={from}
              max={to || undefined}
              onChange={(e) => setFrom(e.target.value)}
              aria-label="From date"
              className="h-10 rounded-lg bg-canvas border border-hairline px-2.5 text-sm text-ink"
            />
            –
            <input
              type="date"
              value={to}
              min={from || undefined}
              onChange={(e) => setTo(e.target.value)}
              aria-label="To date"
              className="h-10 rounded-lg bg-canvas border border-hairline px-2.5 text-sm text-ink"
            />
          </div>
        )}
        <div className="relative flex-1 min-w-[14rem]">
          <Search className="w-4 h-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder={showUsers ? 'Search titles, users, devices, IPs' : 'Search titles, devices'}
            aria-label="Search history"
            className="w-full h-10 rounded-lg bg-canvas border border-hairline pl-9 pr-3 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50"
          />
        </div>
        <FiltersMenu value={filter} onChange={setFilter} options={options} showUser={showUsers} showKind={!titlePage} />
        {busy && <Loader2 className="w-4 h-4 animate-spin text-ink-muted" aria-label="Loading" />}
      </div>

      {err && (
        <div className="text-sm text-danger" role="alert">
          {err}
        </div>
      )}

      {empty ? (
        <div className={`${card} p-10 text-center space-y-1`}>
          <div className="text-sm font-medium text-ink">{hasFilters || range !== 'all' ? 'No plays match' : 'Nothing watched yet'}</div>
          <p className="text-sm text-ink-secondary">
            {hasFilters || range !== 'all'
              ? 'Try a wider time range or clear the filters.'
              : 'Playback will appear here as soon as someone watches something.'}
          </p>
        </div>
      ) : (
        <>
          {stats && (
            <div className={`space-y-4 transition-opacity ${statsLoading ? 'opacity-60' : ''}`}>
              <div className="flex flex-wrap gap-3">
                <Chip label="Avg. play" value={formatWatched(stats.avg_session_ms)} hint="Mean watch time of a play" />
                {serverWide && <Chip label="Finished" value={pctLabel(stats.completed_plays, stats.plays)} hint="Plays that reached 90% or were marked watched" />}
                {serverWide && <Chip label="Peak concurrent" value={String(stats.peak_concurrent)} hint="Most simultaneous streams in this range" />}
                {admin && (
                  <Chip
                    label="Remote"
                    value={pctLabel(stats.remote_plays, stats.local_plays + stats.remote_plays)}
                    hint="Plays from outside the local network (Tailscale counts as local)"
                  />
                )}
                {stats.last_played_at && (
                  <Chip
                    label="Last played"
                    value={new Date(stats.last_played_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}
                  />
                )}
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {stats.daily.length > 1 && <WatchTimeChart daily={stats.daily} />}
                {stats.heatmap.some((r) => r.some((n) => n > 0)) && (
                  <Panel title="When it gets watched">
                    <Heatmap grid={stats.heatmap} />
                  </Panel>
                )}
                {subject?.kind !== 'item' && stats.top_titles.length > 0 && (
                  <Panel title={inSeries ? 'Most watched episodes' : 'Most watched'}>
                    <Bars
                      rows={stats.top_titles.map((t) => {
                        const target = titleStatSubject(t);
                        const { label, sub } = titleRow(t, inSeries);
                        return {
                          key: `${t.kind}:${t.library_id}:${t.item_id}:${t.title}`,
                          label,
                          sub,
                          value: t.watched_ms,
                          detail: `${formatWatched(t.watched_ms)} · ${plural(t.plays, 'play')}`,
                          lead: <Poster itemId={t.item_id} className="w-8 aspect-[2/3]" />,
                          onSelect: onOpenTitle && !sameSubject(target, subject) ? () => onOpenTitle(target) : undefined,
                          selectHint: `View insights for ${label}`,
                        };
                      })}
                    />
                  </Panel>
                )}
                {showUsers && stats.by_user && stats.by_user.length > 0 && (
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
                {admin && stats.by_client.length > 0 && (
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
                {admin && (
                  <Panel title="Stream mix">
                    <div className="space-y-4">
                      <Stacked
                        title="Playback type"
                        parts={stats.by_mode.map((m) => ({
                          label: MODE_LABEL[m.mode] ?? m.mode,
                          value: m.plays,
                          color:
                            m.mode === 'direct'
                              ? 'bg-healthy'
                              : m.mode === 'remux'
                                ? 'bg-telemetry'
                                : m.mode === 'transcode'
                                  ? 'bg-warning'
                                  : 'bg-ink-muted',
                        }))}
                      />
                      <Stacked title="Video quality" parts={stats.quality.map((x) => ({ label: x.label, value: x.plays }))} />
                      <Stacked
                        title="Network"
                        parts={[
                          { label: 'Local', value: stats.local_plays, color: 'bg-ink-secondary' },
                          { label: 'Remote', value: stats.remote_plays, color: 'bg-ink-muted' },
                        ]}
                      />
                      {modePlays > 0 && (
                        <p className="text-xs text-ink-muted tabular-nums">
                          {pctLabel(modeCount('direct'), modePlays)} of plays needed no transcode or remux.
                        </p>
                      )}
                    </div>
                  </Panel>
                )}
              </div>
            </div>
          )}

          {/* History table */}
          <section className={`${card} overflow-hidden`}>
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-4 pb-3">
              <div className="flex items-baseline gap-3">
                <h3 className="text-sm font-semibold text-ink">History</h3>
                <span className="text-xs text-ink-muted tabular-nums">{plural(total, showShort ? 'session' : 'play')}</span>
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-ink-secondary cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={showShort}
                  onChange={(e) => setShowShort(e.target.checked)}
                  className="accent-[var(--color-ink-secondary)]"
                />
                Show short sessions
              </label>
            </div>
            <div className={`overflow-x-auto transition-opacity ${listLoading ? 'opacity-60' : ''}`}>
              <table className="w-full text-left min-w-[56rem]">
                <thead className="text-ink-muted">
                  <tr className="border-t border-tone/[0.08] bg-tone/[0.03]">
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
              <div className="px-5 py-8 text-center text-sm text-ink-secondary">
                {showShort ? 'No sessions match.' : 'No plays match. Short sessions are hidden.'}
              </div>
            )}
            {entries.length < total && (
              <div className="px-5 py-3 border-t border-tone/[0.06]">
                <button
                  type="button"
                  onClick={() => void loadMore()}
                  disabled={loadingMore}
                  className="text-sm text-ink-secondary hover:text-ink disabled:opacity-60 cursor-pointer"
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
