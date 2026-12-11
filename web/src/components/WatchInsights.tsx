import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CalendarDays,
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
  type HistoryFilters,
  type HistoryOptions,
  type HistorySortField,
  type HistoryStatus,
  type PlaybackHistoryEntry,
  type PlaybackStats,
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
  { id: '7', label: '7d', days: 7 },
  { id: '30', label: '30d', days: 30 },
  { id: '365', label: '1y', days: 365 },
  { id: 'all', label: 'All', days: 0 },
  { id: 'custom', label: 'Custom', days: 0 },
] as const;
type RangeId = (typeof RANGES)[number]['id'];

const STATUS_LABEL: Record<HistoryStatus, string> = { watched: 'Watched', engaged: 'Engaged', abandoned: 'Abandoned' };
const STATUS_DOT: Record<HistoryStatus, string> = {
  watched: 'bg-healthy',
  engaged: 'bg-telemetry',
  abandoned: 'bg-ink-muted',
};

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const SEGMENT_COLORS = ['bg-telemetry', 'bg-healthy', 'bg-warning', 'bg-ink-secondary', 'bg-ink-muted'];

const card = 'rounded-xl bg-surface border border-tone/[0.08]';
const selectClass =
  'w-full rounded-lg bg-canvas border border-hairline h-9 px-2.5 text-sm text-ink focus:outline-none focus:border-tone/50';

function Tile({ icon, value, label }: { icon: ReactNode; value: string; label: string }) {
  return (
    <div className={`${card} px-4 py-3.5 flex items-center gap-3.5`}>
      <span className="w-10 h-10 rounded-lg bg-telemetry/10 text-telemetry flex items-center justify-center shrink-0">
        {icon}
      </span>
      <div className="min-w-0">
        <div className="text-2xl font-semibold text-ink tabular-nums leading-tight">{value}</div>
        <div className="text-sm text-ink-secondary">{label}</div>
      </div>
    </div>
  );
}

function Chip({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg bg-tone/[0.04] border border-tone/[0.06] px-3 py-2" title={hint}>
      <div className="text-[11px] uppercase tracking-[0.06em] text-ink-muted">{label}</div>
      <div className="text-base font-semibold text-ink tabular-nums mt-0.5">{value}</div>
    </div>
  );
}

function Panel({ title, children, className = '' }: { title: string; children: ReactNode; className?: string }) {
  return (
    <section className={`${card} p-5 space-y-3 ${className}`}>
      <h3 className="text-sm font-semibold text-ink">{title}</h3>
      {children}
    </section>
  );
}

function Bars({ rows }: { rows: { label: string; value: number; detail: string; onSelect?: () => void }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="space-y-2.5">
      {rows.map((r) => (
        <li key={r.label}>
          <div className="flex items-baseline justify-between gap-3 text-sm">
            {r.onSelect ? (
              <button
                type="button"
                onClick={r.onSelect}
                title={`Show history for ${r.label}`}
                className="text-ink truncate text-left hover:underline cursor-pointer"
              >
                {r.label}
              </button>
            ) : (
              <span className="text-ink truncate">{r.label}</span>
            )}
            <span className="text-ink-secondary tabular-nums shrink-0">{r.detail}</span>
          </div>
          <div className="h-1.5 rounded-full bg-tone/[0.08] mt-1 overflow-hidden">
            <div className="h-full rounded-full bg-telemetry" style={{ width: `${Math.max(2, (r.value / max) * 100)}%` }} />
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
  return (
    <div>
      <div className="text-xs text-ink-muted mb-1.5">{title}</div>
      <div className="flex h-2.5 rounded-full overflow-hidden bg-tone/[0.08]" role="img" aria-label={title}>
        {parts
          .filter((p) => p.value > 0)
          .map((p, i) => (
            <div
              key={p.label}
              className={p.color ?? SEGMENT_COLORS[i % SEGMENT_COLORS.length]}
              style={{ width: `${(p.value / total) * 100}%` }}
              title={`${p.label}: ${p.value}`}
            />
          ))}
      </div>
      <div className="flex flex-wrap gap-x-3.5 gap-y-1 mt-1.5 text-xs text-ink-secondary">
        {parts
          .filter((p) => p.value > 0)
          .map((p, i) => (
            <span key={p.label} className="inline-flex items-center gap-1.5 tabular-nums">
              <span className={`w-2 h-2 rounded-full ${p.color ?? SEGMENT_COLORS[i % SEGMENT_COLORS.length]}`} />
              {p.label} {Math.round((p.value / total) * 100)}%
            </span>
          ))}
      </div>
    </div>
  );
}

function DailyChart({ daily }: { daily: PlaybackStats['daily'] }) {
  const max = Math.max(1, ...daily.map((d) => d.watched_ms));
  return (
    <div>
      <div className="flex items-end gap-[3px] h-28" role="img" aria-label="Watch time per day">
        {daily.map((d) => (
          <div
            key={d.day}
            title={`${d.day}: ${formatWatched(d.watched_ms)} · ${d.plays} ${d.plays === 1 ? 'play' : 'plays'}`}
            className="flex-1 min-w-[3px] rounded-t-sm bg-telemetry/75 hover:bg-telemetry transition-colors"
            style={{ height: `${Math.max(4, (d.watched_ms / max) * 100)}%` }}
          />
        ))}
      </div>
      <div className="flex justify-between text-[11px] text-ink-muted mt-1.5 tabular-nums">
        <span>{daily[0]?.day}</span>
        <span>{daily[daily.length - 1]?.day}</span>
      </div>
    </div>
  );
}

function Heatmap({ grid }: { grid: number[][] }) {
  const max = Math.max(1, ...grid.flat());
  return (
    <div className="overflow-x-auto">
      <div className="min-w-[420px]">
        <div className="grid gap-[3px]" style={{ gridTemplateColumns: '2rem repeat(24, minmax(0, 1fr))' }}>
          {grid.map((row, d) => (
            <div key={DAYS[d]} className="contents">
              <span className="text-[11px] text-ink-muted self-center">{DAYS[d]}</span>
              {row.map((n, h) => (
                <div
                  key={h}
                  title={`${DAYS[d]} ${String(h).padStart(2, '0')}:00 — ${n} ${n === 1 ? 'play' : 'plays'}`}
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
  admin,
}: {
  value: FilterState;
  onChange: (v: FilterState) => void;
  options: HistoryOptions | null;
  admin: boolean;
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
          <span className="min-w-5 h-5 px-1.5 rounded-full bg-telemetry/15 text-telemetry text-xs font-medium inline-flex items-center justify-center tabular-nums">
            {active}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute z-20 left-0 sm:right-0 sm:left-auto mt-2 w-72 rounded-xl bg-elevated border border-tone/[0.12] shadow-xl p-4 space-y-3">
          {admin &&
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
          {field(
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
              <option value="watched">Watched (90%+)</option>
              <option value="engaged">Engaged</option>
              <option value="abandoned">Abandoned (under 25%)</option>
            </select>,
          )}
          {field(
            'Platform',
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
  className = '',
}: {
  label: string;
  field?: HistorySortField;
  sort: { field: HistorySortField; order: 'asc' | 'desc' };
  onSort: (f: HistorySortField) => void;
  className?: string;
}) {
  if (!field) return <th className={`py-3 px-3 font-medium ${className}`}>{label}</th>;
  const on = sort.field === field;
  const Icon = !on ? ArrowUpDown : sort.order === 'asc' ? ArrowUp : ArrowDown;
  return (
    <th className={`py-3 px-3 font-medium ${className}`} aria-sort={on ? (sort.order === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button
        type="button"
        onClick={() => onSort(field)}
        className={`inline-flex items-center gap-1.5 uppercase tracking-[0.06em] text-[11px] cursor-pointer hover:text-ink ${on ? 'text-ink' : ''}`}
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

function HistoryRow({
  e,
  admin,
  onSelectItem,
  onSelectUser,
}: {
  e: PlaybackHistoryEntry;
  admin: boolean;
  onSelectItem?: (id: string) => void;
  onSelectUser?: (userId: string) => void;
}) {
  const when = formatDate(e.started_at);
  const isEpisode = e.kind === 'episode' && e.series_title;
  const name = isEpisode ? e.series_title! : e.title;
  const sub = isEpisode
    ? [episodeLabel(e.season_number, e.episode_number), e.title].filter(Boolean).join(' · ')
    : e.year
      ? String(e.year)
      : '';
  const pct = e.duration_ms > 0 ? Math.min(100, Math.round((e.position_ms / e.duration_ms) * 100)) : 0;
  const video = videoSummary({ ...e, mode: undefined });
  const open = onSelectItem ? () => onSelectItem(e.item_id) : undefined;

  return (
    <tr className="border-t border-tone/[0.06] hover:bg-tone/[0.03]">
      <td className="py-3 px-3 whitespace-nowrap align-middle">
        <div className="text-sm text-ink">{when.day}</div>
        <div className="text-xs text-ink-muted tabular-nums">{when.time}</div>
      </td>
      {admin && (
        <td className="py-3 px-3 align-middle">
          {(() => {
            const userName = e.display_name || e.username || 'Deleted user';
            const content = (
              <>
                <ProfileAvatar
                  displayName={e.display_name}
                  username={e.username}
                  avatarUrl={e.avatar_url}
                  avatarIcon={e.avatar_icon}
                  size="sm"
                />
                <span className="text-sm text-ink truncate max-w-[8rem]">{userName}</span>
              </>
            );
            return onSelectUser && e.user_id ? (
              <button
                type="button"
                onClick={() => onSelectUser(e.user_id)}
                title={`Show history for ${userName}`}
                className="flex items-center gap-2 text-left rounded-md hover:bg-tone/[0.06] -mx-1 px-1 py-0.5 cursor-pointer"
              >
                {content}
              </button>
            ) : (
              <div className="flex items-center gap-2">{content}</div>
            );
          })()}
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
      <td className="py-3 px-3 align-middle">
        <div className="text-sm text-ink">{e.client_name || 'Unknown'}</div>
      </td>
      <td className="py-3 px-3 align-middle whitespace-nowrap">
        {e.network ? (
          <div className="flex items-center gap-1.5 text-sm text-ink">
            {e.network === 'local' ? (
              <Home className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
            ) : (
              <Globe className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
            )}
            {e.network === 'local' ? 'Local network' : 'Remote'}
          </div>
        ) : (
          <span className="text-sm text-ink-muted">–</span>
        )}
        {e.client_ip && <div className="text-xs text-ink-muted tabular-nums">{e.client_ip}</div>}
      </td>
      <td className="py-3 px-3 align-middle whitespace-nowrap">
        {e.mode ? (
          <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${modeBadgeClass(e.mode)}`}>
            {MODE_LABEL[e.mode] ?? e.mode}
          </span>
        ) : (
          <span className="text-sm text-ink-muted">–</span>
        )}
        {(video || e.bitrate) && (
          <div className="text-xs text-ink-muted mt-1 tabular-nums">
            {[video, mbps(e.bitrate)].filter(Boolean).join(' · ')}
          </div>
        )}
      </td>
      <td className="py-3 px-3 align-middle whitespace-nowrap text-sm text-ink tabular-nums">
        <span className="inline-flex items-center gap-1.5">
          <Clock className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
          {formatSession(e.watched_ms)}
        </span>
      </td>
      <td className="py-3 px-3 align-middle whitespace-nowrap">
        <div className="flex items-center gap-2" title={e.duration_ms > 0 ? `${clock(e.position_ms)} / ${clock(e.duration_ms)}` : undefined}>
          <div className="h-1.5 w-20 rounded-full bg-tone/[0.1] overflow-hidden">
            <div className="h-full rounded-full bg-telemetry" style={{ width: `${pct}%` }} />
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

interface Props {
  /** `admin` reads server-wide data (with per-user breakdown); `me` reads the signed-in profile only. */
  scope: 'admin' | 'me';
  onSelectItem?: (itemId: string) => void;
}

/** Playback history and statistics, filterable and searchable. Shared by Console › Insights and the personal History page. */
export function WatchInsights({ scope, onSelectItem }: Props) {
  const admin = scope === 'admin';
  const [range, setRange] = useState<RangeId>('30');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const q = useDebounced(searchInput, 300);
  const [filter, setFilter] = useState<FilterState>(NO_FILTERS);
  const [sort, setSort] = useState<{ field: HistorySortField; order: 'asc' | 'desc' }>({ field: 'date', order: 'desc' });
  const [options, setOptions] = useState<HistoryOptions | null>(null);

  const [stats, setStats] = useState<PlaybackStats | null>(null);
  const [entries, setEntries] = useState<PlaybackHistoryEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [statsLoading, setStatsLoading] = useState(true);
  const [listLoading, setListLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [err, setErr] = useState('');

  const filters: HistoryFilters = useMemo(() => {
    const days = RANGES.find((r) => r.id === range)?.days ?? 0;
    return {
      days,
      ...(range === 'custom' ? { from, to } : {}),
      q,
      mode: filter.mode,
      kind: filter.kind,
      status: filter.status,
      client: filter.client,
      ...(admin ? { user_id: filter.user_id } : {}),
    };
  }, [range, from, to, q, filter, admin]);

  useEffect(() => {
    const load = admin ? api.adminGetPlaybackHistoryOptions : api.getPlaybackHistoryOptions;
    load().then(setOptions).catch(() => {});
  }, [admin]);

  // Statistics follow the filters (never the sort).
  useEffect(() => {
    let cancelled = false;
    setStatsLoading(true);
    (admin ? api.adminGetPlaybackStats : api.getPlaybackStats)(filters)
      .then((s) => !cancelled && setStats(s))
      .catch((e) => !cancelled && setErr(e instanceof ApiError ? e.message : 'Failed to load statistics'))
      .finally(() => !cancelled && setStatsLoading(false));
    return () => {
      cancelled = true;
    };
  }, [filters, admin]);

  useEffect(() => {
    let cancelled = false;
    setListLoading(true);
    setErr('');
    (admin ? api.adminListPlaybackHistory : api.listPlaybackHistory)(filters, { limit: PAGE, sort: sort.field, order: sort.order })
      .then((h) => {
        if (cancelled) return;
        setEntries(h.entries);
        setTotal(h.total);
      })
      .catch((e) => !cancelled && setErr(e instanceof ApiError ? e.message : 'Failed to load watch history'))
      .finally(() => !cancelled && setListLoading(false));
    return () => {
      cancelled = true;
    };
  }, [filters, sort, admin]);

  const loadMore = useCallback(async () => {
    setLoadingMore(true);
    try {
      const h = await (admin ? api.adminListPlaybackHistory : api.listPlaybackHistory)(filters, {
        limit: PAGE,
        offset: entries.length,
        sort: sort.field,
        order: sort.order,
      });
      setEntries((prev) => [...prev, ...h.entries]);
      setTotal(h.total);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Failed to load more history');
    } finally {
      setLoadingMore(false);
    }
  }, [admin, filters, entries.length, sort]);

  function toggleSort(field: HistorySortField) {
    setSort((s) =>
      s.field === field
        ? { field, order: s.order === 'asc' ? 'desc' : 'asc' }
        : { field, order: field === 'content' || field === 'user' ? 'asc' : 'desc' },
    );
  }

  const selectUser = useCallback((userId: string) => setFilter((f) => ({ ...f, user_id: userId })), []);

  const hasFilters = Boolean(q.trim()) || Object.values(filter).some(Boolean);
  const modePlays = stats?.by_mode.reduce((n, m) => n + m.plays, 0) ?? 0;
  const modeCount = (m: string) => stats?.by_mode.find((x) => x.mode === m)?.plays ?? 0;
  const pct = (n: number, d: number) => (d > 0 ? `${Math.round((n / d) * 100)}%` : '–');
  const empty = stats !== null && stats.plays === 0 && total === 0 && !listLoading;
  const busy = statsLoading || listLoading;

  return (
    <div className="space-y-6">
      {/* Headline numbers */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Tile icon={<Play className="w-5 h-5" />} value={stats ? String(stats.plays) : '–'} label="Total plays" />
        <Tile icon={<Clock className="w-5 h-5" />} value={stats ? formatWatched(stats.watched_ms) : '–'} label="Watch time" />
        {admin ? (
          <Tile icon={<Users className="w-5 h-5" />} value={stats ? String(stats.unique_users) : '–'} label="Unique users" />
        ) : (
          <Tile icon={<Clock className="w-5 h-5" />} value={stats ? formatWatched(stats.avg_session_ms) : '–'} label="Avg. play" />
        )}
        <Tile icon={<Film className="w-5 h-5" />} value={stats ? String(stats.unique_items) : '–'} label="Unique titles" />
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
                range === r.id ? 'bg-tone/[0.1] text-telemetry font-medium' : 'text-ink-secondary hover:text-ink'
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
            placeholder={admin ? 'Search titles, users, platforms, IPs' : 'Search titles, platforms'}
            aria-label="Search history"
            className="w-full h-10 rounded-lg bg-canvas border border-hairline pl-9 pr-3 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50"
          />
        </div>
        <FiltersMenu value={filter} onChange={setFilter} options={options} admin={admin} />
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
              <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
                <Chip label="Avg. play" value={formatWatched(stats.avg_session_ms)} hint="Mean watch time of a play" />
                <Chip
                  label="Finished"
                  value={pct(stats.completed_plays, stats.plays)}
                  hint="Plays that reached 90% or were marked watched"
                />
                <Chip
                  label="Direct Play"
                  value={pct(modeCount('direct'), modePlays)}
                  hint="Plays that needed no remux or transcode"
                />
                <Chip label="Transcoded" value={pct(modeCount('transcode'), modePlays)} hint="Plays that needed the server to re-encode video" />
                <Chip label="HDR" value={pct(stats.hdr_plays, stats.plays)} hint="Plays of HDR or Dolby Vision video" />
                <Chip
                  label={admin ? 'Peak concurrent' : 'Remote plays'}
                  value={admin ? String(stats.peak_concurrent) : pct(stats.remote_plays, stats.local_plays + stats.remote_plays)}
                  hint={admin ? 'Most simultaneous streams in this range' : 'Plays from outside your local network'}
                />
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
                {stats.daily.length > 1 && (
                  <Panel title="Watch time per day">
                    <DailyChart daily={stats.daily} />
                  </Panel>
                )}
                {stats.heatmap.some((r) => r.some((n) => n > 0)) && (
                  <Panel title="When it gets watched">
                    <Heatmap grid={stats.heatmap} />
                  </Panel>
                )}
                {stats.top_titles.length > 0 && (
                  <Panel title="Most watched">
                    <Bars
                      rows={stats.top_titles.map((t) => ({
                        label: t.title,
                        value: t.watched_ms,
                        detail: `${formatWatched(t.watched_ms)} · ${t.plays} ${t.plays === 1 ? 'play' : 'plays'}`,
                      }))}
                    />
                  </Panel>
                )}
                {admin && stats.by_user && stats.by_user.length > 0 ? (
                  <Panel title="Most active users">
                    <Bars
                      rows={stats.by_user.slice(0, 8).map((u) => ({
                        label: u.display_name || u.username || 'Deleted user',
                        onSelect: u.user_id ? () => selectUser(u.user_id) : undefined,
                        value: u.watched_ms,
                        detail: `${formatWatched(u.watched_ms)} · ${u.plays} ${u.plays === 1 ? 'play' : 'plays'}`,
                      }))}
                    />
                  </Panel>
                ) : null}
                {stats.by_client.length > 0 && (
                  <Panel title="Platforms">
                    <Bars
                      rows={stats.by_client.map((c) => ({
                        label: c.client,
                        value: c.plays,
                        detail: `${c.plays} ${c.plays === 1 ? 'play' : 'plays'} · ${formatWatched(c.watched_ms)}`,
                      }))}
                    />
                  </Panel>
                )}
                <Panel title="Stream mix">
                  <div className="space-y-4">
                    <Stacked
                      title="Playback type"
                      parts={stats.by_mode.map((m) => ({
                        label: MODE_LABEL[m.mode] ?? m.mode,
                        value: m.plays,
                        color: m.mode === 'direct' ? 'bg-healthy' : m.mode === 'remux' ? 'bg-telemetry' : m.mode === 'transcode' ? 'bg-warning' : 'bg-ink-muted',
                      }))}
                    />
                    <Stacked title="Video quality" parts={stats.quality.map((x) => ({ label: x.label, value: x.plays }))} />
                    <Stacked
                      title="Network"
                      parts={[
                        { label: 'Local', value: stats.local_plays, color: 'bg-healthy' },
                        { label: 'Remote', value: stats.remote_plays, color: 'bg-telemetry' },
                      ]}
                    />
                  </div>
                </Panel>
              </div>
            </div>
          )}

          {/* History table */}
          <section className={`${card} overflow-hidden`}>
            <div className="flex items-baseline justify-between px-5 pt-4 pb-3">
              <h3 className="text-sm font-semibold text-ink">History</h3>
              <span className="text-xs text-ink-muted tabular-nums">
                {total} {total === 1 ? 'session' : 'sessions'}
              </span>
            </div>
            <div className={`overflow-x-auto transition-opacity ${listLoading ? 'opacity-60' : ''}`}>
              <table className="w-full text-left min-w-[62rem]">
                <thead className="text-ink-muted">
                  <tr className="border-t border-tone/[0.08] bg-tone/[0.03]">
                    <SortHeader label="Date" field="date" sort={sort} onSort={toggleSort} />
                    {admin && <SortHeader label="User" field="user" sort={sort} onSort={toggleSort} />}
                    <SortHeader label="Content" field="content" sort={sort} onSort={toggleSort} />
                    <SortHeader label="Platform" sort={sort} onSort={toggleSort} className="uppercase tracking-[0.06em] text-[11px]" />
                    <SortHeader label="Location" sort={sort} onSort={toggleSort} className="uppercase tracking-[0.06em] text-[11px]" />
                    <SortHeader label="Quality" sort={sort} onSort={toggleSort} className="uppercase tracking-[0.06em] text-[11px]" />
                    <SortHeader label="Duration" field="duration" sort={sort} onSort={toggleSort} />
                    <SortHeader label="Progress" field="progress" sort={sort} onSort={toggleSort} />
                  </tr>
                </thead>
                <tbody>
                  {entries.map((e) => (
                    <HistoryRow key={e.id} e={e} admin={admin} onSelectItem={onSelectItem} onSelectUser={selectUser} />
                  ))}
                </tbody>
              </table>
            </div>
            {entries.length === 0 && !listLoading && (
              <div className="px-5 py-8 text-center text-sm text-ink-secondary">No sessions match.</div>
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
