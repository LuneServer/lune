import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowUpDown,
  ChevronDown,
  Heart,
  LayoutGrid,
  List,
  Shuffle,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type {
  Library,
  LibraryFacets,
  LibraryFilters,
  MediaItemSummary,
  SeriesSummary,
  SortOption,
} from '../../lib/api';
import { letterInView, letterRuns, letterStart, stripLetters } from '../../lib/libraryWall';
import type { LibraryLetters } from '../../lib/cache';
import { minRatingOptions, primaryRatingSource, RatingSourcesContext } from '../../lib/ratingSources';
import { MediaCard } from '../MediaCard';
import { SeriesCard } from '../SeriesCard';
import { MediaListRow, SeriesListRow } from '../MediaListRow';
import { Ambient } from '../detail/Ambient';
import { DetailMenu, MenuGroup, MenuItem } from '../detail/DetailMenu';
import { BAR_PILL } from '../detail/DetailTabs';
import { LetterStrip } from './LetterStrip';
import { LibraryPreview, entryArt, entryKey, type LibraryEntry } from './LibraryPreview';
import { LibraryWall, type LibraryWallHandle } from './LibraryWall';
import { LibraryWallSkeleton } from '../LoadingSkeleton';
import { LoadError } from './GridPage';

type ViewMode = 'poster' | 'list';
type AnimeFilter = 'all' | 'series' | 'movies';

const SORTS: { value: SortOption; label: string; short: string }[] = [
  { value: 'title', label: 'Title (A–Z)', short: 'A–Z' },
  { value: 'recent', label: 'Recently added', short: 'Recently added' },
  { value: 'year', label: 'Release year', short: 'Release year' },
  { value: 'rating', label: 'Highest rated', short: 'Highest rated' },
];

/** The strip of letters earns its place once a library runs well past one screen. */
const LETTERS_FROM = 24;
/** The desktop frame: posters scroll beside the preview card instead of with the page. */
const FRAME_QUERY = '(min-width: 1280px)';
/** The title in the preview when a page was left, by history entry, so Back shows it again. */
const leftOn = new Map<number, string>();

function historyEntryId(): number {
  return (window.history.state as { entryId?: number } | null)?.entryId ?? 0;
}

function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => window.matchMedia(query).matches);
  useLayoutEffect(() => {
    const mq = window.matchMedia(query);
    const sync = () => setOn(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, [query]);
  return on;
}

const CHIP =
  'lune-hit inline-flex items-center gap-1.5 h-9 px-4 shrink-0 rounded-full border text-sm whitespace-nowrap transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50';
const CHIP_OFF = 'bg-tone/[0.07] border-tone/[0.08] text-ink/80 font-medium hover:bg-tone/[0.13] hover:text-ink';
const CHIP_ON = 'bg-ink border-transparent text-canvas font-semibold';

function chip(on: boolean) {
  return `${CHIP} ${on ? CHIP_ON : CHIP_OFF}`;
}

/** Every active filter (genre and Unwatched on the chip row, the rest in the sheet). */
export function countActiveFilters(filters: LibraryFilters): number {
  let count = 0;
  if (filters.genre) count++;
  if (filters.content_rating) count++;
  if (filters.year || filters.decade) count++;
  if (filters.min_rating) count++;
  if (filters.watched) count++;
  if (filters.resolution) count++;
  if (filters.hdr) count++;
  if (filters.dual_audio) count++;
  return count;
}

/** Filters that live in the Filters sheet rather than on the chip row (the row holds genre and Unwatched). */
export function countSheetFilters(f: LibraryFilters): number {
  return [f.content_rating, f.year || f.decade, f.min_rating, f.watched === 'watched', f.resolution, f.hdr, f.dual_audio].filter(Boolean)
    .length;
}

function decadesOf(years: number[]): number[] {
  return Array.from(new Set(years.map((y) => Math.floor(y / 10) * 10))).sort((a, b) => b - a);
}

/**
 * A library (Movies, TV, Anime…): a wall of posters with a preview card beside it on wide screens.
 * Rest the pointer on a poster (or tab to it) and the card shows its artwork, rating, synopsis and
 * Play, and the page takes on its colour; click opens the title. Genres are one tap on the chip
 * row; the less used filters sit in one Filters sheet. Sorted by name, a strip of letters jumps
 * through it. Phones and tablets get the wall and the letters without the card.
 */
export function LibraryPage({
  library,
  subtitle,
  series,
  items,
  letters,
  onNeedItems,
  pagesFailed = false,
  onRetryPages,
  facets,
  filters,
  onFiltersChange,
  sort,
  onSortChange,
  viewMode,
  onViewModeChange,
  animeFilter,
  onAnimeFilterChange,
  emptyMessage,
  onOpenItem,
  onOpenSeries,
  onPlay,
  onScrollContainerChange,
  loading = false,
  refreshing = false,
  loadError,
  onRetry,
}: {
  library: Library;
  subtitle: string;
  series: SeriesSummary[];
  /** Films and other single titles by position; null where the page holding it hasn't loaded. */
  items: (MediaItemSummary | null)[];
  /** Where each letter starts in `series` and `items`, when sorted by name. */
  letters?: LibraryLetters;
  /** Reports the positions in `items` on screen, so their pages can be loaded. */
  onNeedItems: (from: number, to: number) => void;
  /** Some of the titles on screen couldn't be loaded. */
  pagesFailed?: boolean;
  onRetryPages: () => void;
  facets: LibraryFacets | null;
  filters: LibraryFilters;
  onFiltersChange: (next: LibraryFilters) => void;
  sort: SortOption;
  onSortChange: (next: SortOption) => void;
  viewMode: ViewMode;
  onViewModeChange: (next: ViewMode) => void;
  /** Anime libraries holding both series and films get an All / Series / Films switch. */
  animeFilter?: AnimeFilter;
  onAnimeFilterChange?: (next: AnimeFilter) => void;
  /** Shown instead of the wall when nothing is listed. */
  emptyMessage: string;
  onOpenItem: (item: MediaItemSummary) => void;
  onOpenSeries: (series: SeriesSummary) => void;
  onPlay: (item: MediaItemSummary) => void;
  /** Reports the poster wall's scroll container when the desktop side-by-side frame is active. */
  onScrollContainerChange?: (el: HTMLDivElement | null) => void;
  /** True while the library's initial data has not loaded yet (suppresses the empty state). */
  loading?: boolean;
  /** True while a new filter/sort is fetching and the previous wall stays on screen dimmed. */
  refreshing?: boolean;
  /** Shown instead of the empty state when fetching the library failed. */
  loadError?: string;
  /** Re-attempts loading the library after a fetch error. */
  onRetry?: () => void;
}) {
  const entries = useMemo<(LibraryEntry | null)[]>(
    () => [
      ...series.map((s) => ({ type: 'series' as const, series: s })),
      ...items.map((i) => i && { type: 'item' as const, item: i }),
    ],
    [series, items],
  );

  const [selectedKey, setSelectedKey] = useState<string | null>(() => leftOn.get(historyEntryId()) ?? null);
  const selected = useMemo(
    () => entries.find((e) => e && entryKey(e) === selectedKey) ?? entries.find(Boolean) ?? null,
    [entries, selectedKey],
  );
  /** Jumped to a title that hasn't loaded: it goes in the preview as soon as it has. */
  const [selectAt, setSelectAt] = useState<number | null>(null);
  const arriving = selectAt === null ? null : entries[selectAt];
  useEffect(() => {
    if (!arriving) return;
    setSelectedKey(entryKey(arriving));
    setSelectAt(null);
  }, [arriving]);
  const hoverTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);

  // Pointer: a short pause first so sweeping across the wall doesn't strobe the preview. Focus: at once.
  function preview(key: string, now = false) {
    window.clearTimeout(hoverTimer.current);
    setSelectAt(null);
    if (now) setSelectedKey(key);
    else hoverTimer.current = window.setTimeout(() => setSelectedKey(key), 110);
  }

  const [sortOpen, setSortOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);

  function openEntry(e: LibraryEntry, from = e) {
    leftOn.set(historyEntryId(), entryKey(from));
    if (e.type === 'item') onOpenItem(e.item);
    else onOpenSeries(e.series);
  }

  function shuffle() {
    // With the preview beside the wall, show it there; without one, go straight to the title.
    if (framed) {
      const others = entries.flatMap((e, i) => (e && e === selected ? [] : [i]));
      const at = others[Math.floor(Math.random() * others.length)] ?? 0;
      wall.current?.scrollTo(at, 'center');
      setSelectAt(at);
    } else {
      const loaded = entries.filter((e) => e !== null);
      if (loaded.length > 0) openEntry(loaded[Math.floor(Math.random() * loaded.length)]);
    }
  }

  const sortInfo = SORTS.find((s) => s.value === sort) ?? SORTS[0];
  const sheetCount = countSheetFilters(filters);
  const anyFilter = sheetCount > 0 || Boolean(filters.genre) || filters.watched === 'unwatched' || Boolean(filters.favorite);
  const showPreview = viewMode === 'poster' && selected !== null;
  const framed = useMedia(FRAME_QUERY) && showPreview;
  const phone = useMedia('(max-width: 767.98px)');

  const wall = useRef<LibraryWallHandle>(null);
  const [wallEl, setWallEl] = useState<HTMLDivElement | null>(null);
  const scroller = framed ? wallEl : null;
  /** The phone's title bar covers the top of the page. */
  const topInset = phone ? 56 : 0;

  const runs = useMemo(
    () => (sort === 'title' ? letterRuns(series.length > 0 ? letters?.series : [], items.length > 0 ? letters?.items : [], series.length) : []),
    [sort, letters, series.length, items.length],
  );
  const strip = useMemo(() => stripLetters(runs), [runs]);
  const letterCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of runs) counts.set(r.letter, (counts.get(r.letter) ?? 0) + r.count);
    return counts;
  }, [runs]);
  const showLetters = entries.length >= LETTERS_FROM && letterCounts.size > 1;
  const [letter, setLetter] = useState<string>();
  /** The letter last jumped to stays marked until the wall moves: the last few can't reach the top. */
  const jumped = useRef<{ letter: string; at: number; index: number } | null>(null);
  const topIndex = useRef(0);

  const scrollPosition = () => (scroller ? scroller.scrollTop : window.scrollY);
  function jumpToLetter(l: string) {
    const at = letterStart(runs, l);
    if (at === undefined) return;
    wall.current?.scrollTo(at);
    jumped.current = { letter: l, at: scrollPosition(), index: at };
    setLetter(l);
    if (framed) setSelectAt(at);
  }

  /** Tab from the letters: into the titles there, once they have loaded if need be. */
  const focusAt = useRef<number | null>(null);
  function leaveLetters() {
    const at = jumped.current?.index ?? topIndex.current;
    if (wall.current?.focus(at)) return true;
    // Nothing is coming: let Tab reach Try again.
    if (pagesFailed) return false;
    focusAt.current = at;
    return true;
  }
  useEffect(() => {
    const at = focusAt.current;
    if (at === null || !entries[at]) return;
    focusAt.current = null;
    // Not if the reader has moved on meanwhile.
    if (document.activeElement?.closest('[role="toolbar"]')) wall.current?.focus(at);
  }, [entries]);

  const seriesCount = series.length;
  const onVisible = useCallback(
    (top: { from: number; to: number }, drawn: { from: number; to: number }) => {
      topIndex.current = top.from;
      const j = jumped.current;
      if (j && Math.abs(scrollPosition() - j.at) > 4) jumped.current = null;
      setLetter(jumped.current?.letter ?? letterInView(runs, top.from, top.to));
      onNeedItems(Math.max(0, drawn.from - seriesCount), Math.max(0, drawn.to - seriesCount));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [runs, seriesCount, onNeedItems, scroller],
  );

  // The strip fits between the top of the wall and the bottom of the screen before any scrolling, and
  // keeps that height once it is pinned.
  const frameRef = useRef<HTMLDivElement>(null);
  const [stripBox, setStripBox] = useState({ height: 0, top: 0 });
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame || !showLetters) return;
    const fit = () => {
      if (framed) {
        setStripBox({ height: Math.min(600, frame.clientHeight - 24), top: 0 });
        return;
      }
      const start = frame.getBoundingClientRect().top + window.scrollY;
      const bottom = window.innerHeight - (phone ? 92 : 24);
      const pinned = topInset + 12;
      const height = Math.min(600, bottom - pinned, Math.max(300, bottom - start));
      setStripBox({ height, top: Math.max(pinned, (pinned + bottom - height) / 2) });
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(frame);
    window.addEventListener('resize', fit);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', fit);
    };
  }, [showLetters, framed, phone, topInset, viewMode]);

  const rootRef = useRef<HTMLDivElement>(null);
  const wallRef = useRef<HTMLDivElement | null>(null);
  const attachWall = useCallback((el: HTMLDivElement | null) => {
    wallRef.current = el;
    setWallEl(el);
  }, []);
  const [wallFade, setWallFade] = useState({ top: false, bottom: false });

  const updateWallFade = useCallback(() => {
    const el = wallRef.current;
    if (!el || el.scrollHeight <= el.clientHeight + 2) {
      setWallFade((prev) => (prev.top || prev.bottom ? { top: false, bottom: false } : prev));
      return;
    }
    const top = el.scrollTop > 4;
    const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 4;
    setWallFade((prev) => (prev.top === top && prev.bottom === bottom ? prev : { top, bottom }));
  }, []);

  // Recompute scroll edge fades when entries change or the viewport resizes.
  useEffect(() => {
    if (!showPreview) {
      setWallFade({ top: false, bottom: false });
      return;
    }
    updateWallFade();
    const el = wallRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(updateWallFade);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [showPreview, entries.length, updateWallFade]);

  // Report the inner wall scroller only while the desktop frame is active, so Back/Forward scroll
  // restoration falls back to the window elsewhere. In a layout effect: the app puts the scroll
  // position back in its own, which runs straight after this one.
  useLayoutEffect(() => {
    onScrollContainerChange?.(framed ? wallRef.current : null);
    return () => onScrollContainerChange?.(null);
  }, [framed, onScrollContainerChange]);

  // Return the poster wall to the top when switching libraries, sorting, or filtering (skip mount so
  // Back-button scroll restoration is preserved).
  const querySig = `${library.id}|${sort}|${animeFilter ?? ''}|${JSON.stringify(filters)}`;
  const prevQuerySigRef = useRef(querySig);
  useEffect(() => {
    if (prevQuerySigRef.current === querySig) return;
    prevQuerySigRef.current = querySig;
    jumped.current = null;
    setSelectAt(null);
    if (framed) {
      if (wallRef.current) wallRef.current.scrollTop = 0;
    } else if (rootRef.current) {
      // The page's own scroll: only back up to the top of the library, never down to it.
      const top = rootRef.current.getBoundingClientRect().top - topInset - 20;
      if (top < 0) window.scrollTo(0, window.scrollY + top);
    }
    updateWallFade();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [querySig, updateWallFade]);

  // Forward vertical wheel/trackpad gestures over the header or preview card to the poster wall so
  // scrolling feels effortless anywhere on the desktop frame, without touching native wall scroll.
  useEffect(() => {
    if (!showPreview) return;
    const root = rootRef.current;
    if (!root) return;
    const onWheel = (e: WheelEvent) => {
      const wall = wallRef.current;
      if (!wall || wall.scrollHeight <= wall.clientHeight + 1) return;
      if (e.deltaY === 0 || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      const target = e.target instanceof Node ? e.target : null;
      if (target && wall.contains(target)) return;
      // Leave scrollable popovers (Filters / Sort) and an overflowing preview body to scroll themselves.
      for (let el = target instanceof Element ? target : target?.parentElement ?? null; el && el !== root; el = el.parentElement) {
        if (el.scrollHeight <= el.clientHeight + 1) continue;
        const oy = window.getComputedStyle(el).overflowY;
        if (oy !== 'auto' && oy !== 'scroll') continue;
        const canScroll = e.deltaY > 0 ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 1;
        if (canScroll) return;
      }
      const delta = e.deltaMode === 1 ? e.deltaY * 28 : e.deltaMode === 2 ? e.deltaY * wall.clientHeight : e.deltaY;
      e.preventDefault();
      wall.scrollTop += delta;
    };
    root.addEventListener('wheel', onWheel, { passive: false });
    return () => root.removeEventListener('wheel', onWheel);
  }, [showPreview]);

  return (
    <div ref={rootRef} className={`relative ${showPreview ? 'xl:flex-1 xl:min-h-0 xl:flex xl:flex-col' : ''}`}>
      <Ambient src={entryArt(selected)} />

      <header className="relative z-20 shrink-0 flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="min-w-0">
          <h1 className="text-[34px] sm:text-[44px] font-bold tracking-[-0.04em] leading-none text-ink">{library.name}</h1>
          <p className="mt-2 text-[15px] text-ink-secondary tabular-nums">{subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {animeFilter && onAnimeFilterChange && (
            <div role="group" aria-label="Show" className="lune-glass inline-flex p-1 rounded-full">
              {(['all', 'series', 'movies'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  aria-pressed={animeFilter === tab}
                  onClick={() => onAnimeFilterChange(tab)}
                  className={`lune-hit h-8 px-3.5 rounded-full text-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50 ${
                    animeFilter === tab ? 'bg-ink text-canvas font-semibold' : 'text-ink-secondary font-medium hover:text-ink'
                  }`}
                >
                  {tab === 'all' ? 'All' : tab === 'series' ? 'Series' : 'Films'}
                </button>
              ))}
            </div>
          )}
          <button type="button" onClick={shuffle} disabled={entries.length === 0} className={BAR_PILL}>
            <Shuffle className="w-4 h-4" aria-hidden="true" />
            Shuffle
          </button>
          <DetailMenu
            open={sortOpen}
            onOpenChange={setSortOpen}
            label="Sort"
            align="end"
            trigger={
              <>
                <ArrowUpDown className="w-4 h-4" aria-hidden="true" />
                <span>
                  <span className="sr-only">Sort: </span>
                  {sortInfo.short}
                </span>
                <ChevronDown className="w-4 h-4 -mr-1 text-ink-secondary" aria-hidden="true" />
              </>
            }
            triggerClassName={`${BAR_PILL} ${sortOpen ? 'bg-tone/10' : ''}`}
          >
            <MenuGroup label="Sort by">
              {SORTS.map((s) => (
                <MenuItem
                  key={s.value}
                  icon={null}
                  checked={sort === s.value}
                  onSelect={() => {
                    onSortChange(s.value);
                    setSortOpen(false);
                  }}
                >
                  {s.label}
                </MenuItem>
              ))}
            </MenuGroup>
            <MenuGroup label="Show as">
              <MenuItem
                icon={<LayoutGrid />}
                checked={viewMode === 'poster'}
                onSelect={() => {
                  onViewModeChange('poster');
                  setSortOpen(false);
                }}
              >
                Posters
              </MenuItem>
              <MenuItem
                icon={<List />}
                checked={viewMode === 'list'}
                onSelect={() => {
                  onViewModeChange('list');
                  setSortOpen(false);
                }}
              >
                List
              </MenuItem>
            </MenuGroup>
          </DetailMenu>
          <DetailMenu
            open={filtersOpen}
            onOpenChange={setFiltersOpen}
            popup="dialog"
            label="Filters"
            align="end"
            panelClassName="sm:w-[360px]"
            trigger={
              <>
                <SlidersHorizontal className="w-4 h-4" aria-hidden="true" />
                Filters
                {sheetCount > 0 && (
                  <span className="min-w-5 h-5 px-1.5 -mr-1 rounded-full bg-ink text-canvas text-[11px] font-bold tabular-nums grid place-items-center">
                    {sheetCount}
                  </span>
                )}
              </>
            }
            triggerClassName={`${BAR_PILL} ${filtersOpen ? 'bg-tone/10' : ''}`}
          >
            <FilterSheet facets={facets} filters={filters} onChange={onFiltersChange} />
          </DetailMenu>
        </div>
      </header>

      <ChipRow
        facets={facets}
        filters={filters}
        onChange={onFiltersChange}
      />

      {loading && entries.length === 0 ? (
        <LibraryWallSkeleton viewMode={viewMode} />
      ) : loadError && entries.length === 0 ? (
        <LoadError title={loadError} onRetry={() => onRetry?.()} />
      ) : entries.length === 0 ? (
        <div className="relative mt-10 py-16 flex flex-col items-center gap-4 text-center">
          <p className="text-[15px] text-ink-secondary max-w-md">{emptyMessage}</p>
          {anyFilter && (
            <button
              type="button"
              onClick={() => onFiltersChange({})}
              className={BAR_PILL}
            >
              Clear filters
            </button>
          )}
        </div>
      ) : (
        <div
          className={`relative transition-opacity ${viewMode === 'list' ? 'mt-5' : 'mt-6'} ${
            showPreview
              ? `xl:flex-1 xl:min-h-0 xl:grid xl:gap-7 2xl:gap-8 ${
                  showLetters
                    ? 'xl:grid-cols-[336px_minmax(0,1fr)_16px] 2xl:grid-cols-[380px_minmax(0,1fr)_16px]'
                    : 'xl:grid-cols-[336px_minmax(0,1fr)] 2xl:grid-cols-[380px_minmax(0,1fr)]'
                }`
              : ''
          } ${refreshing ? 'opacity-60' : ''}`}
          ref={frameRef}
        >
          {showPreview && (
            <div className="hidden xl:flex flex-col min-h-0 h-full">
              <LibraryPreview
                entry={selected}
                onOpen={openEntry}
                onOpenSimilar={(e) => openEntry(e, selected)}
                onPlay={(item) => {
                  leftOn.set(historyEntryId(), entryKey(selected));
                  onPlay(item);
                }}
              />
            </div>
          )}
          {/* Before the titles, so the keyboard reaches the letters without passing through them all. */}
          {showLetters && stripBox.height > 0 && (
            <div
              className={
                framed
                  ? 'order-last self-center w-7 -ml-4'
                  : 'absolute z-10 inset-y-0 -right-4 sm:-right-5 lg:-right-10 w-7 pointer-events-none'
              }
            >
              <LetterStrip
                letters={strip}
                counts={letterCounts}
                current={letter}
                height={stripBox.height}
                onJump={jumpToLetter}
                onLeave={leaveLetters}
                className={framed ? '' : '!sticky pointer-events-auto'}
                style={framed ? undefined : { top: stripBox.top }}
              />
            </div>
          )}
          <div
            ref={attachWall}
            onScroll={updateWallFade}
            data-fade-top={(framed && wallFade.top) || undefined}
            data-fade-bottom={(framed && wallFade.bottom) || undefined}
            className={
              showPreview
                ? 'lune-wall-scroll min-w-0 xl:h-full xl:overflow-y-auto xl:overscroll-contain xl:-mt-2.5 xl:pt-2.5 xl:-mx-3 xl:px-3 xl:pb-8'
                : 'min-w-0'
            }
          >
            <LibraryWall
              ref={wall}
              count={entries.length}
              mode={viewMode}
              scroller={scroller}
              topInset={topInset}
              onVisible={onVisible}
              className={showLetters && !framed ? 'mr-3 lg:mr-0' : ''}
              renderEntry={(i) => {
                const e = entries[i];
                if (!e) return viewMode === 'list' ? <RowPlaceholder /> : <PosterPlaceholder />;
                const key = entryKey(e);
                const onPreview = () => preview(key);
                if (viewMode === 'list')
                  return (
                    <div className={`h-[92px] ${i < entries.length - 1 ? 'lune-row-rule' : ''}`}>
                      {e.type === 'series' ? (
                        <SeriesListRow series={e.series} onSelect={() => openEntry(e)} onPreview={onPreview} />
                      ) : (
                        <MediaListRow item={e.item} onSelect={() => openEntry(e)} onPreview={onPreview} />
                      )}
                    </div>
                  );
                const isSel = showPreview && e === selected;
                return e.type === 'series' ? (
                  <SeriesCard wall series={e.series} onSelect={() => openEntry(e)} onPreview={onPreview} selected={isSel} />
                ) : (
                  <MediaCard wall item={e.item} onSelect={() => openEntry(e)} onPreview={onPreview} selected={isSel} />
                );
              }}
            />
          </div>
          {pagesFailed && (
            <div
              role="alert"
              className={`fixed z-30 inset-x-4 bottom-[calc(6.25rem+env(safe-area-inset-bottom))] md:bottom-8 flex justify-center pointer-events-none`}
            >
              <div className="lune-glass pointer-events-auto flex items-center gap-3 rounded-full pl-5 pr-2 py-2 text-sm text-ink">
                Couldn’t load more titles
                <button type="button" onClick={onRetryPages} className={`${chip(true)} !h-9`}>
                  Try again
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** A title whose page is still on its way. */
function PosterPlaceholder() {
  return (
    <div aria-hidden="true" className="motion-safe:animate-pulse">
      <div className="aspect-[2/3] rounded-2xl bg-tone/[0.07]" />
      <div className="mt-3 h-3.5 w-3/4 rounded-full bg-tone/[0.08]" />
      <div className="mt-2 h-3 w-1/3 rounded-full bg-tone/[0.06]" />
    </div>
  );
}

function RowPlaceholder() {
  return (
    <div aria-hidden="true" className="h-[92px] px-2.5 flex items-center gap-4 motion-safe:animate-pulse">
      <div className="w-12 h-[72px] shrink-0 rounded-[10px] bg-tone/[0.07]" />
      <div className="flex-1 space-y-2.5">
        <div className="h-3.5 w-48 max-w-[60%] rounded-full bg-tone/[0.08]" />
        <div className="h-3 w-32 max-w-[40%] rounded-full bg-tone/[0.06]" />
      </div>
    </div>
  );
}

/** Unwatched and Favorites, any sheet filters that are on (tap to clear), then one-tap genres. */
function ChipRow({
  facets,
  filters,
  onChange,
}: {
  facets: LibraryFacets | null;
  filters: LibraryFilters;
  onChange: (next: LibraryFilters) => void;
}) {
  const genres = facets?.genres ?? [];
  const { enabled, available } = useContext(RatingSourcesContext);
  const scoreLabel = minRatingOptions(primaryRatingSource(enabled, available)).find(
    (o) => Number(o.value) === filters.min_rating,
  )?.label;

  const active: { key: string; label: string; clear: LibraryFilters }[] = [];
  if (filters.decade) active.push({ key: 'd', label: `${filters.decade}s`, clear: { ...filters, decade: undefined } });
  if (filters.year) active.push({ key: 'y', label: String(filters.year), clear: { ...filters, year: undefined } });
  if (filters.content_rating)
    active.push({ key: 'cr', label: filters.content_rating, clear: { ...filters, content_rating: undefined } });
  if (filters.min_rating)
    active.push({ key: 'mr', label: scoreLabel ?? `${filters.min_rating}+`, clear: { ...filters, min_rating: undefined } });
  if (filters.watched === 'watched')
    active.push({ key: 'w', label: 'Watched', clear: { ...filters, watched: undefined } });
  if (filters.resolution) active.push({ key: 'r', label: '4K', clear: { ...filters, resolution: undefined } });
  if (filters.hdr) active.push({ key: 'h', label: 'HDR', clear: { ...filters, hdr: undefined } });
  if (filters.dual_audio) active.push({ key: 'da', label: 'Dual audio', clear: { ...filters, dual_audio: undefined } });

  return (
    <div className="relative z-10 shrink-0 mt-5 -mx-4 sm:-mx-6 lg:mx-0">
      <div
        role="toolbar"
        aria-label="Quick filters"
        className="lune-chip-row no-scrollbar flex items-center gap-2 overflow-x-auto px-4 sm:px-6 lg:px-0 py-1"
      >
        <button
          type="button"
          aria-pressed={filters.watched === 'unwatched'}
          onClick={() => onChange({ ...filters, watched: filters.watched === 'unwatched' ? undefined : 'unwatched' })}
          className={chip(filters.watched === 'unwatched')}
        >
          Unwatched
        </button>
        <button
          type="button"
          aria-pressed={Boolean(filters.favorite)}
          onClick={() => onChange({ ...filters, favorite: filters.favorite ? undefined : true })}
          className={chip(Boolean(filters.favorite))}
        >
          <Heart className={`w-3.5 h-3.5 ${filters.favorite ? 'fill-current' : ''}`} aria-hidden="true" />
          Favourites
        </button>
        {active.map((a) => (
          <button
            key={a.key}
            type="button"
            onClick={() => onChange(a.clear)}
            aria-label={`Remove filter: ${a.label}`}
            className={`${chip(true)} pr-3`}
          >
            {a.label}
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        ))}
        {genres.length > 0 && <span aria-hidden="true" className="w-px h-5 mx-1 shrink-0 bg-tone/15" />}
        {genres.length > 0 && (
          <>
            <button type="button" aria-pressed={!filters.genre} onClick={() => onChange({ ...filters, genre: undefined })} className={chip(!filters.genre)}>
              All
            </button>
            {genres.map((g) => (
              <button
                key={g}
                type="button"
                aria-pressed={filters.genre === g}
                onClick={() => onChange({ ...filters, genre: filters.genre === g ? undefined : g })}
                className={chip(filters.genre === g)}
              >
                {g}
              </button>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

/** The rest of the filters, as chips in one sheet: watched state, decade, age rating, score, picture and sound. */
function FilterSheet({
  facets,
  filters,
  onChange,
}: {
  facets: LibraryFacets | null;
  filters: LibraryFilters;
  onChange: (next: LibraryFilters) => void;
}) {
  const { enabled, available } = useContext(RatingSourcesContext);
  const scores = minRatingOptions(primaryRatingSource(enabled, available));
  const decades = decadesOf(facets?.years ?? []);
  const ratings = facets?.content_ratings ?? [];
  const count = countSheetFilters(filters) + (filters.genre ? 1 : 0) + (filters.watched === 'unwatched' ? 1 : 0);

  const small = (on: boolean) => `${chip(on)} !h-8 !px-3.5`;

  return (
    <div className="p-2.5 flex flex-col gap-4">
      <FilterGroup label="Watched">
        {([
          [undefined, 'Any'],
          ['unwatched', 'Unwatched'],
          ['watched', 'Watched'],
        ] as const).map(([v, label]) => (
          <button
            key={label}
            type="button"
            aria-pressed={filters.watched === v}
            onClick={() => onChange({ ...filters, watched: v })}
            className={small(filters.watched === v)}
          >
            {label}
          </button>
        ))}
      </FilterGroup>
      {decades.length > 1 && (
        <FilterGroup label="Decade">
          {decades.map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={filters.decade === d}
              onClick={() => onChange({ ...filters, decade: filters.decade === d ? undefined : d, year: undefined })}
              className={small(filters.decade === d)}
            >
              {d}s
            </button>
          ))}
        </FilterGroup>
      )}
      {ratings.length > 0 && (
        <FilterGroup label="Age rating">
          {ratings.map((r) => (
            <button
              key={r}
              type="button"
              aria-pressed={filters.content_rating === r}
              onClick={() => onChange({ ...filters, content_rating: filters.content_rating === r ? undefined : r })}
              className={small(filters.content_rating === r)}
            >
              {r}
            </button>
          ))}
        </FilterGroup>
      )}
      <FilterGroup label="Score">
        {scores.map((o) => {
          const on = filters.min_rating === Number(o.value);
          return (
            <button
              key={o.value}
              type="button"
              aria-pressed={on}
              onClick={() => onChange({ ...filters, min_rating: on ? undefined : Number(o.value) })}
              className={small(on)}
            >
              {o.label}
            </button>
          );
        })}
      </FilterGroup>
      {(facets?.has_4k || facets?.has_hdr || facets?.has_dual_audio) && (
        <FilterGroup label="Picture and sound">
          {facets?.has_4k && (
            <button
              type="button"
              aria-pressed={filters.resolution === '4k'}
              onClick={() => onChange({ ...filters, resolution: filters.resolution === '4k' ? undefined : '4k' })}
              className={small(filters.resolution === '4k')}
            >
              4K
            </button>
          )}
          {facets?.has_hdr && (
            <button
              type="button"
              aria-pressed={Boolean(filters.hdr)}
              onClick={() => onChange({ ...filters, hdr: filters.hdr ? undefined : true })}
              className={small(Boolean(filters.hdr))}
            >
              HDR
            </button>
          )}
          {facets?.has_dual_audio && (
            <button
              type="button"
              aria-pressed={Boolean(filters.dual_audio)}
              onClick={() => onChange({ ...filters, dual_audio: filters.dual_audio ? undefined : true })}
              className={small(Boolean(filters.dual_audio))}
            >
              Dual audio
            </button>
          )}
        </FilterGroup>
      )}
      {count > 0 && (
        <button
          type="button"
          onClick={() => onChange({ favorite: filters.favorite })}
          className="lune-hit self-start inline-flex items-center gap-1.5 h-8 px-3 -ml-1 rounded-full text-sm font-medium text-ink-secondary hover:text-ink hover:bg-tone/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50"
        >
          <X className="w-4 h-4" aria-hidden="true" />
          Clear all filters
        </button>
      )}
    </div>
  );
}

function FilterGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label}>
      <div className="px-1 pb-2 text-[13px] font-medium text-ink-secondary">{label}</div>
      <div className="flex flex-wrap gap-1.5">{children}</div>
    </div>
  );
}
