import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChartColumn, Clock, ExternalLink, Search, X } from 'lucide-react';
import type { InsightSubject, PlaybackHistoryEntry } from '../../lib/api';
import { viewCache } from '../../lib/cache';
import { historySummary } from '../../lib/historyDiary';
import { Ambient } from '../detail/Ambient';
import { BAR_PILL } from '../detail/DetailTabs';
import { CANVAS_PILL, CustomDates, FilterGroup, FiltersMenu, RangeSwitch, filterChip, type RangeId } from '../insights/HistoryControls';
import { TitleHeading, subjectPosterItem, useStableSubject, useSubjectBounds } from '../insights/Subject';
import { INITIAL_CONTROLS, useHistoryControls, useHistoryOptions, useHistoryStats } from '../insights/useHistoryQuery';
import { LoadError } from '../library/GridPage';
import { HistoryDiary } from './HistoryDiary';
import { HistoryInsights } from './HistoryInsights';
import { useHistoryList } from './useHistoryList';

type TitleSubject = Exclude<InsightSubject, { kind: 'user' }>;

interface Props {
  /** One film, episode or series: the viewer's history with it alone. */
  subject?: TitleSubject;
  onBack: () => void;
  /** Opens the viewer's history with one title. */
  onOpenTitle: (s: InsightSubject) => void;
  /** Opens a title's page in the library. */
  onOpen: (e: PlaybackHistoryEntry) => void;
  onOpenInLibrary: (s: InsightSubject, e: PlaybackHistoryEntry) => void;
  onResume: (e: PlaybackHistoryEntry, fromMS?: number) => void;
}

const ICON_PILL = `${BAR_PILL} !w-10 !px-0 justify-center`;

const EMPTY_TITLE = {
  '7': 'Nothing watched in the last 7 days',
  '30': 'Nothing watched in the last 30 days',
  '365': 'Nothing watched in the last year',
  custom: 'Nothing watched in this period',
  all: 'Nothing watched yet',
};

/** The page's own history entry: what Back brings back is kept under it. */
function stateKey(subject?: InsightSubject): string {
  const id = (window.history.state as { entryId?: number } | null)?.entryId ?? 0;
  return `${id}:${JSON.stringify(subject ?? null)}`;
}

/** The range a title's history was opened from, so its page starts out covering the same plays. */
let openedFrom: { subject: string; range: RangeId; from: string; to: string; showShort: boolean } | undefined;

/**
 * History: a diary of what this profile has watched, a day at a time, to pick up from. The viewer's
 * habits sit beside it, behind a button on narrower screens. Console › Insights is the detailed table.
 */
export function HistoryPage(props: Props) {
  const subject = useStableSubject(props.subject);
  return <History key={JSON.stringify(subject ?? null)} {...props} subject={subject} />;
}

function History({ subject, onBack, onOpenTitle, onOpen, onOpenInLibrary, onResume }: Props) {
  const [key] = useState(() => stateKey(subject));
  const [left] = useState(() => viewCache.getHistoryState(key));
  const [opened] = useState(() => (openedFrom?.subject === JSON.stringify(subject) ? openedFrom : undefined));
  // Only for the page it opened: the same title reached another way starts afresh.
  useEffect(() => {
    openedFrom = undefined;
  }, []);
  const controls = useHistoryControls(
    subject,
    left?.controls ?? (opened && { ...INITIAL_CONTROLS, range: opened.range, from: opened.from, to: opened.to }),
  );
  const { range, from, to, search, filter } = controls.state;
  const [showShort, setShowShort] = useState(left?.showShort ?? opened?.showShort ?? false);
  const [insightsOpen, setInsightsOpen] = useState(left?.insightsOpen ?? false);
  const [searchOpen, setSearchOpen] = useState(Boolean(left?.controls.search));
  const options = useHistoryOptions(false);
  const loadedStats = useHistoryStats(false, controls.filters, left?.stats);
  const { loading: statsLoading, error: statsError, retry: retryStats } = loadedStats;
  const statsCurrent = loadedStats.of === controls.filters;
  // Figures for the range before are fine while the new ones load, but not once those have failed.
  const stats = statsCurrent || !statsError ? loadedStats.stats : null;
  const list = useHistoryList(controls.filters, !showShort, left?.list);
  const { entries, total, asOf, more, hasMore, loadMore } = list;
  // The search box runs ahead of the filters while someone types.
  const settled = list.loaded && list.current && controls.filters.q === search;

  useEffect(() => {
    viewCache.setHistoryState(key, {
      controls: controls.state,
      showShort,
      insightsOpen,
      list: settled ? { entries, total, asOf } : undefined,
      stats: settled && statsCurrent ? stats : null,
    });
  }, [key, controls.state, showShort, insightsOpen, entries, total, asOf, stats, settled, statsCurrent]);

  // A day's total counts plays that haven't loaded, but only goes with rows for the same filters.
  const dailyStats = loadedStats.of === list.filters ? stats?.daily : undefined;
  const daily = useMemo(() => new Map(dailyStats?.map((d) => [d.day, d.watched_ms])), [dailyStats]);

  // Further back loads as the end comes near.
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasMore || list.loading || more !== 'idle') return;
    const io = new IntersectionObserver((seen) => seen.some((s) => s.isIntersecting) && loadMore(), { rootMargin: '1000px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, list.loading, more, loadMore]);

  const searchButton = useRef<HTMLButtonElement>(null);
  const closeSearch = useCallback(() => {
    controls.set({ search: '' });
    setSearchOpen(false);
    window.setTimeout(() => searchButton.current?.focus(), 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const bounds = useSubjectBounds(false, subject);
  const sample = bounds?.last ?? bounds?.first;
  const posterItem = subject ? subjectPosterItem(subject, bounds) : stats?.top_titles[0]?.item_id || entries[0]?.item_id;

  const empty = list.loaded && !list.loading && !list.failed && entries.length === 0;
  const refreshing = list.loading && list.loaded;
  // Words about the range change together with the figures they describe.
  const words = useRef({ summary: '', prior: '' });
  if (statsCurrent)
    words.current = {
      summary: stats && stats.plays > 0 ? historySummary(stats, range, subject?.kind === 'item') : '',
      prior: controls.prior,
    };
  const summary = stats ? words.current.summary : '';

  const openTitle = (s: InsightSubject) => {
    openedFrom = { subject: JSON.stringify(s), range, from, to, showShort };
    onOpenTitle(s);
  };

  return (
    <div className="relative">
      {posterItem && <Ambient src={`/api/v1/items/${encodeURIComponent(posterItem)}/artwork/poster`} />}

      <div className="relative z-20">
        {subject && (
          <div className="mb-6 space-y-5">
            <button type="button" onClick={onBack} className={`${BAR_PILL} !h-9 !px-3.5 !text-sm !font-medium`}>
              <ArrowLeft className="w-4 h-4" aria-hidden="true" />
              History
            </button>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <TitleHeading subject={subject} bounds={bounds} />
              {sample && (
                <button type="button" onClick={() => onOpenInLibrary(subject, sample)} className={BAR_PILL}>
                  <ExternalLink className="w-4 h-4" aria-hidden="true" />
                  {subject.kind === 'series' ? 'Open series' : 'Open title'}
                </button>
              )}
            </div>
          </div>
        )}
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-4 xl:flex xl:flex-wrap xl:items-end xl:gap-2.5">
          {/* One block on wide screens; on narrower ones the buttons share the title's line. */}
          <div className="contents xl:block xl:flex-1 xl:min-w-0 xl:mr-4">
            {!subject && (
              <h1 className="order-1 text-[34px] sm:text-[44px] font-bold tracking-[-0.04em] leading-none text-ink">History</h1>
            )}
            <p
              aria-live="polite"
              className={`text-[15px] text-ink-secondary tabular-nums ${subject ? 'order-1' : 'order-3 col-span-2 -mt-2 xl:mt-2'}`}
            >
              {summary || '\u00A0'}
            </p>
          </div>
          <div className="order-4 col-span-2 xl:order-2 flex flex-wrap items-center gap-2.5">
            <RangeSwitch range={range} onChange={(next) => controls.set({ range: next })} glass />
            {range === 'custom' && (
              <CustomDates from={from} to={to} onFrom={(d) => controls.set({ from: d })} onTo={(d) => controls.set({ to: d })} />
            )}
          </div>
          {searchOpen && (
            <div className="relative order-5 col-span-2 xl:order-3 xl:w-60">
              <Search className="w-4 h-4 text-ink-secondary pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
              <input
                type="text"
                role="searchbox"
                autoFocus={!left?.controls.search}
                value={search}
                onChange={(e) => controls.set({ search: e.target.value })}
                onKeyDown={(e) => e.key === 'Escape' && closeSearch()}
                placeholder="Search titles, devices…"
                aria-label="Search history"
                className="w-full h-10 rounded-full bg-tone/[0.07] border border-tone/[0.12] focus:border-tone/40 pl-10 pr-10 text-sm text-ink placeholder:text-ink-secondary focus:outline-none transition-colors"
              />
              <button
                type="button"
                onClick={closeSearch}
                aria-label="Close search"
                className="lune-hit absolute right-1.5 top-1/2 -translate-y-1/2 grid place-items-center w-7 h-7 rounded-full text-ink-secondary hover:text-ink hover:bg-tone/10 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          )}
          <div className="order-2 xl:order-4 flex items-center gap-2">
            {stats && stats.plays > 0 && (
              <button
                type="button"
                aria-expanded={insightsOpen}
                aria-controls="history-insights"
                aria-label="Insights"
                title="Insights"
                onClick={() => setInsightsOpen((v) => !v)}
                className={`${ICON_PILL} xl:hidden ${insightsOpen ? '!bg-ink !text-canvas' : ''}`}
              >
                <ChartColumn className="w-4 h-4" aria-hidden="true" />
              </button>
            )}
            {!searchOpen && (
              <button
                ref={searchButton}
                type="button"
                aria-label="Search history"
                title="Search history"
                onClick={() => setSearchOpen(true)}
                className={ICON_PILL}
              >
                <Search className="w-4 h-4" aria-hidden="true" />
              </button>
            )}
            <FiltersMenu
              value={filter}
              onChange={(next) => controls.set({ filter: next })}
              options={options}
              showUser={false}
              showKind={!subject}
              glass
              iconOnPhones
              extra={
                <FilterGroup label="Plays under 30 seconds">
                  {[false, true].map((v) => (
                    <button key={String(v)} type="button" aria-pressed={showShort === v} onClick={() => setShowShort(v)} className={filterChip(showShort === v)}>
                      {v ? 'Show' : 'Hide'}
                    </button>
                  ))}
                </FilterGroup>
              }
            />
          </div>
        </div>
      </div>

      {list.failed ? (
        <LoadError
          title="Couldn’t load your history"
          onRetry={() => {
            list.retry();
            retryStats();
          }}
        />
      ) : empty ? (
        <div className="relative py-20 flex flex-col items-center text-center">
          <div className="w-12 h-12 rounded-full bg-tone/[0.07] border border-tone/[0.08] grid place-items-center text-ink-secondary mb-4">
            <Clock className="w-5 h-5" aria-hidden="true" />
          </div>
          <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink">{controls.active ? 'No plays match' : EMPTY_TITLE[range]}</h2>
          <p className="mt-1.5 text-[15px] text-ink-secondary max-w-md leading-relaxed">
            {controls.active
              ? 'Try a wider time range or clear your filters.'
              : range === 'all'
                ? 'What you watch on this profile is listed here, a day at a time.'
                : 'You can look further back instead.'}
          </p>
          {(controls.active || range !== 'all') && (
            <button
              type="button"
              onClick={() => {
                controls.showEverything();
                setSearchOpen(false);
              }}
              className={`${CANVAS_PILL} mt-6`}
            >
              {controls.active ? 'Clear filters' : 'Show all history'}
            </button>
          )}
        </div>
      ) : (
        <div className="relative mt-8 grid gap-8 xl:grid-cols-[minmax(0,1fr)_340px] xl:gap-11 items-start">
          <div className={`min-w-0 transition-opacity ${refreshing ? 'opacity-60' : ''}`} aria-busy={list.loading}>
            {list.loaded ? (
              <HistoryDiary
                entries={entries}
                daily={daily}
                subject={subject}
                onOpen={onOpen}
                onResume={onResume}
                onOpenPlays={(e) => openTitle({ kind: 'item', itemId: e.item_id })}
              />
            ) : (
              <DiarySkeleton />
            )}
            {hasMore && more !== 'failed' && <div ref={sentinel} className="h-px" />}
            {more === 'loading' && <p className="py-6 text-center text-[13px] text-ink-secondary">Loading earlier days…</p>}
            {more === 'failed' && (
              <div role="alert" className="py-6 flex flex-wrap items-center justify-center gap-3 text-sm text-ink-secondary">
                Couldn’t load earlier days.
                <button type="button" onClick={loadMore} className={CANVAS_PILL}>
                  Try again
                </button>
              </div>
            )}
          </div>
          <aside
            id="history-insights"
            aria-label="Insights"
            className={`min-w-0 xl:block ${insightsOpen ? 'order-first xl:order-none' : 'hidden'} transition-opacity ${statsLoading && stats ? 'opacity-60' : ''}`}
          >
            {stats && stats.plays > 0 ? (
              <HistoryInsights stats={stats} prior={words.current.prior} subject={subject} onOpenTitle={openTitle} />
            ) : (
              statsError && (
                <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-ink-secondary">
                  Couldn’t load your insights.
                  <button type="button" onClick={retryStats} className={CANVAS_PILL}>
                    Try again
                  </button>
                </div>
              )
            )}
          </aside>
        </div>
      )}
    </div>
  );
}

function DiarySkeleton() {
  return (
    <div aria-label="Loading history" className="motion-safe:animate-pulse">
      <div className="h-5 w-24 rounded-full bg-tone/[0.09]" />
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="grid grid-cols-[124px_minmax(0,1fr)] sm:grid-cols-[176px_minmax(0,1fr)] items-center gap-3.5 sm:gap-[18px] py-3">
          <div className="aspect-video rounded-[14px] bg-tone/[0.07]" />
          <div className="space-y-2.5">
            <div className="h-4 w-40 max-w-[70%] rounded-full bg-tone/[0.09]" />
            <div className="h-3 w-28 max-w-[50%] rounded-full bg-tone/[0.06]" />
          </div>
        </div>
      ))}
    </div>
  );
}
