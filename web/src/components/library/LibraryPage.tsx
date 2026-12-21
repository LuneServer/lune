import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowUpDown,
  Check,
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
import { minRatingOptions, primaryRatingSource, RatingSourcesContext } from '../../lib/ratingSources';
import { MediaCard } from '../MediaCard';
import { SeriesCard } from '../SeriesCard';
import { MediaListRow, SeriesListRow } from '../MediaListRow';
import { Ambient } from '../detail/Ambient';
import { DetailMenu, MenuGroup, MenuItem } from '../detail/DetailMenu';
import { BAR_PILL } from '../detail/DetailTabs';
import { LibraryPreview, entryArt, entryKey, type LibraryEntry } from './LibraryPreview';
import { LibraryWallSkeleton } from '../LoadingSkeleton';

type ViewMode = 'poster' | 'list';
type AnimeFilter = 'all' | 'series' | 'movies';

const SORTS: { value: SortOption; label: string; short: string }[] = [
  { value: 'title', label: 'Title (A–Z)', short: 'A–Z' },
  { value: 'recent', label: 'Recently added', short: 'Recently added' },
  { value: 'year', label: 'Release year', short: 'Release year' },
  { value: 'rating', label: 'Highest rated', short: 'Highest rated' },
];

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
 * row; the less used filters sit in one Filters sheet. Phones and tablets get the wall alone.
 */
export function LibraryPage({
  library,
  subtitle,
  series,
  items,
  facets,
  filters,
  onFiltersChange,
  sort,
  onSortChange,
  viewMode,
  onViewModeChange,
  favoritesOnly,
  onFavoritesOnlyChange,
  animeFilter,
  onAnimeFilterChange,
  emptyMessage,
  onOpenItem,
  onOpenSeries,
  onPlay,
  onScrollContainerChange,
  footer,
  loading = false,
  refreshing = false,
  loadError,
  onRetry,
}: {
  library: Library;
  subtitle: string;
  series: SeriesSummary[];
  items: MediaItemSummary[];
  facets: LibraryFacets | null;
  filters: LibraryFilters;
  onFiltersChange: (next: LibraryFilters) => void;
  sort: SortOption;
  onSortChange: (next: SortOption) => void;
  viewMode: ViewMode;
  onViewModeChange: (next: ViewMode) => void;
  favoritesOnly: boolean;
  onFavoritesOnlyChange: (next: boolean) => void;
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
  /** Paging footer (load-more sentinel). */
  footer?: ReactNode;
  /** True while the library's initial data has not loaded yet (suppresses the empty state). */
  loading?: boolean;
  /** True while a new filter/sort is fetching and the previous wall stays on screen dimmed. */
  refreshing?: boolean;
  /** Shown instead of the empty state when fetching the library failed. */
  loadError?: string;
  /** Re-attempts loading the library after a fetch error. */
  onRetry?: () => void;
}) {
  const entries = useMemo<LibraryEntry[]>(
    () => [
      ...series.map((s) => ({ type: 'series' as const, series: s })),
      ...items.map((i) => ({ type: 'item' as const, item: i })),
    ],
    [series, items],
  );

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const selected = entries.find((e) => entryKey(e) === selectedKey) ?? entries[0] ?? null;
  const hoverTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);

  // Pointer: a short pause first so sweeping across the wall doesn't strobe the preview. Focus: at once.
  function preview(key: string, now = false) {
    window.clearTimeout(hoverTimer.current);
    if (now) setSelectedKey(key);
    else hoverTimer.current = window.setTimeout(() => setSelectedKey(key), 110);
  }

  const [sortOpen, setSortOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);

  function openEntry(e: LibraryEntry) {
    if (e.type === 'item') onOpenItem(e.item);
    else onOpenSeries(e.series);
  }

  function shuffle() {
    if (entries.length === 0) return;
    const pool = entries.length > 1 ? entries.filter((e) => e !== selected) : entries;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    // With the preview beside the wall, show it there; without one, go straight to the title.
    if (window.matchMedia('(min-width: 1280px)').matches && viewMode === 'poster') {
      const key = entryKey(pick);
      setSelectedKey(key);
      const el = document.querySelector<HTMLElement>(`[data-entry="${CSS.escape(key)}"]`);
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      el?.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
    } else {
      openEntry(pick);
    }
  }

  const sortInfo = SORTS.find((s) => s.value === sort) ?? SORTS[0];
  const sheetCount = countSheetFilters(filters);
  const anyFilter = sheetCount > 0 || Boolean(filters.genre) || filters.watched === 'unwatched' || favoritesOnly;
  const showPreview = viewMode === 'poster' && selected !== null;

  const rootRef = useRef<HTMLDivElement>(null);
  const wallRef = useRef<HTMLDivElement>(null);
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

  // Report the inner wall scroller only while the desktop (xl+) frame is active so pagination
  // observers and Back/Forward scroll restoration fall back to the window on narrower viewports.
  useEffect(() => {
    if (!onScrollContainerChange) return;
    const mq = window.matchMedia('(min-width: 1280px)');
    const sync = () => onScrollContainerChange(showPreview && mq.matches ? wallRef.current : null);
    sync();
    mq.addEventListener('change', sync);
    return () => {
      mq.removeEventListener('change', sync);
      onScrollContainerChange(null);
    };
  }, [showPreview, onScrollContainerChange]);

  // Return the poster wall to the top when switching libraries, sorting, or filtering (skip mount so
  // Back-button scroll restoration is preserved).
  const querySig = `${library.id}|${sort}|${favoritesOnly}|${animeFilter ?? ''}|${JSON.stringify(filters)}`;
  const prevQuerySigRef = useRef(querySig);
  useEffect(() => {
    if (prevQuerySigRef.current === querySig) return;
    prevQuerySigRef.current = querySig;
    if (wallRef.current) wallRef.current.scrollTop = 0;
    updateWallFade();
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
                  trailing={sort === s.value ? <Check className="w-4 h-4 text-ink" /> : undefined}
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
                trailing={viewMode === 'poster' ? <Check className="w-4 h-4 text-ink" /> : undefined}
                onSelect={() => {
                  onViewModeChange('poster');
                  setSortOpen(false);
                }}
              >
                Posters
              </MenuItem>
              <MenuItem
                icon={<List />}
                trailing={viewMode === 'list' ? <Check className="w-4 h-4 text-ink" /> : undefined}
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
        favoritesOnly={favoritesOnly}
        onFavoritesOnlyChange={onFavoritesOnlyChange}
      />

      {loading && entries.length === 0 ? (
        <LibraryWallSkeleton viewMode={viewMode} />
      ) : loadError && entries.length === 0 ? (
        <div role="alert" className="relative mt-10 py-16 flex flex-col items-center gap-3 text-center">
          <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink">{loadError}</h2>
          <p className="text-[15px] text-ink-secondary max-w-md">
            Something went wrong while fetching this library.
          </p>
          {onRetry && (
            <button type="button" onClick={onRetry} className={`${BAR_PILL} mt-2`}>
              Try again
            </button>
          )}
        </div>
      ) : entries.length === 0 ? (
        <div className="relative mt-10 py-16 flex flex-col items-center gap-4 text-center">
          <p className="text-[15px] text-ink-secondary max-w-md">{emptyMessage}</p>
          {anyFilter && (
            <button
              type="button"
              onClick={() => {
                onFiltersChange({});
                onFavoritesOnlyChange(false);
              }}
              className={BAR_PILL}
            >
              Clear filters
            </button>
          )}
        </div>
      ) : viewMode === 'list' ? (
        <div className={`relative mt-5 flex flex-col transition-opacity ${refreshing ? 'opacity-60' : ''}`}>
          {series.map((s) => (
            <SeriesListRow
              key={`${s.library_id}:${s.title}`}
              series={s}
              onSelect={onOpenSeries}
              onPreview={() => preview(entryKey({ type: 'series', series: s }))}
            />
          ))}
          {items.map((item) => (
            <MediaListRow
              key={item.id}
              item={item}
              onSelect={onOpenItem}
              onPreview={() => preview(entryKey({ type: 'item', item }))}
            />
          ))}
          {footer}
        </div>
      ) : (
        <div
          className={`relative mt-6 xl:flex-1 xl:min-h-0 xl:grid xl:grid-cols-[minmax(340px,400px)_minmax(0,1fr)] 2xl:grid-cols-[440px_minmax(0,1fr)] xl:gap-8 transition-opacity ${
            refreshing ? 'opacity-60' : ''
          }`}
        >
          {showPreview && (
            <div className="hidden xl:flex flex-col min-h-0 h-full">
              <LibraryPreview entry={selected} onOpen={openEntry} onPlay={onPlay} />
            </div>
          )}
          <div
            ref={wallRef}
            onScroll={updateWallFade}
            data-fade-top={wallFade.top || undefined}
            data-fade-bottom={wallFade.bottom || undefined}
            className="lune-wall-scroll min-w-0 xl:h-full xl:overflow-y-auto xl:overscroll-contain xl:-mt-2.5 xl:pt-2.5 xl:-mx-3 xl:px-3 xl:pb-8"
          >
            <div className="lune-wall">
              {entries.map((e) => {
                const key = entryKey(e);
                const isSel = showPreview && selected !== null && entryKey(selected) === key;
                return (
                  <div key={key} data-entry={key} className="min-w-0">
                    {e.type === 'series' ? (
                      <SeriesCard
                        series={e.series}
                        onSelect={onOpenSeries}
                        onPreview={() => preview(key)}
                        selected={isSel}
                      />
                    ) : (
                      <MediaCard
                        item={e.item}
                        onSelect={onOpenItem}
                        onPreview={() => preview(key)}
                        selected={isSel}
                      />
                    )}
                  </div>
                );
              })}
            </div>
            {footer}
          </div>
        </div>
      )}
    </div>
  );
}

/** Unwatched and Favorites, any sheet filters that are on (tap to clear), then one-tap genres. */
function ChipRow({
  facets,
  filters,
  onChange,
  favoritesOnly,
  onFavoritesOnlyChange,
}: {
  facets: LibraryFacets | null;
  filters: LibraryFilters;
  onChange: (next: LibraryFilters) => void;
  favoritesOnly: boolean;
  onFavoritesOnlyChange: (next: boolean) => void;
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
          aria-pressed={favoritesOnly}
          onClick={() => onFavoritesOnlyChange(!favoritesOnly)}
          className={chip(favoritesOnly)}
        >
          <Heart className={`w-3.5 h-3.5 ${favoritesOnly ? 'fill-current' : ''}`} aria-hidden="true" />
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
          onClick={() => onChange({})}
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
