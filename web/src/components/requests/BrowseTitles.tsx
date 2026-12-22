import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowUpDown, ChevronDown, CircleCheck, LayoutGrid, List, Loader2, Plus, Search, SlidersHorizontal, X } from 'lucide-react';
import type { DiscoverItem, DiscoverSort, RatingSource } from '../../lib/api';
import { tmdbSrcSet } from '../../lib/artworkUrl';
import { minRatingOptions } from '../../lib/ratingSources';
import {
  discoverStatus,
  genresForTab,
  mediaTypeLabel,
  NO_FILTERS,
  type Availability,
  type BrowseFilters,
  type DiscoverTab,
} from '../../lib/requestStatus';
import { DetailMenu, MenuGroup, MenuItem, useIsPhone } from '../detail/DetailMenu';
import { FadeInImg } from '../FadeInImg';
import { tintFrom } from '../HoverAmbient';
import { LoadError } from '../library/GridPage';
import { LuneMark } from '../LuneMark';
import { PosterRatingBadge, RatingBadges } from '../RatingBadges';
import { ListEmpty, TONAL_BUTTON, ToneDot } from './parts';
import type { Browse } from './useBrowse';

const TABS: { id: DiscoverTab; label: string }[] = [
  { id: 'trending', label: 'Trending' },
  { id: 'movies', label: 'Movies' },
  { id: 'tv', label: 'TV shows' },
  { id: 'anime', label: 'Anime' },
];

const SORTS: { value: DiscoverSort; label: string; short: string }[] = [
  { value: 'popularity', label: 'Most popular', short: 'Popular' },
  { value: 'rating', label: 'Top rated', short: 'Top rated' },
  { value: 'newest', label: 'Newest', short: 'Newest' },
  { value: 'upcoming', label: 'Upcoming', short: 'Upcoming' },
];

const AVAILABILITY: { value: Availability; label: string; short: string }[] = [
  { value: 'all', label: 'Everything', short: '' },
  { value: 'requestable', label: 'Hide what we have', short: 'Hiding what we have' },
  { value: 'available', label: 'Only what we have', short: 'Only what we have' },
];

const LANGUAGES: { code: string; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ko', label: 'Korean' },
  { code: 'fr', label: 'French' },
  { code: 'es', label: 'Spanish' },
  { code: 'de', label: 'German' },
  { code: 'zh', label: 'Chinese' },
  { code: 'it', label: 'Italian' },
];

const YEARS: number[] = Array.from(
  { length: new Date().getFullYear() + 1 - 1970 + 1 },
  (_, i) => new Date().getFullYear() + 1 - i,
);

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55';
const TOOL_PILL = `lune-glass inline-flex items-center gap-2 h-11 px-4 rounded-full text-sm font-semibold text-ink hover:bg-tone/10 transition-colors cursor-pointer ${FOCUS}`;
const FIELD = `w-full rounded-[10px] bg-tone/[0.06] border border-tone/[0.12] px-2.5 text-base sm:text-[13px] tabular-nums text-ink focus:border-tone/40 ${FOCUS}`;

/** "2024", "2020–2029", "Since March 2024", "Until 2019": a release filter in a chip. */
function releaseLabel({ year, dateFrom, dateTo }: BrowseFilters): string {
  const fmt = (iso: string, edge: string) => {
    if (iso.endsWith(edge)) return iso.slice(0, 4);
    const d = new Date(`${iso}T00:00:00`);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
  };
  if (dateFrom && dateTo) {
    const a = fmt(dateFrom, '-01-01');
    const b = fmt(dateTo, '-12-31');
    return a === b ? a : `${a}–${b}`;
  }
  if (dateFrom) return `Since ${fmt(dateFrom, '-01-01')}`;
  if (dateTo) return `Until ${fmt(dateTo, '-12-31')}`;
  return year > 0 ? String(year) : '';
}

function releasePresets(): { label: string; from: string; to: string }[] {
  const now = new Date();
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const y = now.getFullYear();
  return [
    { label: 'Last 90 days', from: iso(new Date(y, now.getMonth(), now.getDate() - 90)), to: iso(now) },
    { label: String(y), from: `${y}-01-01`, to: `${y}-12-31` },
    { label: '2020s', from: '2020-01-01', to: '2029-12-31' },
    { label: '2010s', from: '2010-01-01', to: '2019-12-31' },
  ];
}

export function canOpenDiscover(item: DiscoverItem): boolean {
  return item.in_library && Boolean(item.media_type === 'tv' ? item.library_id && item.library_series_title : item.library_item_id);
}

type ViewMode = 'poster' | 'list';

interface Props {
  browse: Browse;
  isAdmin: boolean;
  ratingSource: RatingSource;
  onOpen: (item: DiscoverItem) => void;
  onRequest: (item: DiscoverItem) => void;
}

export function BrowseTitles({ browse, isAdmin, ratingSource, onOpen, onRequest }: Props) {
  const phone = useIsPhone();
  const [viewMode, setViewModeState] = useState<ViewMode>(() => {
    try {
      return localStorage.getItem('lune_view_mode') === 'list' ? 'list' : 'poster';
    } catch {
      return 'poster';
    }
  });
  const setViewMode = (mode: ViewMode) => {
    setViewModeState(mode);
    try {
      localStorage.setItem('lune_view_mode', mode);
    } catch {
      // Not remembered; it still applies now.
    }
  };
  const searching = browse.query !== '';

  const filterMenu = (
    <FilterMenu browse={browse} ratingSource={ratingSource} phone={phone} viewMode={viewMode} onViewMode={setViewMode} />
  );

  return (
    <div>
      <div className="relative z-20 flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:w-auto sm:flex-1 sm:min-w-[220px] sm:max-w-[360px]">
          <Search className="w-4 h-4 text-ink-secondary pointer-events-none absolute left-4 top-1/2 -translate-y-1/2" aria-hidden="true" />
          <input
            type="search"
            enterKeyHint="search"
            value={browse.search}
            onChange={(e) => browse.setSearch(e.target.value)}
            placeholder="Search for something to add"
            aria-label="Search for something to add"
            className={`w-full h-11 rounded-full bg-tone/[0.08] border border-tone/[0.12] pl-11 pr-14 sm:pr-4 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:border-tone/40 [&::-webkit-search-cancel-button]:hidden sm:[&::-webkit-search-cancel-button]:block ${FOCUS}`}
          />
          {phone && <div className="absolute right-1 top-1/2 -translate-y-1/2">{filterMenu}</div>}
        </div>

        {phone ? (
          <div
            role="group"
            aria-label="What to browse"
            className="w-[calc(100%+2rem)] -mx-4 px-4 py-0.5 flex gap-2 overflow-x-auto no-scrollbar"
          >
            {TABS.map((t) => {
              const on = !searching && browse.tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => browse.setTab(t.id)}
                  className={`h-10 px-4 shrink-0 rounded-full text-sm whitespace-nowrap transition-colors cursor-pointer lune-hit ${FOCUS} ${
                    on ? 'bg-ink text-canvas font-semibold' : 'bg-tone/[0.08] text-ink/85 font-medium'
                  }`}
                >
                  {t.label}
                </button>
              );
            })}
          </div>
        ) : (
          <>
            <div className="order-last basis-full xl:order-none xl:basis-auto">
              <div role="group" aria-label="What to browse" className="lune-glass inline-flex p-1 rounded-full">
                {TABS.map((t) => {
                  const on = !searching && browse.tab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() => browse.setTab(t.id)}
                      className={`h-8 px-3.5 rounded-full text-sm whitespace-nowrap transition-colors cursor-pointer lune-hit ${FOCUS} ${
                        on ? 'bg-tone/[0.16] text-ink font-semibold' : 'text-ink-secondary font-medium hover:text-ink'
                      }`}
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="ml-auto flex items-center gap-3">
              {!searching && <SortMenu browse={browse} viewMode={viewMode} onViewMode={setViewMode} />}
              {filterMenu}
            </div>
          </>
        )}
      </div>

      <ActiveFilters browse={browse} ratingSource={ratingSource} phone={phone} />

      <div className="mt-[18px] sm:mt-[26px]">
        <Results browse={browse} viewMode={viewMode} isAdmin={isAdmin} onOpen={onOpen} onRequest={onRequest} />
      </div>
    </div>
  );
}

function SortMenu({ browse, viewMode, onViewMode }: { browse: Browse; viewMode: ViewMode; onViewMode: (m: ViewMode) => void }) {
  const [open, setOpen] = useState(false);
  const { sort } = browse.filters;
  return (
    <DetailMenu
      open={open}
      onOpenChange={setOpen}
      label="Sort"
      align="end"
      trigger={
        <>
          <ArrowUpDown className="w-4 h-4" aria-hidden="true" />
          <span>
            <span className="sr-only">Sort: </span>
            {(SORTS.find((s) => s.value === sort) ?? SORTS[0]).short}
          </span>
          <ChevronDown className="w-4 h-4 -mr-1 text-ink-secondary" aria-hidden="true" />
        </>
      }
      triggerClassName={`${TOOL_PILL} ${open ? 'bg-tone/12' : ''}`}
    >
      <MenuGroup label="Sort by">
        {SORTS.map((s) => (
          <MenuItem
            key={s.value}
            icon={null}
            checked={sort === s.value}
            onSelect={() => {
              browse.setFilters({ sort: s.value });
              setOpen(false);
            }}
          >
            {s.label}
          </MenuItem>
        ))}
      </MenuGroup>
      <MenuGroup label="Show as">
        {(['poster', 'list'] as const).map((mode) => (
          <MenuItem
            key={mode}
            icon={mode === 'poster' ? <LayoutGrid /> : <List />}
            checked={viewMode === mode}
            onSelect={() => {
              onViewMode(mode);
              setOpen(false);
            }}
          >
            {mode === 'poster' ? 'Posters' : 'List'}
          </MenuItem>
        ))}
      </MenuGroup>
    </DetailMenu>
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

function Choice({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`h-9 sm:h-8 px-3.5 rounded-full border text-sm whitespace-nowrap transition-colors cursor-pointer ${FOCUS} ${
        on
          ? 'bg-ink border-transparent text-canvas font-semibold'
          : 'bg-tone/[0.06] border-tone/[0.08] text-ink/85 font-medium hover:bg-tone/[0.12] hover:text-ink'
      }`}
    >
      {children}
    </button>
  );
}

function FilterMenu({
  browse,
  ratingSource,
  phone,
  viewMode,
  onViewMode,
}: {
  browse: Browse;
  ratingSource: RatingSource;
  phone: boolean;
  viewMode: ViewMode;
  onViewMode: (m: ViewMode) => void;
}) {
  const [open, setOpen] = useState(false);
  const f = browse.filters;
  const searching = browse.query !== '';
  const ratings = useMemo(() => minRatingOptions(ratingSource), [ratingSource]);
  const presets = useMemo(releasePresets, []);
  const count =
    (f.availability !== 'all' ? 1 : 0) +
    (searching
      ? 0
      : [f.genre, f.minRating, releaseLabel(f), browse.tab !== 'anime' && f.language, phone && f.sort !== 'popularity'].filter(Boolean)
          .length);
  const setDates = (dateFrom: string, dateTo: string) =>
    browse.setFilters({ dateFrom, dateTo, ...(dateFrom || dateTo ? { year: 0 } : {}) });

  return (
    <DetailMenu
      open={open}
      onOpenChange={setOpen}
      popup="dialog"
      label="Filters"
      align="end"
      solid
      panelClassName="sm:w-[400px]"
      trigger={
        phone ? (
          <>
            <SlidersHorizontal className="w-4 h-4" aria-hidden="true" />
            <span className="sr-only">{count > 0 ? `Filters, ${count} on` : 'Filters'}</span>
            {count > 0 && <span aria-hidden="true" className="absolute top-0 right-0 w-2.5 h-2.5 rounded-full bg-ink ring-2 ring-canvas" />}
          </>
        ) : (
          <>
            <SlidersHorizontal className="w-4 h-4" aria-hidden="true" />
            Filters
            {count > 0 && (
              <span className="min-w-5 h-5 px-1.5 -mr-1 rounded-full bg-ink text-canvas text-xs font-bold tabular-nums grid place-items-center">
                {count}
              </span>
            )}
          </>
        )
      }
      triggerClassName={
        phone
          ? `relative w-9 h-9 grid place-items-center rounded-full bg-tone/10 text-ink cursor-pointer lune-hit ${FOCUS}`
          : `${TOOL_PILL} ${open ? 'bg-tone/12' : ''}`
      }
    >
      <div className="p-2.5 flex flex-col gap-5">
        {phone && (
          <>
            {!searching && (
              <FilterGroup label="Sort by">
                {SORTS.map((s) => (
                  <Choice key={s.value} on={f.sort === s.value} onClick={() => browse.setFilters({ sort: s.value })}>
                    {s.label}
                  </Choice>
                ))}
              </FilterGroup>
            )}
            <FilterGroup label="Show as">
              <Choice on={viewMode === 'poster'} onClick={() => onViewMode('poster')}>
                Posters
              </Choice>
              <Choice on={viewMode === 'list'} onClick={() => onViewMode('list')}>
                List
              </Choice>
            </FilterGroup>
          </>
        )}

        <FilterGroup label="Your library">
          {AVAILABILITY.map((a) => (
            <Choice key={a.value} on={f.availability === a.value} onClick={() => browse.setFilters({ availability: a.value })}>
              {a.label}
            </Choice>
          ))}
        </FilterGroup>

        {!searching && (
          <>
            <FilterGroup label="Genre">
              {genresForTab(browse.tab).map((g) => (
                <Choice key={g.id} on={f.genre === g.id} onClick={() => browse.setFilters({ genre: f.genre === g.id ? 0 : g.id })}>
                  {g.name}
                </Choice>
              ))}
            </FilterGroup>

            <FilterGroup label="Score">
              {ratings.map((o) => {
                const value = Number(o.value);
                return (
                  <Choice
                    key={o.value}
                    on={f.minRating === value}
                    onClick={() => browse.setFilters({ minRating: f.minRating === value ? 0 : value })}
                  >
                    {o.label}
                  </Choice>
                );
              })}
            </FilterGroup>

            <FilterGroup label="Release">
              {presets.map((p) => {
                const on = f.dateFrom === p.from && f.dateTo === p.to;
                return (
                  <Choice key={p.label} on={on} onClick={() => (on ? setDates('', '') : setDates(p.from, p.to))}>
                    {p.label}
                  </Choice>
                );
              })}
              <div className="w-full pt-1.5 grid grid-cols-1 min-[360px]:grid-cols-2 gap-2">
                <label className="block min-w-0">
                  <span className="block text-xs text-ink-secondary mb-1">From</span>
                  <input
                    type="date"
                    value={f.dateFrom}
                    max={f.dateTo || undefined}
                    onChange={(e) => setDates(e.target.value, f.dateTo)}
                    className={`date-field h-9 ${FIELD}`}
                  />
                </label>
                <label className="block min-w-0">
                  <span className="block text-xs text-ink-secondary mb-1">To</span>
                  <input
                    type="date"
                    value={f.dateTo}
                    min={f.dateFrom || undefined}
                    onChange={(e) => setDates(f.dateFrom, e.target.value)}
                    className={`date-field h-9 ${FIELD}`}
                  />
                </label>
                <label className="block min-[360px]:col-span-2">
                  <span className="block text-xs text-ink-secondary mb-1">Or one year</span>
                  <select
                    value={f.year || ''}
                    onChange={(e) =>
                      browse.setFilters({ year: Number(e.target.value) || 0, ...(e.target.value ? { dateFrom: '', dateTo: '' } : {}) })
                    }
                    className={`h-9 cursor-pointer ${FIELD}`}
                  >
                    <option value="">Any year</option>
                    {YEARS.map((y) => (
                      <option key={y} value={y}>
                        {y}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </FilterGroup>

            {browse.tab !== 'anime' && (
              <FilterGroup label="Language">
                {LANGUAGES.map((l) => (
                  <Choice
                    key={l.code}
                    on={f.language === l.code}
                    onClick={() => browse.setFilters({ language: f.language === l.code ? '' : l.code })}
                  >
                    {l.label}
                  </Choice>
                ))}
              </FilterGroup>
            )}
          </>
        )}

        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            aria-disabled={count === 0 || undefined}
            onClick={() => count > 0 && browse.setFilters(phone ? NO_FILTERS : { ...NO_FILTERS, sort: f.sort })}
            className={`h-11 sm:h-9 px-3 -ml-1 rounded-full text-sm font-medium text-ink-secondary hover:text-ink aria-disabled:opacity-50 transition-colors cursor-pointer ${FOCUS}`}
          >
            Clear all
          </button>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className={`h-11 sm:h-9 px-5 rounded-full bg-ink text-canvas text-sm font-semibold hover:opacity-90 transition-opacity cursor-pointer ${FOCUS}`}
          >
            Done
          </button>
        </div>
      </div>
    </DetailMenu>
  );
}

/** What is narrowing the list, each with its own way out. Nothing at all when nothing is. */
function ActiveFilters({ browse, ratingSource, phone }: { browse: Browse; ratingSource: RatingSource; phone: boolean }) {
  const f = browse.filters;
  const rowRef = useRef<HTMLDivElement>(null);
  const chips: { key: string; label: string; clear: Partial<BrowseFilters> }[] = [];
  if (!browse.query) {
    if (phone && f.sort !== 'popularity') {
      chips.push({ key: 'sort', label: (SORTS.find((s) => s.value === f.sort) ?? SORTS[0]).short, clear: { sort: 'popularity' } });
    }
    if (f.genre) {
      const name = genresForTab(browse.tab).find((g) => g.id === f.genre)?.name;
      if (name) chips.push({ key: 'genre', label: name, clear: { genre: 0 } });
    }
    if (f.minRating > 0) {
      const label = minRatingOptions(ratingSource).find((o) => Number(o.value) === f.minRating)?.label ?? `${f.minRating}+`;
      chips.push({ key: 'rating', label, clear: { minRating: 0 } });
    }
    const release = releaseLabel(f);
    if (release) chips.push({ key: 'release', label: release, clear: { year: 0, dateFrom: '', dateTo: '' } });
    if (f.language && browse.tab !== 'anime') {
      chips.push({
        key: 'language',
        label: LANGUAGES.find((l) => l.code === f.language)?.label ?? f.language,
        clear: { language: '' },
      });
    }
  }
  if (f.availability !== 'all') {
    chips.push({
      key: 'availability',
      label: AVAILABILITY.find((a) => a.value === f.availability)?.short ?? '',
      clear: { availability: 'all' },
    });
  }
  if (chips.length === 0) return null;

  return (
    <div ref={rowRef} role="group" aria-label="Filters in use" className="relative z-10 mt-3 flex flex-wrap items-center gap-2">
      {chips.map((c, i) => (
        <button
          key={c.key}
          type="button"
          aria-label={`Remove filter: ${c.label}`}
          onClick={() => {
            browse.setFilters(c.clear);
            // This chip goes away: carry on from the one that takes its place.
            window.setTimeout(() => {
              const left = rowRef.current?.querySelectorAll<HTMLElement>('button');
              left?.[Math.min(i, left.length - 1)]?.focus();
            }, 0);
          }}
          className={`inline-flex items-center gap-1.5 h-9 pl-3.5 pr-3 rounded-full bg-tone/[0.12] hover:bg-tone/[0.18] text-sm font-medium text-ink transition-colors cursor-pointer lune-hit ${FOCUS}`}
        >
          {c.label}
          <X className="w-3.5 h-3.5 text-ink-secondary" aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}

const GRID =
  'grid grid-cols-2 gap-x-3 gap-y-[18px] sm:grid-cols-[repeat(auto-fill,minmax(150px,1fr))] sm:gap-x-4 sm:gap-y-[22px]';

function Results({
  browse,
  viewMode,
  isAdmin,
  onOpen,
  onRequest,
}: Pick<Props, 'browse' | 'isAdmin' | 'onOpen' | 'onRequest'> & { viewMode: ViewMode }) {
  const sentinelRef = useRef<HTMLDivElement>(null);
  const { items, loading, hasMore, loadingMore, loadMoreFailed, loadMore } = browse;

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasMore || loading || loadingMore || loadMoreFailed) return;
    const observer = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && loadMore(), {
      rootMargin: '1600px 0px',
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMore, loading, loadingMore, loadMoreFailed, loadMore, items.length, viewMode]);

  if (browse.failed) {
    return (
      <LoadError
        title={browse.query ? 'Search isn’t working right now' : 'Titles couldn’t be loaded'}
        onRetry={browse.retry}
      />
    );
  }

  const more = hasMore && (
    <div ref={sentinelRef} className="flex justify-center py-8 text-sm text-ink-secondary">
      {loadMoreFailed ? (
        <button type="button" onClick={loadMore} className={TONAL_BUTTON}>
          More titles couldn’t be loaded. Try again
        </button>
      ) : (
        <span aria-live="polite" className={`inline-flex items-center gap-2 ${loadingMore ? '' : 'invisible'}`}>
          <Loader2 className={`w-4 h-4 ${loadingMore ? 'motion-safe:animate-spin' : ''}`} aria-hidden="true" />
          Loading more…
        </span>
      )}
    </div>
  );

  if (items.length === 0) {
    if (loading || loadingMore) {
      return (
        <div className={GRID} aria-busy="true" aria-label="Loading titles">
          {Array.from({ length: 12 }, (_, i) => (
            <div key={i} className="motion-safe:animate-pulse">
              <div className="aspect-[2/3] w-full rounded-2xl bg-tone/[0.07]" />
              <div className="mt-2.5 h-4 w-3/4 rounded-full bg-tone/[0.07]" />
              <div className="mt-1.5 h-3 w-1/2 rounded-full bg-tone/[0.06]" />
            </div>
          ))}
        </div>
      );
    }
    const hiding = browse.loadedCount > 0;
    return (
      <>
        <ListEmpty
          action={
            browse.filters.availability !== 'all' || (!browse.query && JSON.stringify(browse.filters) !== JSON.stringify(NO_FILTERS)) ? (
              <button type="button" onClick={() => browse.setFilters(NO_FILTERS)} className={TONAL_BUTTON}>
                Clear filters
              </button>
            ) : undefined
          }
        >
          {hiding
            ? browse.filters.availability === 'requestable'
              ? 'Everything here is already in your library.'
              : 'None of these are in your library.'
            : browse.query
              ? `Nothing found for “${browse.query}”. Check the spelling, or try the original title.`
              : 'Nothing matches these filters.'}
        </ListEmpty>
        {hiding && more}
      </>
    );
  }

  return (
    <div aria-busy={loading} className={`transition-opacity duration-150 ${loading ? 'opacity-50 pointer-events-none' : ''}`}>
      {viewMode === 'list' ? (
        <ul className="divide-y divide-tone/[0.08]">
          {items.map((item) => (
            <TitleRow key={`${item.media_type}:${item.tmdb_id}`} item={item} isAdmin={isAdmin} onOpen={onOpen} onRequest={onRequest} />
          ))}
        </ul>
      ) : (
        <div className={GRID}>
          {items.map((item) => (
            <TitleCard key={`${item.media_type}:${item.tmdb_id}`} item={item} isAdmin={isAdmin} onOpen={onOpen} onRequest={onRequest} />
          ))}
        </div>
      )}
      {more}
    </div>
  );
}

interface TitleProps {
  item: DiscoverItem;
  isAdmin: boolean;
  onOpen: (item: DiscoverItem) => void;
  onRequest: (item: DiscoverItem) => void;
}

/** Under the title: what it is, or where it has got to. */
function TitleLine({ item, isAdmin }: { item: DiscoverItem; isAdmin: boolean }) {
  if (item.in_library) {
    return (
      <span className="flex items-center gap-1.5 text-[13px] text-ink">
        <CircleCheck className="w-[13px] h-[13px] shrink-0" aria-hidden="true" />
        In your library
      </span>
    );
  }
  if (item.request_status) {
    const status = discoverStatus(item.request_status, isAdmin);
    return (
      <span className="flex items-center gap-2 text-[13px] text-ink">
        <ToneDot tone={status.tone} />
        <span className="truncate">{status.label}</span>
      </span>
    );
  }
  return (
    <span className="block text-[13px] text-ink-secondary tabular-nums truncate">
      {[item.year ?? 'No date yet', mediaTypeLabel(item.media_type, item.is_anime)].join(' · ')}
    </span>
  );
}

function useTitleAction({ item, onOpen, onRequest }: TitleProps): { verb: string; run: () => void } | null {
  const run = useCallback(() => (item.in_library ? onOpen(item) : onRequest(item)), [item, onOpen, onRequest]);
  if (canOpenDiscover(item)) return { verb: 'Open', run };
  if (item.in_library || item.request_status) return null;
  return { verb: 'Request', run };
}

const TitleCard = memo(function TitleCard(props: TitleProps) {
  const { item, isAdmin } = props;
  const action = useTitleAction(props);
  const canAsk = action?.verb === 'Request';

  const body = (
    <>
      <div className="lune-poster">
        {item.poster_url ? (
          <FadeInImg
            src={item.poster_url}
            srcSet={tmdbSrcSet(item.poster_url, [
              ['w342', 342],
              ['w500', 500],
            ])}
            sizes="(max-width: 640px) 46vw, 200px"
            alt=""
            loading="lazy"
            decoding="async"
            className="w-full h-full object-cover"
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center p-5 text-center">
            <LuneMark alt="" className="w-10 h-10 opacity-30 mb-3" />
            <span aria-hidden="true" className="text-xs font-medium text-ink-secondary line-clamp-3">
              {item.title}
            </span>
          </div>
        )}
        <div className="absolute top-2.5 right-2.5">
          <PosterRatingBadge rating={item.rating} externalRatings={item.external_ratings} ratingVotes={item.rating_votes} />
        </div>
        {canAsk && (
          <span
            aria-hidden="true"
            className="absolute right-2.5 bottom-2.5 w-9 h-9 rounded-full bg-[rgba(9,9,11,0.72)] border border-white/[0.22] text-white grid place-items-center transition-colors group-hover:bg-white group-hover:text-[#0c0d12] group-focus-visible:bg-white group-focus-visible:text-[#0c0d12]"
          >
            <Plus className="w-4 h-4" />
          </span>
        )}
      </div>
      <div className="pt-2.5">
        <div className="text-sm font-semibold leading-[1.3] text-ink truncate">{item.title}</div>
        <div className="mt-0.5">
          <TitleLine item={item} isAdmin={isAdmin} />
        </div>
      </div>
    </>
  );

  return (
    <div
      onPointerEnter={(e) => e.pointerType === 'mouse' && tintFrom(item)}
      onFocus={() => tintFrom(item)}
      data-title={`${item.media_type}:${item.tmdb_id}`}
      tabIndex={-1}
      className={`min-w-0 rounded-2xl ${FOCUS}`}
    >
      {action ? (
        <button
          type="button"
          onClick={action.run}
          className="group block w-full text-left rounded-2xl cursor-pointer focus-visible:outline-none"
        >
          <span className="sr-only">{action.verb} </span>
          {body}
        </button>
      ) : (
        body
      )}
    </div>
  );
});

const TitleRow = memo(function TitleRow(props: TitleProps) {
  const { item, isAdmin } = props;
  const action = useTitleAction(props);
  return (
    <li
      onPointerEnter={(e) => e.pointerType === 'mouse' && tintFrom(item)}
      data-title={`${item.media_type}:${item.tmdb_id}`}
      tabIndex={-1}
      className={`flex items-start sm:items-center gap-3.5 py-3.5 rounded-xl ${FOCUS}`}
    >
      <div className="w-[52px] shrink-0 aspect-[2/3] rounded-[9px] overflow-hidden bg-elevated grid place-items-center">
        {item.poster_url ? (
          <img src={item.poster_url} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
        ) : (
          <LuneMark alt="" className="w-5 h-5 opacity-30" />
        )}
      </div>
      <div className="min-w-0 flex-1 flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-6">
        <div className="min-w-0 sm:flex-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-ink">{item.title}</h3>
            <RatingBadges rating={item.rating} externalRatings={item.external_ratings} ratingVotes={item.rating_votes} />
          </div>
          <div className="mt-0.5">
            <TitleLine item={item} isAdmin={isAdmin} />
          </div>
          {item.overview && <p className="mt-1.5 text-[13px] text-ink-secondary line-clamp-2 max-w-[80ch]">{item.overview}</p>}
        </div>
        {action && (
          <button type="button" onClick={action.run} className={`${TONAL_BUTTON} self-start sm:self-auto shrink-0`}>
            {action.verb === 'Open' ? null : <Plus className="w-4 h-4" aria-hidden="true" />}
            {action.verb}
            <span className="sr-only"> {item.title}</span>
          </button>
        )}
      </div>
    </li>
  );
});
