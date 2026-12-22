import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowDown,
  ArrowDownRight,
  ArrowUp,
  ArrowUpDown,
  ArrowUpRight,
  Clock,
  Globe,
  Home,
  Loader2,
  Search,
} from 'lucide-react';
import {
  api,
  ApiError,
  type HistorySortField,
  type HistoryStatus,
  type InsightSubject,
  type PlaybackHistoryEntry,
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
import { CANVAS_PILL, CustomDates, FiltersMenu, RangeSwitch, STATUS_LABEL, filterChip } from './insights/HistoryControls';
import {
  Bars,
  PANEL_CLASS,
  Panel,
  WatchTimeChart,
  change,
  changePts,
  pctLabel,
  plural,
  rate,
  sameSubject,
  titleRow,
  titleStatSubject,
} from './insights/InsightPanels';
import { useHistoryControls, useHistoryOptions, useHistoryStats } from './insights/useHistoryQuery';
import { MetaLine } from './MetaLine';
import { Poster } from './Poster';
import { ProfileAvatar } from './ProfileAvatar';

const PAGE = 25;

const STATUS_DOT: Record<HistoryStatus, string> = {
  watched: 'bg-healthy',
  engaged: 'bg-ink-secondary',
  abandoned: 'bg-ink-muted',
};

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const SEGMENT_COLORS = ['bg-ink/75', 'bg-ink/45', 'bg-ink/25', 'bg-healthy', 'bg-warning'];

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
            className={`px-2.5 py-0.5 rounded-full text-xs font-medium ${modeBadgeClass(e.mode)}`}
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

interface Props {
  /** Pins the view to one user or title (the drill-down pages). */
  subject?: InsightSubject;
  /** Opens a user's insights page. */
  onOpenUser?: (userId: string) => void;
  /** Opens a title's insights page. */
  onOpenTitle?: (subject: InsightSubject) => void;
}

/**
 * Console › Insights: playback history and statistics for the whole server, with every session's
 * device, stream and progress in one table. Also shown pinned to one user or title. Members see their
 * own plays on `history/HistoryPage`, which shares the controls, panels and queries in `insights/`.
 */
export function WatchInsights({ subject, onOpenUser, onOpenTitle }: Props) {
  const userPage = subject?.kind === 'user';
  const titlePage = subject?.kind === 'item' || subject?.kind === 'series';
  const serverWide = !subject;
  const showUsers = !userPage;

  const controls = useHistoryControls(subject);
  const { filters, prior } = controls;
  const { range, filter } = controls.state;
  const { stats, loading: statsLoading, error: statsErr } = useHistoryStats(true, filters);
  const options = useHistoryOptions(true);
  const [sort, setSort] = useState<{ field: HistorySortField; order: 'asc' | 'desc' }>({ field: 'date', order: 'desc' });
  const [showShort, setShowShort] = useState(false);
  const [entries, setEntries] = useState<PlaybackHistoryEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [asOf, setAsOf] = useState<string | undefined>();
  const [listLoading, setListLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listErr, setListErr] = useState('');
  // Bumped whenever the list restarts, so a "Show more" still in flight can't append a stale page.
  const listGen = useRef(0);

  useEffect(() => {
    const gen = ++listGen.current;
    setListLoading(true);
    setListErr('');
    api.adminListPlaybackHistory(filters, {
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
  }, [filters, sort, showShort]);

  const loadMore = useCallback(async () => {
    const gen = listGen.current;
    setLoadingMore(true);
    try {
      const h = await api.adminListPlaybackHistory(filters, {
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
  }, [filters, entries.length, sort, showShort, asOf]);

  function toggleSort(field: HistorySortField) {
    setSort((s) =>
      s.field === field ? { field, order: s.order === 'asc' ? 'desc' : 'asc' } : { field, order: field === 'content' || field === 'user' ? 'asc' : 'desc' },
    );
  }

  const prev = stats?.previous;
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
    if (serverWide) return [plays, watched, people, titles];
    if (subject?.kind === 'item') return [plays, watched, people, finished];
    if (subject?.kind === 'series') return [plays, watched, people, finished];
    return [plays, watched, titles, finished];
  }, [stats, prev, subject, titlePage, serverWide, finishedRate, prevFinishedRate]);

  // Plays with no recorded playback type are left out of the mix percentages and counted separately.
  const mix = playbackMix(stats?.by_mode ?? []);
  const untypedPlays =
    (stats?.by_mode.reduce((n, m) => n + m.plays, 0) ?? 0) - (mix?.reduce((n, p) => n + p.plays, 0) ?? 0);
  const hasFilters = controls.active;
  const empty = stats !== null && stats.plays === 0 && total === 0 && !listLoading && !showShort;
  const busy = statsLoading || listLoading;
  const err = statsErr || listErr;
  const inSeries = subject?.kind === 'series';

  const searchAndFilters = (
    <div className="flex flex-wrap items-center gap-2.5 flex-1 sm:flex-initial justify-end">
      <div className="relative flex-1 sm:flex-initial sm:w-64 min-w-[12rem]">
        <Search className="w-4 h-4 text-ink-secondary pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
        <input
          type="search"
          value={controls.state.search}
          onChange={(e) => controls.set({ search: e.target.value })}
          placeholder={showUsers ? 'Search titles, users, devices…' : 'Search titles, devices…'}
          aria-label="Search history"
          className="w-full h-10 rounded-full bg-tone/[0.07] border border-tone/[0.12] focus:border-tone/40 pl-10 pr-4 text-sm text-ink placeholder:text-ink-secondary focus:outline-none transition-colors"
        />
      </div>
      <FiltersMenu
        value={filter}
        onChange={(next) => controls.set({ filter: next })}
        options={options}
        showUser={showUsers}
        showKind={!titlePage}
        glass={false}
      />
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
        <span key="rem" title="Plays from outside the local network (Tailscale counts as local)">
          Remote <span className="text-ink font-medium">{pctLabel(stats.remote_plays, stats.local_plays + stats.remote_plays)}</span>
        </span>,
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
      <div className="relative z-20 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <RangeSwitch range={range} onChange={(next) => controls.set({ range: next })} glass={false} />
          {range === 'custom' && (
            <CustomDates
              from={controls.state.from}
              to={controls.state.to}
              onFrom={(from) => controls.set({ from })}
              onTo={(to) => controls.set({ to })}
            />
          )}
        </div>
        {searchAndFilters}
      </div>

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
                onClick={controls.showEverything}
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
            const showDevices = stats.by_client.length > 0;
            return (
            <div className={`relative grid grid-cols-1 gap-4 lg:grid-cols-2 transition-opacity ${statsLoading ? 'opacity-60' : ''}`}>
              {showDaily && <WatchTimeChart daily={stats.daily} />}
              {showHeatmap && (
                <Panel title="When it gets watched">
                  <Heatmap grid={stats.heatmap} />
                </Panel>
              )}
              {showTopTitles && (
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
