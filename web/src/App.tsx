import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import {
  FolderKanban,
  FolderOpen,
  Home,
  Smartphone,
  ChevronRight,
  ArrowLeft,
  SlidersHorizontal,
  Bookmark,
  Heart,
  Inbox,
  LayoutGrid,
  List,
  Server,
  Users,
} from 'lucide-react';
import { useTheme } from './lib/theme';
import { LuneMark } from './components/LuneMark';
import { AppLink } from './components/AppLink';
import { AppSidebar } from './components/shell/AppSidebar';
import { CommandPalette, type PaletteCommand } from './components/shell/CommandPalette';
import { MobileTabBar, MobileTopBar, MOBILE_TAB_BAR_PADDING } from './components/shell/MobileNav';
import { LibraryIcon, type ShellNavProps, type ShellTarget } from './components/shell/nav';
import { CONSOLE_SECTIONS, type ConsoleBadges } from './components/console/sections';
import {
  api,
  type ContinueWatchingItem,
  type DiscoverFilter,
  type DiscoverFilterKind,
  type Library,
  type LibraryFacets,
  type LibraryFilters,
  type MediaItemSummary,
  type NextUpItem,
  type PlaybackLaunchOptions,
  type PlaybackProgress,
  type RecentlyAddedEntry,
  type SeriesSummary,
  type SortOption,
  type RatingSource,
  type SystemInfo,
  type TogetherInvite,
  type TogetherRoomResponse,
  type User,
  type UserNotification,
  type InsightSubject,
} from './lib/api';
import { WatchTogetherSession, expectedPositionMs, useTogetherClosed, useTogetherRoom } from './lib/watchTogether';
import { clearAllCaches, invalidateCatalogCache, viewCache } from './lib/cache';
import { mergeByScore } from './lib/searchMerge';
import { subscribeServerEvents } from './lib/events';
import { PosterBadgesContext } from './lib/posterBadges';
import {
  DEFAULT_AVAILABLE_RATING_SOURCES,
  DEFAULT_RATING_SOURCES,
  RatingSourcesContext,
  primaryRatingSource,
} from './lib/ratingSources';
import { AuthScreen } from './components/AuthScreen';
import { TotpEnrollmentScreen } from './components/TotpEnrollmentScreen';
import { MediaCard } from './components/MediaCard';
import { SeriesCard } from './components/SeriesCard';
import { MediaListRow, SeriesListRow } from './components/MediaListRow';
import { LibraryFilterBar, countActiveFilters } from './components/LibraryFilterBar';
import { MediaShelf, SHELF_CARD_CLASS } from './components/MediaShelf';
import { BackdropCard, BACKDROP_CARD_CLASS } from './components/home/BackdropCard';
import { HomeHero, type HeroFeature } from './components/home/HomeHero';
import { ItemDetailPage } from './components/ItemDetailPage';
import { SeriesDetailPage } from './components/SeriesDetailPage';
import { TheaterPlayer } from './components/TheaterPlayer';
import { WatchTogetherJoin } from './components/WatchTogetherJoin';
import { WatchTogetherInviteToasts } from './components/WatchTogetherInviteToasts';
import { WatchTogetherPendingInvites, WatchTogetherPeople } from './components/WatchTogetherPeople';
import { AdminConsole, type ConsoleSection } from './components/AdminConsole';
import { DevicePair } from './components/DevicePair';
import { PreferencesModal } from './components/PreferencesModal';
import { ProfileSwitcherModal } from './components/ProfileSwitcherModal';
import { RequestsPage } from './components/RequestsPage';
import { WatchInsights } from './components/WatchInsights';
import { InsightsDetail } from './components/InsightsDetail';
import { CollectionsPage } from './components/CollectionsPage';
import { CollectionDetailPage } from './components/CollectionDetailPage';

type View =
  | { kind: 'home' }
  | { kind: 'mylist'; tab: 'watchlist' | 'favorites' }
  | { kind: 'collections' }
  | { kind: 'collection'; collectionId: string }
  | { kind: 'requests' }
  | { kind: 'history'; insight?: InsightSubject }
  | { kind: 'library'; libraryId: string }
  | { kind: 'recent'; libraryId: string }
  | { kind: 'discover'; filterKind: DiscoverFilterKind; value: string }
  | { kind: 'pair' }
  | { kind: 'together'; code?: string }
  | { kind: 'console'; section: ConsoleSection; insight?: InsightSubject }
  | { kind: 'series'; libraryId: string; title: string; initialSeries?: SeriesSummary }
  | { kind: 'item'; itemId: string; initialItem?: MediaItemSummary }
  | { kind: 'watch'; itemId: string; initialItem?: MediaItemSummary; launchOptions?: PlaybackLaunchOptions };

const VALID_DISCOVER_KINDS = new Set<DiscoverFilterKind>(['genre', 'person', 'studio']);

const VALID_CONSOLE_SECTIONS = new Set<ConsoleSection>([
  'overview',
  'libraries',
  'requests',
  'users',
  'invites',
  'playback',
  'insights',
  'network',
  'notifications',
  'maintenance',
  'activity',
]);

function extractInviteToken(pathname: string): string | undefined {
  const parts = pathname.replace(/\/+$/, '').split('/').filter(Boolean);
  if (parts[0] === 'invite' && parts[1]) {
    return decodeURIComponent(parts[1]);
  }
  return undefined;
}

function recentEntryKey(entry: RecentlyAddedEntry): string {
  return entry.type === 'series' ? `series:${entry.series.library_id}:${entry.series.title}` : entry.item.id;
}

interface HomeShelf {
  library: Library;
  entries: RecentlyAddedEntry[];
}

/** URL segments for a drill-down Insights page: users/{id}, items/{id} or series/{library}/{title}. */
function insightPath(s: InsightSubject): string {
  if (s.kind === 'user') return `users/${encodeURIComponent(s.userId)}`;
  if (s.kind === 'item') return `items/${encodeURIComponent(s.itemId)}`;
  return `series/${encodeURIComponent(s.libraryId)}/${encodeURIComponent(s.title)}`;
}

function parseInsightPath(parts: string[]): InsightSubject | undefined {
  const [kind, a] = parts;
  if (!a) return undefined;
  if (kind === 'users') return { kind: 'user', userId: decodeURIComponent(a) };
  if (kind === 'items') return { kind: 'item', itemId: decodeURIComponent(a) };
  if (kind === 'series' && parts[2]) {
    return { kind: 'series', libraryId: decodeURIComponent(a), title: decodeURIComponent(parts.slice(2).join('/')) };
  }
  return undefined;
}

function viewToPath(v: View): string {
  switch (v.kind) {
    case 'home':
      return '/';
    case 'mylist':
      return v.tab === 'favorites' ? '/my-list/favorites' : '/my-list';
    case 'collections':
      return '/collections';
    case 'collection':
      return `/collections/${encodeURIComponent(v.collectionId)}`;
    case 'requests':
      return '/requests';
    case 'history':
      return v.insight ? `/history/${insightPath(v.insight)}` : '/history';
    case 'library':
      return `/libraries/${encodeURIComponent(v.libraryId)}`;
    case 'recent':
      return `/libraries/${encodeURIComponent(v.libraryId)}/recent`;
    case 'discover':
      return `/discover/${encodeURIComponent(v.filterKind)}/${encodeURIComponent(v.value)}`;
    case 'series':
      return `/series/${encodeURIComponent(v.libraryId)}/${encodeURIComponent(v.title)}`;
    case 'item':
      return `/items/${encodeURIComponent(v.itemId)}`;
    case 'watch':
      return `/watch/${encodeURIComponent(v.itemId)}`;
    case 'pair':
      return '/pair';
    case 'together':
      return v.code ? `/together/${encodeURIComponent(v.code)}` : '/together';
    case 'console':
      if (v.section === 'insights' && v.insight) return `/console/insights/${insightPath(v.insight)}`;
      return v.section === 'overview' ? '/console' : `/console/${v.section}`;
  }
}

function pathToView(pathname: string): View {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/') return { kind: 'home' };
  if (clean === '/my-list') return { kind: 'mylist', tab: 'watchlist' };
  if (clean === '/my-list/favorites' || clean === '/favorites') {
    return { kind: 'mylist', tab: 'favorites' };
  }
  if (clean === '/collections') return { kind: 'collections' };
  if (clean === '/requests') return { kind: 'requests' };
  if (clean === '/history') return { kind: 'history' };
  if (clean === '/pair') return { kind: 'pair' };
  if (clean === '/together') return { kind: 'together' };
  if (clean === '/console') return { kind: 'console', section: 'overview' };

  const parts = clean.split('/').filter(Boolean);
  if (parts[0] === 'console') {
    const sec = (parts[1] ?? 'overview') as ConsoleSection;
    if (sec === 'insights') {
      return { kind: 'console', section: 'insights', insight: parseInsightPath(parts.slice(2)) };
    }
    return {
      kind: 'console',
      section: VALID_CONSOLE_SECTIONS.has(sec) ? sec : 'overview',
    };
  }
  if (parts[0] === 'history') {
    const insight = parseInsightPath(parts.slice(1));
    // Members drill into titles only.
    return { kind: 'history', insight: insight?.kind === 'user' ? undefined : insight };
  }
  if (parts[0] === 'collections' && parts[1]) {
    return { kind: 'collection', collectionId: decodeURIComponent(parts[1]) };
  }
  if (parts[0] === 'libraries' && parts[1]) {
    if (parts[2] === 'recent') {
      return { kind: 'recent', libraryId: decodeURIComponent(parts[1]) };
    }
    return { kind: 'library', libraryId: decodeURIComponent(parts[1]) };
  }
  if (parts[0] === 'discover' && parts[1] && parts[2]) {
    const fk = decodeURIComponent(parts[1]) as DiscoverFilterKind;
    if (VALID_DISCOVER_KINDS.has(fk)) {
      return {
        kind: 'discover',
        filterKind: fk,
        value: decodeURIComponent(parts.slice(2).join('/')),
      };
    }
  }
  if (parts[0] === 'series' && parts[1] && parts[2]) {
    return {
      kind: 'series',
      libraryId: decodeURIComponent(parts[1]),
      title: decodeURIComponent(parts.slice(2).join('/')),
    };
  }
  if (parts[0] === 'items' && parts[1]) {
    return { kind: 'item', itemId: decodeURIComponent(parts[1]) };
  }
  if (parts[0] === 'watch' && parts[1]) {
    return { kind: 'watch', itemId: decodeURIComponent(parts[1]) };
  }
  if (parts[0] === 'together' && parts[1]) {
    return { kind: 'together', code: decodeURIComponent(parts[1]) };
  }
  return { kind: 'home' };
}

type ViewMode = 'poster' | 'list';

function ViewModeToggle({
  mode,
  onChange,
}: {
  mode: ViewMode;
  onChange: (next: ViewMode) => void;
}) {
  return (
    <div
      role="group"
      aria-label="View mode"
      className="inline-flex items-center h-8 rounded-lg bg-surface border border-hairline p-0.5"
    >
      <button
        type="button"
        title="Poster view"
        aria-label="Poster view"
        aria-pressed={mode === 'poster'}
        onClick={() => onChange('poster')}
        className={`inline-flex items-center justify-center h-full aspect-square rounded-md transition-colors cursor-pointer ${
          mode === 'poster'
            ? 'bg-tone/12 text-ink'
            : 'text-ink-secondary hover:text-ink'
        }`}
      >
        <LayoutGrid className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        title="List view"
        aria-label="List view"
        aria-pressed={mode === 'list'}
        onClick={() => onChange('list')}
        className={`inline-flex items-center justify-center h-full aspect-square rounded-md transition-colors cursor-pointer ${
          mode === 'list'
            ? 'bg-tone/12 text-ink'
            : 'text-ink-secondary hover:text-ink'
        }`}
      >
        <List className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

function serializeFilters(filters: LibraryFilters): string {
  const parts: string[] = [];
  if (filters.genre) parts.push(`g=${filters.genre}`);
  if (filters.content_rating) parts.push(`cr=${filters.content_rating}`);
  if (filters.min_rating) parts.push(`mr=${filters.min_rating}`);
  if (filters.year) parts.push(`y=${filters.year}`);
  if (filters.decade) parts.push(`d=${filters.decade}`);
  if (filters.resolution) parts.push(`r=${filters.resolution}`);
  if (filters.hdr) parts.push('hdr=1');
  if (filters.dual_audio) parts.push('da=1');
  if (filters.watched) parts.push(`w=${filters.watched}`);
  return parts.join('&');
}

/** Cache key for a grid view. The rating source is part of it: it changes filter and sort results. */
function gridKeyFor(
  v: View,
  search: string,
  sort: SortOption,
  filters: LibraryFilters,
  ratingSource: RatingSource,
): string | null {
  const key = baseGridKey(v, search, sort, filters);
  return key && `${ratingSource}|${key}`;
}

function baseGridKey(v: View, search: string, sort: SortOption, filters: LibraryFilters): string | null {
  const q = search.trim();
  if (q !== '' && (v.kind === 'home' || v.kind === 'library')) {
    return `search:${v.kind === 'library' ? v.libraryId : 'all'}:${sort}:${q}`;
  }
  switch (v.kind) {
    case 'library': {
      const fk = serializeFilters(filters);
      return `library:${v.libraryId}:${sort}${fk ? `:${fk}` : ''}`;
    }
    case 'recent':
      return `recent:${v.libraryId}`;
    case 'discover':
      return `discover:${v.filterKind}:${v.value}:${sort}`;
    default:
      return null;
  }
}

/** Page size for infinitely scrolled library/discover item grids (server max is 200). */
const GRID_PAGE_SIZE = 120;

type ListItemsParams = NonNullable<Parameters<typeof api.listItems>[0]>;

/**
 * Query behind a paginated item grid (Library or Discover), or null when the view has no
 * paginated `/api/v1/items` grid (e.g. a `shows` library, which lists series only).
 * Anime libraries ask for `kind: 'movie'` so episodes don't consume the page budget.
 */
function pagedItemsQuery(
  v: View,
  filters: LibraryFilters,
  sort: SortOption,
  libs: Library[],
): ListItemsParams | null {
  if (v.kind === 'discover') {
    const fp =
      v.filterKind === 'genre'
        ? { genre: v.value }
        : v.filterKind === 'studio'
          ? { studio: v.value }
          : { person: v.value };
    return { ...fp, sort };
  }
  if (v.kind === 'library') {
    const lib = libs.find((l) => l.id === v.libraryId);
    if (lib?.kind === 'shows') return null;
    return {
      library_id: v.libraryId,
      ...(lib?.kind === 'anime' ? { kind: 'movie' } : {}),
      ...filters,
      sort,
    };
  }
  return null;
}

/** Appends a fetched page, dropping episodes and any rows already present (offset drift on concurrent scans). */
function appendGridItems(prev: MediaItemSummary[], page: MediaItemSummary[]): MediaItemSummary[] {
  const seen = new Set(prev.map((m) => m.id));
  const next = prev.slice();
  for (const m of page) {
    if (m.kind === 'episode' || seen.has(m.id)) continue;
    seen.add(m.id);
    next.push(m);
  }
  return next;
}

interface LuneHistoryState {
  lune?: boolean;
  entryId?: number;
  prevPath?: string;
}

export function App() {
  useTheme();
  const [booting, setBooting] = useState(true);
  const [systemInfo, setSystemInfo] = useState<SystemInfo | null>(null);
  const [user, setUser] = useState<User | null>(null);

  const [view, setView] = useState<View>(() => pathToView(window.location.pathname));
  const [inviteToken, setInviteToken] = useState<string | undefined>(() =>
    extractInviteToken(window.location.pathname),
  );
  const [historyDepth, setHistoryDepth] = useState(0);
  const [libraries, setLibraries] = useState<Library[]>(() => viewCache.getLibraries() ?? []);
  const librariesRef = useRef<Library[]>(libraries);
  librariesRef.current = libraries;

  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<SortOption>('title');
  const [filters, setFilters] = useState<LibraryFilters>({});
  const ratingSource = primaryRatingSource(
    user?.preferences?.rating_sources ?? DEFAULT_RATING_SOURCES,
    systemInfo?.available_rating_sources ?? DEFAULT_AVAILABLE_RATING_SOURCES,
  );
  const [facetsState, setFacetsState] = useState<{
    libraryId: string;
    facets: LibraryFacets | null;
  }>({ libraryId: '', facets: null });
  const [viewMode, setViewModeState] = useState<ViewMode>(() => {
    try {
      return window.localStorage.getItem('lune_view_mode') === 'list' ? 'list' : 'poster';
    } catch {
      return 'poster';
    }
  });
  const setViewMode = useCallback((next: ViewMode) => {
    setViewModeState(next);
    try {
      window.localStorage.setItem('lune_view_mode', next);
    } catch {
      // ignore storage errors
    }
  }, []);

  // Home & personal lists state (hydrated from cache when available)
  const [continueItems, setContinueItems] = useState<ContinueWatchingItem[]>(
    () => viewCache.getHome()?.continueItems ?? [],
  );
  const [nextUpItems, setNextUpItems] = useState<NextUpItem[]>(
    () => viewCache.getHome()?.nextUpItems ?? [],
  );
  const [watchlistItems, setWatchlistItems] = useState<MediaItemSummary[]>(
    () => viewCache.getMyList()?.watchlistItems ?? viewCache.getHome()?.watchlistItems ?? [],
  );
  const [favoriteItems, setFavoriteItems] = useState<MediaItemSummary[]>(
    () => viewCache.getMyList()?.favoriteItems ?? [],
  );
  const [homeShelves, setHomeShelves] = useState<HomeShelf[]>(
    () => viewCache.getHome()?.homeShelves ?? [],
  );
  const [homeLoading, setHomeLoading] = useState(false);
  // Read by loadData without making it re-run whenever a shelf lands.
  const homeShelvesRef = useRef(homeShelves);
  homeShelvesRef.current = homeShelves;

  // Per-view keyed grid state so Back/Forward never flashes another view's items
  const [gridState, setGridState] = useState<{
    key: string;
    series: SeriesSummary[];
    items: MediaItemSummary[];
    /** Server `total` for the paginated item query; undefined for unpaginated grids. */
    itemsTotal?: number;
    /** Raw rows fetched so far, used as the next page's `offset`. */
    itemsOffset?: number;
    /** Recently Added cards in server order (the "Recently Added in <Library>" page). */
    recent?: RecentlyAddedEntry[];
  }>({ key: '', series: [], items: [] });
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreFailed, setLoadMoreFailed] = useState(false);
  const loadMoreInFlightRef = useRef<string | null>(null);
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null);
  const [animeFilter, setAnimeFilter] = useState<'all' | 'series' | 'movies'>('all');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [showPrefs, setShowPrefs] = useState(false);
  const [showProfileSwitcher, setShowProfileSwitcher] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [consoleBadges, setConsoleBadges] = useState<ConsoleBadges>({});
  // Home hero follows the Continue Watching card under the pointer or keyboard focus (after a short
  // pause, like Apple TV's focus debounce) and otherwise features the first up-next entry.
  const [heroItemId, setHeroItemId] = useState<string | null>(null);
  const heroTimerRef = useRef<number | undefined>(undefined);
  const featureInHero = useCallback((item: MediaItemSummary) => {
    window.clearTimeout(heroTimerRef.current);
    heroTimerRef.current = window.setTimeout(() => setHeroItemId(item.id), 450);
  }, []);
  useEffect(() => () => window.clearTimeout(heroTimerRef.current), []);

  const [detailRefreshKey, setDetailRefreshKey] = useState(0);

  // ⌘K / Ctrl+K anywhere, or "/" outside text fields, opens the command palette (not in the player).
  const isWatchRoute = view.kind === 'watch';
  useEffect(() => {
    if (isWatchRoute || !user) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((open) => !open);
        return;
      }
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const t = e.target as HTMLElement | null;
        if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
        e.preventDefault();
        setPaletteOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isWatchRoute, user]);

  // Per-history-entry scroll position map for instant Back/Forward restoration
  const scrollPositionsRef = useRef<Map<number, number>>(new Map());
  const nextEntryIdRef = useRef(2);
  const currentEntryIdRef = useRef(1);

  useEffect(() => {
    if ('scrollRestoration' in window.history) {
      window.history.scrollRestoration = 'manual';
    }
    const existing = (window.history.state as LuneHistoryState | null) ?? {};
    const entryId = typeof existing.entryId === 'number' ? existing.entryId : 1;
    currentEntryIdRef.current = entryId;
    if (entryId >= nextEntryIdRef.current) {
      nextEntryIdRef.current = entryId + 1;
    }
    if (existing.entryId !== entryId) {
      window.history.replaceState({ ...existing, lune: true, entryId }, '');
    }
  }, []);

  // Real browser History API navigation so Back/Forward, trackpad swipe, and refresh work natively.
  const navigateTo = useCallback((nextView: View) => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
    const nextPath = viewToPath(nextView);
    const currentPath = window.location.pathname;
    scrollPositionsRef.current.set(currentEntryIdRef.current, window.scrollY);
    if (currentPath !== nextPath) {
      const nextEntryId = nextEntryIdRef.current++;
      window.history.pushState(
        { lune: true, entryId: nextEntryId, prevPath: currentPath } satisfies LuneHistoryState,
        '',
        nextPath,
      );
      currentEntryIdRef.current = nextEntryId;
      setHistoryDepth((d) => d + 1);
    }
    setSearch('');
    setPaletteOpen(false);
    setAnimeFilter('all');
    setFavoritesOnly(false);
    setFilters({});
    setView(nextView);
    window.scrollTo(0, 0);
  }, []);

  const startPlayback = useCallback(
    (item: MediaItemSummary, opts?: PlaybackLaunchOptions) => {
      navigateTo({ kind: 'watch', itemId: item.id, initialItem: item, launchOptions: opts });
    },
    [navigateTo],
  );

  const goBack = useCallback(
    (fallback: View = { kind: 'home' }) => {
      if (historyDepth > 0) {
        scrollPositionsRef.current.set(currentEntryIdRef.current, window.scrollY);
        window.history.back();
        return;
      }
      navigateTo(fallback);
    },
    [historyDepth, navigateTo],
  );

  // From an Insights page to the title in the library.
  const openInsightInLibrary = useCallback(
    (subject: InsightSubject, entry: { item_id: string }) => {
      if (subject.kind === 'series') navigateTo({ kind: 'series', libraryId: subject.libraryId, title: subject.title });
      else navigateTo({ kind: 'item', itemId: entry.item_id });
    },
    [navigateTo],
  );

  // Navigate up to a parent view (e.g. Episode -> Series): pop history when the previous entry
  // is already that parent, otherwise replace the current entry so Back on the parent returns
  // to where the user originally came from (Home, Library, Watchlist) instead of looping back
  // into the episode.
  const goToTargetOrBack = useCallback(
    (target: View) => {
      const normalize = (p: string) => p.replace(/\/+$/, '') || '/';
      const state = window.history.state as LuneHistoryState | null;
      const prevPath = state?.prevPath;
      const targetPath = viewToPath(target);
      scrollPositionsRef.current.set(currentEntryIdRef.current, window.scrollY);
      if (historyDepth > 0 && prevPath && normalize(prevPath) === normalize(targetPath)) {
        window.history.back();
        return;
      }
      window.history.replaceState(
        { lune: true, entryId: currentEntryIdRef.current, prevPath } satisfies LuneHistoryState,
        '',
        targetPath,
      );
      setSearch('');
      setAnimeFilter('all');
      setFavoritesOnly(false);
      setFilters({});
      setView(target);
      window.scrollTo(0, 0);
    },
    [historyDepth],
  );

  // Sync view when user clicks browser Back/Forward or swipes back.
  useEffect(() => {
    const onPopState = (e: PopStateEvent) => {
      scrollPositionsRef.current.set(currentEntryIdRef.current, window.scrollY);
      const state = (e.state ?? window.history.state) as LuneHistoryState | null;
      let targetEntryId = typeof state?.entryId === 'number' ? state.entryId : undefined;
      if (targetEntryId === undefined) {
        targetEntryId = nextEntryIdRef.current++;
      } else if (targetEntryId >= nextEntryIdRef.current) {
        nextEntryIdRef.current = targetEntryId + 1;
      }
      currentEntryIdRef.current = targetEntryId;

      setSearch('');
      setFilters({});
      setHistoryDepth((d) => Math.max(0, d - 1));
      setInviteToken(extractInviteToken(window.location.pathname));
      setView(pathToView(window.location.pathname));

      const savedY = scrollPositionsRef.current.get(targetEntryId) ?? 0;
      window.requestAnimationFrame(() => {
        window.scrollTo(0, savedY);
      });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Watch Together membership. It lives here, not in TheaterPlayer, because the player remounts
  // whenever the room moves to another item.
  const [together, setTogether] = useState<WatchTogetherSession | null>(null);
  const togetherRef = useRef(together);
  togetherRef.current = together;
  const togetherRoom = useTogetherRoom(together);
  const togetherClosed = useTogetherClosed(together);
  useEffect(() => {
    if (!together) return;
    together.start();
    return () => together.stop();
  }, [together]);
  useEffect(() => {
    if (togetherClosed) setTogether(null);
  }, [togetherClosed]);

  const leaveTogether = useCallback(async () => {
    const cur = togetherRef.current;
    setTogether(null);
    if (cur) await cur.leave();
  }, []);

  const joinTogether = useCallback((res: TogetherRoomResponse) => {
    setTogether(new WatchTogetherSession(res));
  }, []);

  // Watch Together from a detail page: open a room (in its lobby) and go straight to the player,
  // which loads the title behind the lobby so it's ready when everyone presses Start.
  const startTogether = useCallback(
    async (item: MediaItemSummary, opts: PlaybackLaunchOptions) => {
      const res = await api.createTogetherRoom({ item_id: item.id, start_position_ms: opts.startPositionMS ?? 0 });
      setTogether(new WatchTogetherSession(res));
      navigateTo({ kind: 'watch', itemId: item.id, initialItem: item, launchOptions: opts });
    },
    [navigateTo],
  );

  // Invites waiting for this user, refreshed by the `together.invites` live event.
  const [togetherInvites, setTogetherInvites] = useState<TogetherInvite[]>([]);
  const refreshTogetherInvites = useCallback(() => {
    api
      .getTogetherOverview()
      .then((o) => setTogetherInvites(o.invites ?? []))
      .catch(() => {});
  }, []);
  const refreshTogetherInvitesRef = useRef(refreshTogetherInvites);
  refreshTogetherInvitesRef.current = refreshTogetherInvites;

  const acceptTogetherInvite = useCallback(
    async (invite: TogetherInvite) => {
      const res = await api.acceptTogetherInvite(invite.room_id);
      setTogetherInvites((cur) => cur.filter((i) => i.room_id !== invite.room_id));
      setTogether(new WatchTogetherSession(res));
      navigateTo({
        kind: 'watch',
        itemId: res.room.item_id,
        launchOptions: { startPositionMS: Math.floor(expectedPositionMs(res.room, res.room.server_time_ms)) },
      });
    },
    [navigateTo],
  );
  const declineTogetherInvite = useCallback(async (invite: TogetherInvite) => {
    await api.declineTogetherInvite(invite.room_id);
    setTogetherInvites((cur) => cur.filter((i) => i.room_id !== invite.room_id));
  }, []);

  // Per-user in-app notifications inbox, kept live by `user.notifications` SSE events.
  const [userNotifications, setUserNotifications] = useState<UserNotification[]>([]);
  const [unreadNotificationsCount, setUnreadNotificationsCount] = useState(0);
  const refreshUserNotifications = useCallback(() => {
    api
      .listUserNotifications(30)
      .then((res) => {
        setUserNotifications(res.notifications ?? []);
        setUnreadNotificationsCount(res.unread_count ?? 0);
      })
      .catch(() => {});
  }, []);
  const refreshUserNotificationsRef = useRef(refreshUserNotifications);
  refreshUserNotificationsRef.current = refreshUserNotifications;

  const markNotificationRead = useCallback((id: string) => {
    setUserNotifications((prev) => {
      let decremented = false;
      const next = prev.map((n) => {
        if (n.id === id && !n.read) {
          decremented = true;
          return { ...n, read: true };
        }
        return n;
      });
      if (decremented) {
        setUnreadNotificationsCount((c) => Math.max(0, c - 1));
      }
      return next;
    });
    api
      .markUserNotificationRead(id)
      .then((res) => setUnreadNotificationsCount(res.unread_count))
      .catch(() => {});
  }, []);

  const markAllNotificationsRead = useCallback(() => {
    setUserNotifications((prev) => prev.map((n) => (n.read ? n : { ...n, read: true })));
    setUnreadNotificationsCount(0);
    api.markAllUserNotificationsRead().catch(() => {});
  }, []);

  const dismissNotification = useCallback((id: string) => {
    setUserNotifications((prev) => {
      const target = prev.find((n) => n.id === id);
      if (target && !target.read) {
        setUnreadNotificationsCount((c) => Math.max(0, c - 1));
      }
      return prev.filter((n) => n.id !== id);
    });
    api.deleteUserNotification(id).catch(() => {});
  }, []);

  const clearAllNotifications = useCallback(() => {
    setUserNotifications([]);
    setUnreadNotificationsCount(0);
    api.clearUserNotifications(true).catch(() => {});
  }, []);

  // Leaving the player leaves the room.
  useEffect(() => {
    if (together && view.kind !== 'watch' && view.kind !== 'together') void leaveTogether();
  }, [together, view.kind, leaveTogether]);

  // Follow the room to its current item (on joining, and when anyone changes episode).
  const togetherItemId = togetherRoom?.item_id;
  const togetherCanWatch = together?.me?.can_watch !== false;
  useEffect(() => {
    if (!together || !togetherItemId || !togetherCanWatch) return;
    if (view.kind !== 'watch' && view.kind !== 'together') return;
    if (view.kind === 'watch' && view.itemId === togetherItemId) return;
    const nextView: View = {
      kind: 'watch',
      itemId: togetherItemId,
      launchOptions: { startPositionMS: Math.floor(together.expectedPositionMs()) },
    };
    const state = window.history.state as LuneHistoryState | null;
    window.history.replaceState(
      { lune: true, entryId: currentEntryIdRef.current, prevPath: state?.prevPath } satisfies LuneHistoryState,
      '',
      viewToPath(nextView),
    );
    setView(nextView);
  }, [together, togetherItemId, togetherCanWatch, view]);

  const bootstrap = useCallback(async () => {
    try {
      // Fetch both at once: /auth/me simply fails (401) while setup is required or signed out.
      const mePromise = api.getMe().catch(() => null);
      const info = await api.getSystemInfo();
      setSystemInfo(info);
      if (!info.setup_required) {
        const me = await mePromise;
        if (me) {
          // The session is confirmed: paint this user's last Home from the reload snapshot
          // (stale, so loadData revalidates it straight away).
          const restored = viewCache.bindUser(me.user.id);
          if (restored?.libraries) {
            librariesRef.current = restored.libraries;
            setLibraries(restored.libraries);
          }
          if (restored?.home) {
            setContinueItems(restored.home.continueItems);
            setNextUpItems(restored.home.nextUpItems);
            setWatchlistItems(restored.home.watchlistItems);
            setHomeShelves(restored.home.homeShelves);
          }
        }
        setUser(me?.user ?? null);
      }
    } finally {
      setBooting(false);
    }
  }, []);

  // Keep reload persistence bound to whoever is signed in (login, invite acceptance, profile switch).
  const userId = user?.id;
  useEffect(() => {
    if (userId) viewCache.bindUser(userId);
  }, [userId]);

  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  // Reloading the player keeps you in your Watch Together room.
  const togetherRestoredRef = useRef(false);
  useEffect(() => {
    if (!user || togetherRestoredRef.current) return;
    togetherRestoredRef.current = true;
    if (!window.location.pathname.startsWith('/watch/')) return;
    api
      .getTogetherOverview()
      .then((o) => {
        const current = o.current;
        if (current) setTogether((prev) => prev ?? new WatchTogetherSession(current));
      })
      .catch(() => {});
  }, [user]);

  const loadData = useCallback(
    async (opts?: { force?: boolean; signal?: AbortSignal }) => {
      if (!user || (user.totp_required && !user.totp_enabled)) return;
      const force = opts?.force ?? false;
      const signal = opts?.signal;

      // Home's personal shelves don't depend on the library list: start them before it is fetched.
      const homeNeedsFetch =
        view.kind === 'home' && search.trim() === '' && (force || !viewCache.isHomeFresh());
      const personalPromise = homeNeedsFetch
        ? Promise.all([
            api.getContinueWatching(signal).catch(() => ({ items: [] as ContinueWatchingItem[] })),
            api.getNextUp(20, signal).catch(() => ({ items: [] as NextUpItem[] })),
            api.listWatchlist(30, signal).catch(() => ({ items: [] as MediaItemSummary[], total: 0 })),
          ])
        : null;
      if (homeNeedsFetch) setHomeLoading(true);

      // Avoid blocking every navigation behind /api/v1/libraries when libraries are already loaded.
      let libs = librariesRef.current;
      const needsBlockingLibs = force || libs.length === 0;
      if (needsBlockingLibs) {
        const libsRes = await api.listLibraries(signal).catch(() => null);
        if (signal?.aborted) return;
        if (libsRes) {
          libs = libsRes.libraries;
          viewCache.setLibraries(libs);
          setLibraries(libs);
        }
      } else if (!viewCache.isLibrariesFresh()) {
        api
          .listLibraries(signal)
          .then((res) => {
            if (signal?.aborted) return;
            viewCache.setLibraries(res.libraries);
            setLibraries(res.libraries);
          })
          .catch(() => {});
      }

      if (
        (view.kind === 'library' || view.kind === 'recent') &&
        libs.length > 0 &&
        !libs.some((l) => l.id === view.libraryId)
      ) {
        navigateTo({ kind: 'home' });
        return;
      }

      // Detail, watch, requests & pairing views fetch their own data; don't run unnecessary catalog fetches here.
      if (
        view.kind === 'item' ||
        view.kind === 'series' ||
        view.kind === 'watch' ||
        view.kind === 'pair' ||
        view.kind === 'together' ||
        view.kind === 'console' ||
        view.kind === 'requests'
      ) {
        return;
      }

      const q = search.trim();
      const gKey = gridKeyFor(view, search, sort, filters, ratingSource);

      if (q !== '' && (view.kind === 'home' || view.kind === 'library') && gKey) {
        if (!force && viewCache.isGridFresh(gKey)) {
          const cached = viewCache.getGrid(gKey);
          if (cached) setGridState({ key: gKey, series: cached.series, items: cached.items });
          return;
        }
        const libFilter = view.kind === 'library' ? view.libraryId : undefined;
        const [sRes, iRes] = await Promise.all([
          // Search results have no sort control: always best match first.
          api.listSeries({ library_id: libFilter, q, sort: 'relevance' }, signal).catch(() => null),
          api.listItems({ library_id: libFilter, q, sort: 'relevance', limit: 80 }, signal).catch(() => null),
        ]);
        if (signal?.aborted || !sRes || !iRes) return;
        const items = iRes.items.filter((m) => m.kind !== 'episode');
        viewCache.setGrid(gKey, { series: sRes.series, items });
        setGridState({ key: gKey, series: sRes.series, items });
        return;
      }

      if (view.kind === 'home') {
        if (!force && viewCache.isHomeFresh()) {
          const cached = viewCache.getHome();
          if (cached) {
            setContinueItems(cached.continueItems);
            setNextUpItems(cached.nextUpItems ?? []);
            setWatchlistItems(cached.watchlistItems);
            setHomeShelves(cached.homeShelves);
          }
          setHomeLoading(false);
          return;
        }
        if (!personalPromise) return;
        try {
          // Continue Watching / Next Up / Watchlist (and with them the hero) land together.
          const personal = personalPromise.then((res) => {
            if (signal?.aborted) return res;
            setContinueItems(res[0].items);
            setNextUpItems(res[1].items);
            setWatchlistItems(res[2].items);
            return res;
          });
          // Recently Added shelves fill in one by one as each library answers (never before the
          // personal shelves, so the hero doesn't switch from a recent title to Continue Watching).
          // Until a library answers, its last known shelf (if any) stays on screen.
          const previous = new Map(homeShelvesRef.current.map((sh) => [sh.library.id, sh]));
          const slots: (HomeShelf | undefined)[] = libs.map((lib) => {
            const prev = previous.get(lib.id);
            return prev ? { library: lib, entries: prev.entries } : undefined;
          });
          const publish = () => setHomeShelves(slots.filter((sh): sh is HomeShelf => sh !== undefined));
          const shelves = await Promise.all(
            libs.map(async (lib, i): Promise<HomeShelf> => {
              const prev = previous.get(lib.id);
              const [res] = await Promise.all([
                api
                  .listRecentlyAdded(lib.id, 15, signal)
                  .catch(() => ({ items: prev?.entries ?? ([] as RecentlyAddedEntry[]) })),
                personal,
              ]);
              const shelf = { library: lib, entries: res.items };
              if (!signal?.aborted) {
                slots[i] = shelf;
                publish();
              }
              return shelf;
            }),
          );
          const [cwRes, nuRes, wlRes] = await personal;
          if (signal?.aborted) return;
          viewCache.setHome({
            continueItems: cwRes.items,
            nextUpItems: nuRes.items,
            watchlistItems: wlRes.items,
            homeShelves: shelves,
          });
          setHomeShelves(shelves);
        } finally {
          if (!signal?.aborted) setHomeLoading(false);
        }
        return;
      }

      if (view.kind === 'mylist') {
        if (!force && viewCache.isMyListFresh()) {
          const cached = viewCache.getMyList();
          if (cached) {
            setWatchlistItems(cached.watchlistItems);
            setFavoriteItems(cached.favoriteItems);
          }
          return;
        }
        const [wlRes, favRes] = await Promise.all([
          api.listWatchlist(200, signal).catch(() => ({ items: [], total: 0 })),
          api.listFavorites(200, signal).catch(() => ({ items: [], total: 0 })),
        ]);
        if (signal?.aborted) return;
        viewCache.setMyList({ watchlistItems: wlRes.items, favoriteItems: favRes.items });
        setWatchlistItems(wlRes.items);
        setFavoriteItems(favRes.items);
        return;
      }

      if (view.kind === 'recent' && gKey) {
        if (!force && viewCache.isGridFresh(gKey)) {
          const cached = viewCache.getGrid(gKey);
          if (cached) setGridState({ key: gKey, series: [], items: [], recent: cached.recent ?? [] });
          return;
        }
        const res = await api
          .listRecentlyAdded(view.libraryId, 30, signal)
          .catch(() => ({ items: [] as RecentlyAddedEntry[] }));
        if (signal?.aborted) return;
        viewCache.setGrid(gKey, { series: [], items: [], recent: res.items });
        setGridState({ key: gKey, series: [], items: [], recent: res.items });
        return;
      }

      if (view.kind === 'discover' && gKey) {
        if (!force && viewCache.isGridFresh(gKey)) {
          const cached = viewCache.getGrid(gKey);
          if (cached) setGridState({ key: gKey, ...cached });
          return;
        }
        const itemsQuery = pagedItemsQuery(view, filters, sort, libs)!;
        const [sRes, iRes] = await Promise.all([
          api.listSeries(itemsQuery, signal).catch(() => ({ series: [] })),
          api
            .listItems({ ...itemsQuery, limit: GRID_PAGE_SIZE }, signal)
            .catch(() => ({ items: [], total: 0 })),
        ]);
        if (signal?.aborted) return;
        const grid = {
          series: sRes.series,
          items: appendGridItems([], iRes.items),
          itemsTotal: iRes.total,
          itemsOffset: iRes.items.length,
        };
        viewCache.setGrid(gKey, grid);
        setGridState({ key: gKey, ...grid });
        return;
      }

      if (view.kind === 'library' && gKey) {
        if (force || !viewCache.isLibraryFacetsFresh(view.libraryId)) {
          api
            .getLibraryFacets(view.libraryId, signal)
            .then((facets) => {
              if (signal?.aborted) return;
              viewCache.setLibraryFacets(view.libraryId, facets);
              setFacetsState({ libraryId: view.libraryId, facets });
            })
            .catch(() => {});
        } else {
          const cachedFacets = viewCache.getLibraryFacets(view.libraryId) ?? null;
          setFacetsState({ libraryId: view.libraryId, facets: cachedFacets });
        }

        if (!force && viewCache.isGridFresh(gKey)) {
          const cached = viewCache.getGrid(gKey);
          if (cached) {
            setGridState({
              key: gKey,
              series: cached.series,
              items: cached.items,
              itemsTotal: cached.itemsTotal,
              itemsOffset: cached.itemsOffset,
            });
            if (cached.favorites) setFavoriteItems(cached.favorites);
          }
          return;
        }
        const activeLibObj = libs.find((l) => l.id === view.libraryId);
        const favPromise = api.listFavorites(200, signal).catch(() => ({ items: [], total: 0 }));
        if (activeLibObj?.kind === 'shows') {
          const [sRes, favRes] = await Promise.all([
            api
              .listSeries({ library_id: view.libraryId, ...filters, sort }, signal)
              .catch(() => ({ series: [] })),
            favPromise,
          ]);
          if (signal?.aborted) return;
          viewCache.setGrid(gKey, { series: sRes.series, items: [], favorites: favRes.items });
          setGridState({ key: gKey, series: sRes.series, items: [] });
          setFavoriteItems(favRes.items);
        } else {
          const itemsQuery = pagedItemsQuery(view, filters, sort, libs)!;
          const [sRes, iRes, favRes] = await Promise.all([
            api
              .listSeries({ library_id: view.libraryId, ...filters, sort }, signal)
              .catch(() => ({ series: [] })),
            api
              .listItems({ ...itemsQuery, limit: GRID_PAGE_SIZE }, signal)
              .catch(() => ({ items: [], total: 0 })),
            favPromise,
          ]);
          if (signal?.aborted) return;
          const grid = {
            series: sRes.series,
            items: appendGridItems([], iRes.items),
            itemsTotal: iRes.total,
            itemsOffset: iRes.items.length,
          };
          viewCache.setGrid(gKey, { ...grid, favorites: favRes.items });
          setGridState({ key: gKey, ...grid });
          setFavoriteItems(favRes.items);
        }
      }
    },
    [user, view, search, sort, filters, ratingSource, navigateTo],
  );

  useEffect(() => {
    const controller = new AbortController();
    loadData({ signal: controller.signal });
    return () => controller.abort();
  }, [loadData]);

  // Infinite scroll: fetch the next `/api/v1/items` page for the active Library/Discover grid.
  const gridHasMore =
    gridState.itemsTotal !== undefined &&
    (gridState.itemsOffset ?? 0) < gridState.itemsTotal &&
    gridState.key === gridKeyFor(view, search, sort, filters, ratingSource);

  const loadMoreGridItems = useCallback(async () => {
    const key = gridKeyFor(view, search, sort, filters, ratingSource);
    if (!key || key !== gridState.key || loadMoreInFlightRef.current === key) return;
    const offset = gridState.itemsOffset ?? 0;
    if (gridState.itemsTotal === undefined || offset >= gridState.itemsTotal) return;
    const query = pagedItemsQuery(view, filters, sort, libraries);
    if (!query) return;
    loadMoreInFlightRef.current = key;
    setLoadingMore(true);
    setLoadMoreFailed(false);
    try {
      const res = await api.listItems({ ...query, limit: GRID_PAGE_SIZE, offset });
      setGridState((prev) => {
        if (prev.key !== key || (prev.itemsOffset ?? 0) !== offset) return prev;
        const next = {
          ...prev,
          items: appendGridItems(prev.items, res.items),
          itemsTotal: res.total,
          // An empty page means the total shrank underneath us; stop paging.
          itemsOffset: res.items.length > 0 ? offset + res.items.length : res.total,
        };
        const cached = viewCache.getGrid(key);
        viewCache.setGrid(key, {
          series: next.series,
          items: next.items,
          favorites: cached?.favorites,
          itemsTotal: next.itemsTotal,
          itemsOffset: next.itemsOffset,
        });
        return next;
      });
    } catch {
      // Stop auto-paging until the user retries, so a failing server isn't hammered in a loop.
      setLoadMoreFailed(true);
    } finally {
      if (loadMoreInFlightRef.current === key) loadMoreInFlightRef.current = null;
      setLoadingMore(false);
    }
  }, [view, search, sort, filters, ratingSource, libraries, gridState.key, gridState.itemsOffset, gridState.itemsTotal]);

  useEffect(() => {
    const el = loadMoreSentinelRef.current;
    if (!el || !gridHasMore || loadingMore || loadMoreFailed) return;
    // Re-created after every page so a sentinel still in view immediately triggers the next page.
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) loadMoreGridItems();
      },
      { rootMargin: '1200px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [gridHasMore, loadingMore, loadMoreFailed, loadMoreGridItems]);

  useEffect(() => {
    setLoadMoreFailed(false);
  }, [gridState.key]);

  // Mark cached views stale on mutations; only refetch immediately if the active view needs it.
  const lastRefreshAtRef = useRef(0);
  const handleCatalogMutated = useCallback(() => {
    lastRefreshAtRef.current = Date.now();
    invalidateCatalogCache();
    if (
      view.kind === 'home' ||
      view.kind === 'mylist' ||
      view.kind === 'library' ||
      view.kind === 'recent' ||
      view.kind === 'discover' ||
      view.kind === 'console'
    ) {
      loadData({ force: true });
    }
  }, [view.kind, loadData]);

  // Keep a ref to the latest mutation handler so the SSE subscription stays open across view changes.
  const handleCatalogMutatedRef = useRef(handleCatalogMutated);
  handleCatalogMutatedRef.current = handleCatalogMutated;

  // The stream stays open in the player too, so Watch Together invites arrive while watching;
  // catalog refreshes wait until the player closes.
  const liveEventsActive = Boolean(user && !(user.totp_required && !user.totp_enabled));
  const watchingRef = useRef(view.kind === 'watch');
  watchingRef.current = view.kind === 'watch';
  const notificationsEnabled = user?.preferences?.notifications_enabled ?? true;
  const notificationsEnabledRef = useRef(notificationsEnabled);
  notificationsEnabledRef.current = notificationsEnabled;

  useEffect(() => {
    if (!liveEventsActive) {
      setTogetherInvites([]);
      setUserNotifications([]);
      setUnreadNotificationsCount(0);
      return;
    }
    refreshTogetherInvitesRef.current();
    if (notificationsEnabledRef.current) {
      refreshUserNotificationsRef.current();
    } else {
      setUserNotifications([]);
      setUnreadNotificationsCount(0);
    }
    let debounceTimer: number | null = null;

    const triggerRefresh = () => {
      if (watchingRef.current) return;
      // Skip echoes of our own local mutations within the last 2 seconds.
      if (Date.now() - lastRefreshAtRef.current < 2_000) return;
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        handleCatalogMutatedRef.current();
      }, 300);
    };

    const unsubscribe = subscribeServerEvents({
      onEvent: (ev) => {
        if (ev.type === 'together.invites') {
          refreshTogetherInvitesRef.current();
          return;
        }
        if (ev.type === 'user.notifications') {
          if (notificationsEnabledRef.current) {
            refreshUserNotificationsRef.current();
          }
          return;
        }
        triggerRefresh();
      },
      onVisibilityResume: () => {
        refreshTogetherInvitesRef.current();
        if (notificationsEnabledRef.current) {
          refreshUserNotificationsRef.current();
        }
        if (!watchingRef.current) handleCatalogMutatedRef.current();
      },
    });

    return () => {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      unsubscribe();
    };
  }, [liveEventsActive, userId, notificationsEnabled]);

  // Removes a Continue Watching / Next Up card. Clearing an episode's progress alone would
  // bring its series straight back as Next Up, so episodes also hide the series from Next Up
  // until the user plays one of its episodes again.
  async function handleRemoveContinueWatching(item: MediaItemSummary) {
    const hadProgress = continueItems.some((e) => e.item.id === item.id);
    const seriesKey = item.kind === 'episode' ? item.series_title?.toLowerCase() : undefined;
    const sameSeries = (other: MediaItemSummary) =>
      !!seriesKey &&
      other.kind === 'episode' &&
      other.library_id === item.library_id &&
      other.series_title?.toLowerCase() === seriesKey;
    const nextContinue = continueItems.filter((e) => e.item.id !== item.id);
    const nextNextUp = nextUpItems.filter((e) => e.item.id !== item.id && !sameSeries(e.item));
    setContinueItems(nextContinue);
    setNextUpItems(nextNextUp);
    const cached = viewCache.getHome();
    if (cached) viewCache.setHome({ ...cached, continueItems: nextContinue, nextUpItems: nextNextUp });
    invalidateCatalogCache();
    try {
      await Promise.all([
        hadProgress ? api.clearProgress(item.id) : Promise.resolve(),
        seriesKey ? api.hideNextUp(item.id) : Promise.resolve(),
      ]);
    } catch {
      loadData({ force: true });
    }
  }

  async function handleRemoveWatchlist(item: MediaItemSummary) {
    setWatchlistItems((prev) => {
      const next = prev.filter((i) => i.id !== item.id);
      const cachedHome = viewCache.getHome();
      if (cachedHome) viewCache.setHome({ ...cachedHome, watchlistItems: next });
      const cachedList = viewCache.getMyList();
      if (cachedList) viewCache.setMyList({ ...cachedList, watchlistItems: next });
      return next;
    });
    invalidateCatalogCache();
    try {
      await api.removeFromWatchlist(item.id);
    } catch {
      loadData({ force: true });
    }
  }

  async function handleRemoveFavorite(item: MediaItemSummary) {
    setFavoriteItems((prev) => {
      const next = prev.filter((i) => i.id !== item.id);
      const cachedList = viewCache.getMyList();
      if (cachedList) viewCache.setMyList({ ...cachedList, favoriteItems: next });
      return next;
    });
    invalidateCatalogCache();
    try {
      await api.removeFromFavorites(item.id);
    } catch {
      loadData({ force: true });
    }
  }

  async function handleLogout() {
    await leaveTogether();
    await api.logout().catch(() => {});
    clearAllCaches();
    setUser(null);
    navigateTo({ kind: 'home' });
    bootstrap();
  }

  function handleProfileSwitched(nextUser: User) {
    void leaveTogether();
    clearAllCaches();
    librariesRef.current = [];
    setLibraries([]);
    setContinueItems([]);
    setNextUpItems([]);
    setWatchlistItems([]);
    setFavoriteItems([]);
    setHomeShelves([]);
    setGridState({ key: '', series: [], items: [] });
    setFacetsState({ libraryId: '', facets: null });
    setHeroItemId(null);
    setFavoritesOnly(false);
    setSearch('');
    setFilters({});
    setShowProfileSwitcher(false);
    setShowPrefs(false);
    setDetailRefreshKey((k) => k + 1);
    setUser(nextUser);
    navigateTo({ kind: 'home' });
  }

  if (booting || !systemInfo) {
    return (
      <div className="lune-backdrop min-h-screen flex items-center justify-center">
        <div className="flex items-center gap-3 text-ink-secondary text-sm">
          <LuneMark alt="Lune" className="w-7 h-7 animate-pulse" />
          <span>Connecting to Lune…</span>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <AuthScreen
        systemInfo={systemInfo}
        inviteToken={inviteToken}
        onClearInvite={() => {
          setInviteToken(undefined);
          window.history.replaceState({ lune: true }, '', '/');
        }}
        onAuthenticated={(u) => {
          setUser(u);
          setInviteToken(undefined);
          if (window.location.pathname.startsWith('/invite/')) {
            window.history.replaceState({ lune: true }, '', '/');
          }
          setSystemInfo({ ...systemInfo, setup_required: false });
        }}
      />
    );
  }

  if (user.totp_required && !user.totp_enabled) {
    return (
      <TotpEnrollmentScreen
        user={user}
        onCompleted={() => setUser({ ...user, totp_enabled: true })}
        onSignOut={handleLogout}
      />
    );
  }

  const activeGridKey = gridKeyFor(view, search, sort, filters, ratingSource);
  const cachedGrid = activeGridKey ? viewCache.getGrid(activeGridKey) : undefined;
  const libSeries =
    (activeGridKey && gridState.key === activeGridKey ? gridState.series : cachedGrid?.series) ?? [];
  const libItems =
    (activeGridKey && gridState.key === activeGridKey ? gridState.items : cachedGrid?.items) ?? [];
  const recentEntries =
    (activeGridKey && gridState.key === activeGridKey ? gridState.recent : cachedGrid?.recent) ?? [];
  const searchEntries = mergeByScore(libSeries, libItems);

  const activeLibrary =
    view.kind === 'library' ? libraries.find((l) => l.id === view.libraryId) ?? null : null;

  // Footer under paginated grids: an IntersectionObserver sentinel, a spinner while fetching,
  // and a manual retry if a page failed. Hidden on the anime "Series" tab (items aren't shown).
  const gridLoadMoreFooter =
    gridHasMore && !(activeLibrary?.kind === 'anime' && animeFilter === 'series') ? (
      <div ref={loadMoreSentinelRef} className="flex justify-center py-8 text-xs text-ink-secondary">
        {loadMoreFailed ? (
          <button
            type="button"
            onClick={() => loadMoreGridItems()}
            className="rounded-lg bg-surface border border-hairline hover:border-tone/35 px-3 py-1.5 font-medium text-ink transition-colors cursor-pointer"
          >
            Couldn’t load more titles — Retry
          </button>
        ) : (
          <span
            aria-live="polite"
            className={`inline-flex items-center gap-2 transition-opacity ${loadingMore ? 'opacity-100' : 'opacity-0'}`}
          >
            <span className="w-3.5 h-3.5 rounded-full border-2 border-tone/20 border-t-tone/70 animate-spin" />
            Loading more…
          </span>
        )}
      </div>
    ) : null;
  const activeFacets: LibraryFacets | null =
    view.kind === 'library'
      ? facetsState.libraryId === view.libraryId
        ? facetsState.facets
        : viewCache.getLibraryFacets(view.libraryId) ?? null
      : null;
  const combineNextUp = user?.preferences?.combine_next_up ?? true;

  const seriesKeyFor = (item: MediaItemSummary): string | null =>
    item.kind === 'episode' && item.series_title
      ? `${item.library_id}::${item.series_title.toLowerCase()}`
      : null;

  const combinedContinueEntries: {
    item: MediaItemSummary;
    progress?: PlaybackProgress;
    hasProgress: boolean;
    sortTime: number;
  }[] = (() => {
    if (!combineNextUp) return [];
    const candidates: {
      item: MediaItemSummary;
      progress?: PlaybackProgress;
      hasProgress: boolean;
      sortTime: number;
    }[] = [
      ...continueItems.map((entry) => ({
        item: entry.item,
        progress: entry.progress,
        hasProgress: entry.progress.position_ms > 0,
        sortTime:
          Date.parse(entry.progress.last_played_at ?? '') ||
          Date.parse(entry.item.created_at) ||
          0,
      })),
      ...nextUpItems.map((nu) => ({
        item: nu.item,
        hasProgress: false,
        sortTime:
          Date.parse(nu.activity_at ?? nu.last_played_at) || Date.parse(nu.item.created_at) || 0,
      })),
    ];
    candidates.sort((a, b) => b.sortTime - a.sortTime || Number(b.hasProgress) - Number(a.hasProgress));
    const seenIds = new Set<string>();
    const seenSeries = new Set<string>();
    const merged: typeof candidates = [];
    for (const entry of candidates) {
      if (seenIds.has(entry.item.id)) continue;
      const sk = seriesKeyFor(entry.item);
      if (sk && seenSeries.has(sk)) continue;
      seenIds.add(entry.item.id);
      if (sk) seenSeries.add(sk);
      merged.push(entry);
    }
    return merged;
  })();

  const separateNextUpItems: NextUpItem[] = (() => {
    if (combineNextUp) return [];
    const cwIds = new Set(continueItems.map((e) => e.item.id));
    const cwSeries = new Set(
      continueItems.map((e) => seriesKeyFor(e.item)).filter((k): k is string => k !== null),
    );
    return nextUpItems.filter((nu) => {
      if (cwIds.has(nu.item.id)) return false;
      const sk = seriesKeyFor(nu.item);
      return !sk || !cwSeries.has(sk);
    });
  })();
  const recentLibrary =
    view.kind === 'recent' ? libraries.find((l) => l.id === view.libraryId) ?? null : null;
  const activeNavLibId =
    view.kind === 'library'
      ? view.libraryId
      : view.kind === 'series'
        ? view.libraryId
        : view.kind === 'item'
          ? (view.initialItem?.library_id ?? viewCache.getItemDetail(view.itemId)?.library_id ?? '')
          : '';
  const isWatchView = view.kind === 'watch';
  const isSearching = search.trim() !== '' && (view.kind === 'home' || view.kind === 'library');
  const isFullBleedPage =
    view.kind === 'item' || view.kind === 'series' || view.kind === 'collection' || isWatchView;
  const requestsEnabled = Boolean(systemInfo.requests_enabled);
  const canAccessRequests = requestsEnabled && (user.role === 'admin' || user.can_request !== false);
  const collectionsEnabled = systemInfo.collections_enabled === true;
  const watchTogetherEnabled = systemInfo.watch_together_enabled !== false;

  const activeShellKey: string =
    view.kind === 'home' ||
    view.kind === 'mylist' ||
    view.kind === 'collections' ||
    view.kind === 'requests' ||
    view.kind === 'history' ||
    view.kind === 'together' ||
    view.kind === 'pair' ||
    view.kind === 'console'
      ? view.kind
      : view.kind === 'collection'
        ? 'collections'
        : activeNavLibId
          ? `library:${activeNavLibId}`
          : '';

  const upNextEntries: { item: MediaItemSummary; progress?: PlaybackProgress; isNextUp: boolean }[] = combineNextUp
    ? combinedContinueEntries.map((e) => ({ item: e.item, progress: e.progress, isNextUp: !e.hasProgress }))
    : [
        ...continueItems.map((e) => ({ item: e.item, progress: e.progress, isNextUp: false })),
        ...separateNextUpItems.map((e) => ({ item: e.item, isNextUp: true })),
      ];
  const openSeries = (ser: SeriesSummary) =>
    navigateTo({ kind: 'series', libraryId: ser.library_id, title: ser.title, initialSeries: ser });
  const openItem = (it: MediaItemSummary) => navigateTo({ kind: 'item', itemId: it.id, initialItem: it });
  // A series card for a batch of new episodes, otherwise the single item (an episode added on its own
  // shows its S01E05 · title line).
  const renderRecentCard = (entry: RecentlyAddedEntry) =>
    entry.type === 'series' ? (
      <SeriesCard
        series={entry.series}
        newEpisodeCount={entry.new_episode_count}
        watched={entry.watched}
        onSelect={openSeries}
      />
    ) : (
      <MediaCard item={entry.item} watched={entry.watched} onSelect={openItem} />
    );
  const renderRecentRow = (entry: RecentlyAddedEntry) =>
    entry.type === 'series' ? (
      <SeriesListRow key={recentEntryKey(entry)} series={entry.series} onSelect={openSeries} />
    ) : (
      <MediaListRow key={recentEntryKey(entry)} item={entry.item} onSelect={openItem} />
    );

  const heroFeature: HeroFeature | null = (() => {
    const featured = heroItemId ? upNextEntries.find((e) => e.item.id === heroItemId) : undefined;
    const entry = featured ?? upNextEntries[0];
    if (entry) return { kind: 'item', item: entry.item, progress: entry.progress, isNextUp: entry.isNextUp };
    for (const shelf of homeShelves) {
      const first = shelf.entries[0];
      if (!first) continue;
      const eyebrow = `New in ${shelf.library.name}`;
      return first.type === 'series'
        ? { kind: 'series', series: first.series, eyebrow }
        : { kind: 'item', item: first.item, eyebrow };
    }
    return null;
  })();
  const showHomeHero = view.kind === 'home' && !isSearching && heroFeature !== null;

  const pendingTogetherInvites = watchTogetherEnabled
    ? togetherInvites.filter((i) => i.room_id !== togetherRoom?.id)
    : [];

  const shellNav: ShellNavProps = {
    user,
    libraries,
    activeKey: activeShellKey,
    canAccessRequests,
    collectionsEnabled,
    watchTogetherEnabled,
    watchTogetherInviteCount: pendingTogetherInvites.length,
    notifications: notificationsEnabled
      ? {
          items: userNotifications,
          unreadCount: unreadNotificationsCount,
          togetherInvites: pendingTogetherInvites,
          onMarkRead: markNotificationRead,
          onMarkAllRead: markAllNotificationsRead,
          onDismiss: dismissNotification,
          onClearAll: clearAllNotifications,
          onNavigatePath: (path: string) => navigateTo(pathToView(path)),
          onAcceptTogetherInvite: acceptTogetherInvite,
          onDeclineTogetherInvite: declineTogetherInvite,
        }
      : undefined,
    hrefFor: (t: ShellTarget) => viewToPath(t),
    onNavigate: (t: ShellTarget) => navigateTo(t),
    onOpenSearch: () => setPaletteOpen(true),
    onOpenPreferences: () => setShowPrefs(true),
    onOpenProfileSwitcher: () => setShowProfileSwitcher(true),
    onSignOut: handleLogout,
    consoleNav:
      view.kind === 'console' && user.role === 'admin'
        ? { section: view.section, badges: consoleBadges }
        : undefined,
  };

  const iconClass = 'w-4 h-4';
  const paletteCommands: PaletteCommand[] = [
    { id: 'home', label: 'Home', icon: <Home className={iconClass} />, run: () => navigateTo({ kind: 'home' }) },
    {
      id: 'watchlist',
      label: 'My List',
      detail: 'Watchlist',
      icon: <Bookmark className={iconClass} />,
      run: () => navigateTo({ kind: 'mylist', tab: 'watchlist' }),
    },
    {
      id: 'favorites',
      label: 'Favorites',
      detail: 'My List',
      icon: <Heart className={iconClass} />,
      run: () => navigateTo({ kind: 'mylist', tab: 'favorites' }),
    },
    ...libraries.map(
      (lib): PaletteCommand => ({
        id: `library:${lib.id}`,
        label: lib.name,
        detail: 'Library',
        keywords: lib.kind,
        icon: <LibraryIcon kind={lib.kind} className={iconClass} />,
        run: () => navigateTo({ kind: 'library', libraryId: lib.id }),
      }),
    ),
    ...(collectionsEnabled
      ? [
          {
            id: 'collections',
            label: 'Collections',
            detail: 'Movie sagas and curated sets',
            keywords: 'sets sagas trilogies groups',
            icon: <FolderKanban className={iconClass} />,
            run: () => navigateTo({ kind: 'collections' }),
          },
        ]
      : []),
    ...(canAccessRequests
      ? [
          {
            id: 'requests',
            label: 'Requests',
            detail: 'Find and request something new',
            keywords: 'discover tmdb',
            icon: <Inbox className={iconClass} />,
            run: () => navigateTo({ kind: 'requests' }),
          },
        ]
      : []),
    {
      id: 'switch-profile',
      label: 'Switch Profile',
      detail: 'Change household profile',
      keywords: 'profile user account kids household pin',
      icon: <Users className={iconClass} />,
      run: () => setShowProfileSwitcher(true),
    },
    {
      id: 'settings',
      label: 'Settings',
      detail: 'Playback, audio & subtitles, appearance, account',
      keywords: 'preferences subtitle audio anime sub dub skip intro theme password 2fa totp pin import export',
      icon: <SlidersHorizontal className={iconClass} />,
      run: () => setShowPrefs(true),
    },
    {
      id: 'pair',
      label: 'Pair a device',
      detail: 'Enter the code shown on your TV or phone',
      keywords: 'tv apple device code',
      icon: <Smartphone className={iconClass} />,
      run: () => navigateTo({ kind: 'pair' }),
    },
    ...(watchTogetherEnabled
      ? [
          {
            id: 'together',
            label: 'Join Watch Together',
            detail: 'Enter a room code to watch in sync with others',
            keywords: 'watch party together sync friends room code',
            icon: <Users className={iconClass} />,
            run: () => navigateTo({ kind: 'together' }),
          } satisfies PaletteCommand,
        ]
      : []),
    ...(user.role === 'admin'
      ? CONSOLE_SECTIONS.map(
          ({ id: section, label, keywords }): PaletteCommand => ({
            id: `console:${section}`,
            label: section === 'overview' ? 'Console' : label,
            detail: section === 'overview' ? 'Server overview' : `Console › ${label}`,
            keywords: `console admin ${keywords}`,
            tag: 'Admin',
            icon: <Server className={iconClass} />,
            run: () => navigateTo({ kind: 'console', section }),
          }),
        )
      : []),
  ];

  return (
    <PosterBadgesContext.Provider value={user.preferences?.poster_badges ?? []}>
    <RatingSourcesContext.Provider
      value={{
        enabled: user.preferences?.rating_sources ?? DEFAULT_RATING_SOURCES,
        available: systemInfo.available_rating_sources ?? DEFAULT_AVAILABLE_RATING_SOURCES,
      }}
    >
    <div className="lune-backdrop min-h-dvh flex">
      {!isWatchView && <AppSidebar {...shellNav} />}

      <div className={`flex-1 min-w-0 flex flex-col ${isWatchView ? '' : MOBILE_TAB_BAR_PADDING}`}>
      {!isWatchView && <MobileTopBar {...shellNav} />}

      {/* Full-Bleed Detail Pages (Item / Series) */}
      {isFullBleedPage ? (
        <main className="flex-1 w-full">
          {view.kind === 'item' && (
            <ItemDetailPage
              key={view.itemId}
              itemId={view.itemId}
              initialItem={view.initialItem}
              isAdmin={user.role === 'admin'}
              collectionsEnabled={collectionsEnabled}
              refreshKey={detailRefreshKey}
              backLabel="Back"
              onBack={() => goBack({ kind: 'home' })}
              onPlay={(it, opts) => startPlayback(it, opts)}
              onWatchTogether={watchTogetherEnabled ? startTogether : undefined}
              onSelectItem={(it) => navigateTo({ kind: 'item', itemId: it.id, initialItem: it })}
              onSelectSeries={(libraryId, title, initialSeries) =>
                goToTargetOrBack({ kind: 'series', libraryId, title, initialSeries })
              }
              onSelectCollection={(collectionId) =>
                navigateTo({ kind: 'collection', collectionId })
              }
              onDiscover={(filter: DiscoverFilter) =>
                navigateTo({ kind: 'discover', filterKind: filter.kind, value: filter.value })
              }
              onMetadataUpdated={handleCatalogMutated}
            />
          )}
          {view.kind === 'collection' && (
            collectionsEnabled ? (
              <CollectionDetailPage
                key={view.collectionId}
                collectionId={view.collectionId}
                isAdmin={user.role === 'admin'}
                onBack={() => goBack({ kind: 'collections' })}
                onSelectItem={(it) => navigateTo({ kind: 'item', itemId: it.id, initialItem: it })}
                onDeleted={() => navigateTo({ kind: 'collections' })}
              />
            ) : (
              <div className="max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-12 py-12">
                <div className="rounded-2xl bg-surface/60 border border-tone/[0.08] p-12 text-center space-y-2">
                  <div className="text-sm font-medium text-ink">Collections are disabled</div>
                  <p className="text-xs text-ink-secondary">
                    Collections are currently turned off on this server.
                  </p>
                </div>
              </div>
            )
          )}
          {view.kind === 'series' && (
            <SeriesDetailPage
              key={`${view.libraryId}:${view.title}`}
              libraryId={view.libraryId}
              title={view.title}
              initialSeries={view.initialSeries}
              isAdmin={user.role === 'admin'}
              backLabel="Back"
              onBack={() => goBack({ kind: 'library', libraryId: view.libraryId })}
              onSelectEpisode={(ep) => navigateTo({ kind: 'item', itemId: ep.id, initialItem: ep })}
              onPlayEpisode={(ep) => startPlayback(ep)}
              onWatchTogether={watchTogetherEnabled ? startTogether : undefined}
              onSelectSeries={(libraryId, title, initialSeries) =>
                navigateTo({ kind: 'series', libraryId, title, initialSeries })
              }
              onDiscover={(filter: DiscoverFilter) =>
                navigateTo({ kind: 'discover', filterKind: filter.kind, value: filter.value })
              }
              onMetadataUpdated={handleCatalogMutated}
            />
          )}
        </main>
      ) : (
        <>
        {showHomeHero && heroFeature && (
          <HomeHero
            feature={heroFeature}
            onPlay={(it) => startPlayback(it)}
            onOpenItem={(it) => navigateTo({ kind: 'item', itemId: it.id, initialItem: it })}
            onOpenSeries={(ser) =>
              navigateTo({ kind: 'series', libraryId: ser.library_id, title: ser.title, initialSeries: ser })
            }
          />
        )}
        {/* Standard Padded Container Views */}
        <main
          className={`flex-1 w-full mx-auto px-4 sm:px-6 lg:px-12 ${
            // The console is a working surface: let it use the whole window.
            view.kind === 'console' ? '' : 'max-w-[1600px] '
          }${
            showHomeHero ? 'pt-2 pb-5 sm:pb-8' : 'py-5 sm:py-8'
          }`}
        >
          {view.kind === 'console' && user.role === 'admin' && (
            <AdminConsole
              section={view.section}
              onSectionChange={(sec) => navigateTo({ kind: 'console', section: sec })}
              insight={view.insight}
              onOpenInsight={(insight) =>
                insight
                  ? navigateTo({ kind: 'console', section: 'insights', insight })
                  : goToTargetOrBack({ kind: 'console', section: 'insights' })
              }
              onOpenInLibrary={openInsightInLibrary}
              onBadgesChange={setConsoleBadges}
              currentUserId={user.id}
              libraries={libraries}
              publicUrl={systemInfo.public_url}
              onLibrariesChanged={handleCatalogMutated}
              onRequestsConfigChange={(enabled) =>
                setSystemInfo((prev) => (prev ? { ...prev, requests_enabled: enabled } : prev))
              }
              onCollectionsConfigChange={(enabled) =>
                setSystemInfo((prev) => (prev ? { ...prev, collections_enabled: enabled } : prev))
              }
              onRatingsSourcesChange={(sources) =>
                setSystemInfo((prev) => (prev ? { ...prev, available_rating_sources: sources } : prev))
              }
              onNetworkConfigChange={(cfg) =>
                setSystemInfo((prev) => {
                  if (!prev) return prev;
                  const liveMode = cfg.restart_required
                    ? cfg.active_edge_mode || cfg.edge_mode
                    : cfg.edge_mode;
                  let livePublicUrl: string | undefined;
                  if (liveMode === 'acme') {
                    livePublicUrl = cfg.domain?.trim() ? `https://${cfg.domain.trim()}` : undefined;
                  } else if (liveMode === 'proxy' || liveMode === 'tailscale') {
                    livePublicUrl = cfg.public_url?.trim() || undefined;
                  } else {
                    livePublicUrl = undefined;
                  }
                  return {
                    ...prev,
                    edge_mode: liveMode,
                    public_url: livePublicUrl,
                  };
                })
              }
            />
          )}

          {view.kind === 'collections' && (
            collectionsEnabled ? (
              <CollectionsPage
                isAdmin={user.role === 'admin'}
                onSelectCollection={(collectionId) =>
                  navigateTo({ kind: 'collection', collectionId })
                }
              />
            ) : (
              <div className="rounded-2xl bg-surface/60 border border-tone/[0.08] p-12 text-center space-y-2">
                <div className="text-sm font-medium text-ink">Collections are disabled</div>
                <p className="text-xs text-ink-secondary">
                  Collections are currently turned off on this server.
                </p>
              </div>
            )
          )}

          {view.kind === 'history' && !view.insight && (
            <div className="space-y-6">
              <div>
                <h1 className="text-2xl font-semibold text-ink">Watch history</h1>
                <p className="text-sm text-ink-secondary mt-1">
                  What you've watched on this profile, and how much.
                </p>
              </div>
              <WatchInsights scope="me" onOpenTitle={(insight) => navigateTo({ kind: 'history', insight })} />
            </div>
          )}

          {view.kind === 'history' && view.insight && (
            <InsightsDetail
              scope="me"
              subject={view.insight}
              backLabel="Watch history"
              onBack={() => goToTargetOrBack({ kind: 'history' })}
              onOpenTitle={(insight) => navigateTo({ kind: 'history', insight })}
              onOpenInLibrary={openInsightInLibrary}
            />
          )}

          {view.kind === 'requests' && (
            canAccessRequests ? (
              <RequestsPage
                isAdmin={user.role === 'admin'}
                currentUserId={user.id}
                onSelectItem={(itemId) => navigateTo({ kind: 'item', itemId })}
                onSelectSeries={(libraryId, title) =>
                  navigateTo({ kind: 'series', libraryId, title })
                }
              />
            ) : (
              <div className="rounded-2xl bg-surface/60 border border-tone/[0.08] p-12 text-center space-y-2">
                <div className="text-sm font-medium text-ink">Requests are not available</div>
                <p className="text-xs text-ink-secondary">
                  Media requests are currently disabled on this server or for your account.
                </p>
              </div>
            )
          )}

          {view.kind === 'pair' && <DevicePair publicUrl={systemInfo.public_url} />}

          {view.kind === 'together' && (
            <div className="max-w-2xl mx-auto space-y-5">
              <WatchTogetherJoin key={view.code ?? ''} initialCode={view.code} onJoined={joinTogether} />
              <WatchTogetherPendingInvites
                invites={togetherInvites}
                onAccept={acceptTogetherInvite}
                onDecline={declineTogetherInvite}
              />
              {systemInfo.watch_together_enabled !== false && <WatchTogetherPeople />}
            </div>
          )}

          {isSearching && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h1 className="text-sm font-semibold text-ink">
                  Search results for <span className="text-ink">“{search.trim()}”</span>
                  {activeLibrary ? ` in ${activeLibrary.name}` : ''}
                </h1>
                <div className="flex items-center gap-2.5">
                  <ViewModeToggle mode={viewMode} onChange={setViewMode} />
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    className="text-xs text-ink-secondary hover:text-ink cursor-pointer"
                  >
                    Clear search
                  </button>
                </div>
              </div>

              {libSeries.length === 0 && libItems.length === 0 ? (
                <div className="rounded-2xl bg-surface/60 border border-tone/[0.08] p-12 text-center text-xs text-ink-secondary">
                  No matching titles found.
                </div>
              ) : viewMode === 'list' ? (
                <div className="flex flex-col gap-2">
                  {searchEntries.map((entry) =>
                    entry.kind === 'series' ? (
                      <SeriesListRow
                        key={`${entry.series.library_id}:${entry.series.title}`}
                        series={entry.series}
                        onSelect={(ser) =>
                          navigateTo({
                            kind: 'series',
                            libraryId: ser.library_id,
                            title: ser.title,
                            initialSeries: ser,
                          })
                        }
                      />
                    ) : (
                      <MediaListRow
                        key={entry.item.id}
                        item={entry.item}
                        onSelect={(it) => navigateTo({ kind: 'item', itemId: it.id, initialItem: it })}
                      />
                    ),
                  )}
                </div>
              ) : (
                <div className="lune-poster-grid">
                  {searchEntries.map((entry) =>
                    entry.kind === 'series' ? (
                      <SeriesCard
                        key={`${entry.series.library_id}:${entry.series.title}`}
                        series={entry.series}
                        onSelect={(ser) =>
                          navigateTo({
                            kind: 'series',
                            libraryId: ser.library_id,
                            title: ser.title,
                            initialSeries: ser,
                          })
                        }
                      />
                    ) : (
                      <MediaCard
                        key={entry.item.id}
                        item={entry.item}
                        onSelect={(it) => navigateTo({ kind: 'item', itemId: it.id, initialItem: it })}
                      />
                    ),
                  )}
                </div>
              )}
            </div>
          )}

          {view.kind === 'home' && !isSearching && (
            <div className="space-y-10">
              {combineNextUp ? (
                combinedContinueEntries.length > 0 && (
                  <MediaShelf
                    itemCount={combinedContinueEntries.length}
                    onLeadingItemChange={(i) => {
                      const entry = combinedContinueEntries[i];
                      if (entry) featureInHero(entry.item);
                    }}
                    header={
                      <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink">
                        Continue Watching
                      </h2>
                    }
                  >
                    {combinedContinueEntries.map((entry) => (
                      <div key={entry.item.id} className={BACKDROP_CARD_CLASS}>
                        <BackdropCard
                          item={entry.item}
                          progress={entry.progress}
                          isNextUp={!entry.hasProgress}
                          onSelect={(it) =>
                            navigateTo({ kind: 'item', itemId: it.id, initialItem: it })
                          }
                          onFeature={featureInHero}
                          onRemove={handleRemoveContinueWatching}
                          removeLabel="Remove from Continue Watching"
                        />
                      </div>
                    ))}
                  </MediaShelf>
                )
              ) : (
                <>
                  {continueItems.length > 0 && (
                    <MediaShelf
                      itemCount={continueItems.length}
                      onLeadingItemChange={(i) => {
                        const entry = continueItems[i];
                        if (entry) featureInHero(entry.item);
                      }}
                      header={
                        <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink">
                          Continue Watching
                        </h2>
                      }
                    >
                      {continueItems.map((entry) => (
                        <div key={entry.item.id} className={BACKDROP_CARD_CLASS}>
                          <BackdropCard
                            item={entry.item}
                            progress={entry.progress}
                            onSelect={(it) =>
                              navigateTo({ kind: 'item', itemId: it.id, initialItem: it })
                            }
                            onFeature={featureInHero}
                            onRemove={handleRemoveContinueWatching}
                            removeLabel="Remove from Continue Watching"
                          />
                        </div>
                      ))}
                    </MediaShelf>
                  )}

                  {separateNextUpItems.length > 0 && (
                    <MediaShelf
                      itemCount={separateNextUpItems.length}
                      onLeadingItemChange={(i) => {
                        const entry = separateNextUpItems[i];
                        if (entry) featureInHero(entry.item);
                      }}
                      header={
                        <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink">
                          Next Up
                        </h2>
                      }
                    >
                      {separateNextUpItems.map((entry) => (
                        <div key={entry.item.id} className={BACKDROP_CARD_CLASS}>
                          <BackdropCard
                            item={entry.item}
                            isNextUp
                            onSelect={(it) =>
                              navigateTo({ kind: 'item', itemId: it.id, initialItem: it })
                            }
                            onFeature={featureInHero}
                            onRemove={handleRemoveContinueWatching}
                            removeLabel="Remove from Next Up"
                          />
                        </div>
                      ))}
                    </MediaShelf>
                  )}
                </>
              )}

              {watchlistItems.length > 0 && (
                <MediaShelf
                  itemCount={watchlistItems.length}
                  header={
                    <button
                      type="button"
                      onClick={() => navigateTo({ kind: 'mylist', tab: 'watchlist' })}
                      className="group inline-flex items-center gap-1 text-lg font-semibold tracking-[-0.02em] text-ink hover:text-ink transition-colors cursor-pointer"
                    >
                      <span>My Watchlist</span>
                      <ChevronRight className="w-4 h-4 text-ink-secondary group-hover:text-ink group-hover:translate-x-0.5 transition-all" />
                    </button>
                  }
                >
                  {watchlistItems.slice(0, 15).map((item) => (
                    <div key={item.id} className={SHELF_CARD_CLASS}>
                      <MediaCard
                        item={item}
                        onSelect={(it) =>
                          navigateTo({ kind: 'item', itemId: it.id, initialItem: it })
                        }
                        onRemove={handleRemoveWatchlist}
                        removeLabel="Remove from Watchlist"
                      />
                    </div>
                  ))}
                </MediaShelf>
              )}

              {libraries.length === 0 ? (
                homeLoading ? (
                  <div className="py-16 flex items-center justify-center gap-3 text-sm text-ink-secondary">
                    <LuneMark alt="Lune" className="w-6 h-6 animate-pulse" />
                    <span>Loading your library…</span>
                  </div>
                ) : (
                  <div className="rounded-2xl bg-surface/60 border border-tone/[0.08] p-12 text-center flex flex-col items-center">
                    <div className="w-12 h-12 rounded-2xl bg-elevated flex items-center justify-center text-ink mb-4">
                      <FolderOpen className="w-6 h-6" />
                    </div>
                    <h3 className="text-base font-semibold text-ink">Your universe is ready</h3>
                    <p className="text-xs text-ink-secondary mt-1 max-w-sm">
                      Register a media folder in the Console to scan your movies, shows, anime, or music.
                    </p>
                    {user.role === 'admin' && (
                      <button
                        type="button"
                        onClick={() => navigateTo({ kind: 'console', section: 'libraries' })}
                        className="mt-5 rounded-lg bg-accent hover:bg-accent-hover text-on-accent font-semibold text-xs px-4 py-2 transition-colors cursor-pointer"
                      >
                        Configure Libraries
                      </button>
                    )}
                  </div>
                )
              ) : homeShelves.length === 0 && homeLoading ? (
                <div className="py-16 flex items-center justify-center gap-3 text-sm text-ink-secondary">
                  <LuneMark alt="Lune" className="w-6 h-6 animate-pulse" />
                  <span>Loading your library…</span>
                </div>
              ) : (
                homeShelves.map(({ library, entries }) => {
                  const count = entries.length;
                  if (count === 0) return null;
                  return (
                    <MediaShelf
                      key={library.id}
                      itemCount={count}
                      header={
                        <button
                          type="button"
                          onClick={() => navigateTo({ kind: 'recent', libraryId: library.id })}
                          className="group inline-flex items-center gap-1 text-lg font-semibold tracking-[-0.02em] text-ink hover:text-ink transition-colors cursor-pointer"
                        >
                          <span>Recently Added in {library.name}</span>
                          <ChevronRight className="w-4 h-4 text-ink-secondary group-hover:text-ink group-hover:translate-x-0.5 transition-all" />
                        </button>
                      }
                    >
                      {entries.map((entry) => (
                        <div key={recentEntryKey(entry)} className={SHELF_CARD_CLASS}>
                          {renderRecentCard(entry)}
                        </div>
                      ))}
                    </MediaShelf>
                  );
                })
              )}
            </div>
          )}

          {view.kind === 'mylist' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-tone/[0.08]">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-surface border border-tone/10 flex items-center justify-center text-ink">
                    {view.tab === 'favorites' ? (
                      <Heart className="w-5 h-5 text-danger" />
                    ) : (
                      <Bookmark className="w-5 h-5 text-ink" />
                    )}
                  </div>
                  <div>
                    <h1 className="text-xl font-semibold text-ink tracking-tight">
                      {view.tab === 'favorites' ? 'Favorites' : 'My Watchlist'}
                    </h1>
                    <div className="text-xs tabular-nums text-ink-secondary">
                      {(view.tab === 'favorites' ? favoriteItems.length : watchlistItems.length)}{' '}
                      {(view.tab === 'favorites' ? favoriteItems.length : watchlistItems.length) === 1
                        ? 'title'
                        : 'titles'}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2.5">
                  <ViewModeToggle mode={viewMode} onChange={setViewMode} />

                  <div className="inline-flex items-center h-8 rounded-lg bg-surface border border-hairline p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => navigateTo({ kind: 'mylist', tab: 'watchlist' })}
                      className={`inline-flex items-center gap-1.5 h-full px-3 rounded-md font-medium transition-colors cursor-pointer ${
                        view.tab === 'watchlist'
                          ? 'bg-tone/12 text-ink'
                          : 'text-ink-secondary hover:text-ink'
                      }`}
                    >
                      <Bookmark className="w-3.5 h-3.5" />
                      Watchlist
                      <span className="tabular-nums text-[10px] opacity-70">{watchlistItems.length}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => navigateTo({ kind: 'mylist', tab: 'favorites' })}
                      className={`inline-flex items-center gap-1.5 h-full px-3 rounded-md font-medium transition-colors cursor-pointer ${
                        view.tab === 'favorites'
                          ? 'bg-danger/20 text-ink'
                          : 'text-ink-secondary hover:text-ink'
                      }`}
                    >
                      <Heart className="w-3.5 h-3.5" />
                      Favorites
                      <span className="tabular-nums text-[10px] opacity-70">{favoriteItems.length}</span>
                    </button>
                  </div>
                </div>
              </div>

              {(view.tab === 'favorites' ? favoriteItems : watchlistItems).length === 0 ? (
                <div className="rounded-2xl bg-surface/60 border border-tone/[0.08] p-12 text-center flex flex-col items-center">
                  <div className="w-11 h-11 rounded-2xl bg-elevated flex items-center justify-center text-ink mb-3">
                    {view.tab === 'favorites' ? (
                      <Heart className="w-5 h-5 text-danger" />
                    ) : (
                      <Bookmark className="w-5 h-5 text-ink" />
                    )}
                  </div>
                  <div className="text-sm font-medium text-ink">
                    {view.tab === 'favorites' ? 'No favorites yet' : 'Your watchlist is empty'}
                  </div>
                  <p className="text-xs text-ink-secondary mt-1 max-w-sm">
                    {view.tab === 'favorites'
                      ? 'Mark movies or episodes with the heart button on their detail page to collect your favorites here.'
                      : 'Add movies or episodes to your watchlist from their detail page to keep track of what you want to watch next.'}
                  </p>
                </div>
              ) : viewMode === 'list' ? (
                <div className="flex flex-col gap-2">
                  {(view.tab === 'favorites' ? favoriteItems : watchlistItems).map((item) => (
                    <MediaListRow
                      key={item.id}
                      item={item}
                      onSelect={(it) =>
                        navigateTo({ kind: 'item', itemId: it.id, initialItem: it })
                      }
                      onRemove={view.tab === 'favorites' ? handleRemoveFavorite : handleRemoveWatchlist}
                      removeLabel={
                        view.tab === 'favorites' ? 'Remove from Favorites' : 'Remove from Watchlist'
                      }
                    />
                  ))}
                </div>
              ) : (
                <div className="lune-poster-grid">
                  {(view.tab === 'favorites' ? favoriteItems : watchlistItems).map((item) => (
                    <MediaCard
                      key={item.id}
                      item={item}
                      onSelect={(it) =>
                        navigateTo({ kind: 'item', itemId: it.id, initialItem: it })
                      }
                      onRemove={view.tab === 'favorites' ? handleRemoveFavorite : handleRemoveWatchlist}
                      removeLabel={
                        view.tab === 'favorites' ? 'Remove from Favorites' : 'Remove from Watchlist'
                      }
                    />
                  ))}
                </div>
              )}
            </div>
          )}

          {view.kind === 'recent' && recentLibrary && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-tone/[0.08]">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => goBack({ kind: 'home' })}
                    aria-label="Back"
                    className="w-9 h-9 rounded-xl bg-surface border border-tone/10 flex items-center justify-center text-ink-secondary hover:text-ink hover:border-accent/45 transition-colors cursor-pointer"
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                  <div className="w-10 h-10 rounded-xl bg-surface border border-tone/10 flex items-center justify-center text-ink">
                    <LibraryIcon kind={recentLibrary.kind} className="w-5 h-5" />
                  </div>
                  <div>
                    <h1 className="text-xl font-semibold text-ink tracking-tight">
                      Recently Added in {recentLibrary.name}
                    </h1>
                    <div className="text-xs tabular-nums text-ink-secondary">
                      Latest {recentEntries.length}{' '}
                      {recentEntries.length === 1 ? 'addition' : 'additions'}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2.5">
                  <ViewModeToggle mode={viewMode} onChange={setViewMode} />
                  <button
                    type="button"
                    onClick={() => navigateTo({ kind: 'library', libraryId: recentLibrary.id })}
                    className="inline-flex items-center gap-1 rounded-lg bg-surface border border-hairline hover:border-accent/50 px-3 py-1.5 text-xs font-medium text-ink hover:text-ink transition-colors cursor-pointer"
                  >
                    <span>Browse all {recentLibrary.name}</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {recentEntries.length === 0 ? (
                <div className="rounded-2xl bg-surface/60 border border-tone/[0.08] p-12 text-center text-xs text-ink-secondary">
                  No indexed media in {recentLibrary.name} yet. Run a scan in Console.
                </div>
              ) : viewMode === 'list' ? (
                <div className="flex flex-col gap-2">{recentEntries.map(renderRecentRow)}</div>
              ) : (
                <div className="lune-poster-grid">
                  {recentEntries.map((entry) => (
                    <Fragment key={recentEntryKey(entry)}>{renderRecentCard(entry)}</Fragment>
                  ))}
                </div>
              )}
            </div>
          )}

          {view.kind === 'discover' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-tone/[0.08]">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => goBack({ kind: 'home' })}
                    aria-label="Back"
                    className="w-9 h-9 rounded-xl bg-surface border border-tone/10 flex items-center justify-center text-ink-secondary hover:text-ink hover:border-tone/25 transition-colors cursor-pointer"
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                  <div>
                    <div className="text-[10px] font-semibold uppercase tracking-[0.12em] text-ink-muted">
                      {view.filterKind === 'genre'
                        ? 'Genre'
                        : view.filterKind === 'studio'
                          ? 'Studio'
                          : 'Cast & Crew'}
                    </div>
                    <h1 className="text-xl font-semibold text-ink tracking-tight">{view.value}</h1>
                    <div className="text-xs tabular-nums text-ink-secondary">
                      {libSeries.length + libItems.length}
                      {gridHasMore ? '+' : ''}{' '}
                      {libSeries.length + libItems.length === 1 && !gridHasMore ? 'title' : 'titles'} in your
                      library
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2.5">
                  <ViewModeToggle mode={viewMode} onChange={setViewMode} />
                  <select
                    value={sort}
                    onChange={(e) => setSort(e.target.value as SortOption)}
                    aria-label="Sort titles"
                    className="h-8 rounded-lg bg-surface border border-hairline px-2.5 text-base sm:text-xs text-ink focus:outline-none focus:border-tone/50 cursor-pointer"
                  >
                    <option value="title">Title (A–Z)</option>
                    <option value="recent">Recently Added</option>
                    <option value="year">Release Year</option>
                    <option value="rating">Highest Rated</option>
                  </select>
                </div>
              </div>

              {libSeries.length === 0 && libItems.length === 0 ? (
                <div className="rounded-2xl bg-surface/60 border border-tone/[0.08] p-12 text-center text-xs text-ink-secondary">
                  No matching titles found in your libraries.
                </div>
              ) : viewMode === 'list' ? (
                <div className="flex flex-col gap-2">
                  {libSeries.map((s) => (
                    <SeriesListRow
                      key={`${s.library_id}:${s.title}`}
                      series={s}
                      onSelect={(ser) =>
                        navigateTo({
                          kind: 'series',
                          libraryId: ser.library_id,
                          title: ser.title,
                          initialSeries: ser,
                        })
                      }
                    />
                  ))}
                  {libItems.map((item) => (
                    <MediaListRow
                      key={item.id}
                      item={item}
                      onSelect={(it) =>
                        navigateTo({ kind: 'item', itemId: it.id, initialItem: it })
                      }
                    />
                  ))}
                </div>
              ) : (
                <div className="lune-poster-grid">
                  {libSeries.map((s) => (
                    <SeriesCard
                      key={`${s.library_id}:${s.title}`}
                      series={s}
                      onSelect={(ser) =>
                        navigateTo({
                          kind: 'series',
                          libraryId: ser.library_id,
                          title: ser.title,
                          initialSeries: ser,
                        })
                      }
                    />
                  ))}
                  {libItems.map((item) => (
                    <MediaCard
                      key={item.id}
                      item={item}
                      onSelect={(it) =>
                        navigateTo({ kind: 'item', itemId: it.id, initialItem: it })
                      }
                    />
                  ))}
                </div>
              )}
              {gridLoadMoreFooter}
            </div>
          )}

          {view.kind === 'library' && activeLibrary && !isSearching && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-tone/[0.08]">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-surface border border-tone/10 flex items-center justify-center text-ink">
                    <LibraryIcon kind={activeLibrary.kind} className="w-5 h-5" />
                  </div>
                  <div>
                    <h1 className="text-xl font-semibold text-ink tracking-tight">
                      {activeLibrary.name}
                    </h1>
                    <div className="text-xs tabular-nums text-ink-secondary">
                      {activeLibrary.kind === 'shows'
                        ? `${libSeries.length} series · ${activeLibrary.item_count} episodes`
                        : activeLibrary.kind === 'anime'
                          ? [
                              libSeries.length > 0
                                ? `${libSeries.length} ${libSeries.length === 1 ? 'series' : 'series'}`
                                : null,
                              libItems.length > 0
                                ? (() => {
                                    const films =
                                      (gridState.key === activeGridKey
                                        ? gridState.itemsTotal
                                        : cachedGrid?.itemsTotal) ?? libItems.length;
                                    return `${films} ${films === 1 ? 'film' : 'films'}`;
                                  })()
                                : null,
                              `${activeLibrary.item_count} ${activeLibrary.item_count === 1 ? 'file' : 'files'}`,
                            ]
                              .filter(Boolean)
                              .join(' · ')
                          : `${activeLibrary.item_count} ${activeLibrary.item_count === 1 ? 'item' : 'items'}`}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  {activeLibrary.kind === 'anime' && libSeries.length > 0 && libItems.length > 0 && (
                    <div className="inline-flex items-center h-8 rounded-lg bg-surface border border-hairline p-0.5 text-xs">
                      {(['all', 'series', 'movies'] as const).map((tab) => (
                        <button
                          key={tab}
                          type="button"
                          onClick={() => setAnimeFilter(tab)}
                          className={`inline-flex items-center h-full px-2.5 rounded-md font-medium transition-colors cursor-pointer ${
                            animeFilter === tab
                              ? 'bg-tone/12 text-ink'
                              : 'text-ink-secondary hover:text-ink'
                          }`}
                        >
                          {tab === 'all' ? 'All' : tab === 'series' ? 'Series' : 'Films'}
                        </button>
                      ))}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => setFavoritesOnly((v) => !v)}
                    className={`inline-flex items-center gap-1.5 h-8 rounded-lg border px-3 text-xs font-medium transition-colors cursor-pointer ${
                      favoritesOnly
                        ? 'bg-danger/15 border-danger/50 text-danger'
                        : 'bg-surface border-hairline text-ink-secondary hover:text-ink hover:border-danger/40'
                    }`}
                  >
                    <Heart className={`w-3.5 h-3.5 ${favoritesOnly ? 'fill-current' : ''}`} />
                    Favorites
                  </button>

                  <ViewModeToggle mode={viewMode} onChange={setViewMode} />

                  <select
                    value={sort}
                    onChange={(e) => setSort(e.target.value as SortOption)}
                    aria-label="Sort titles"
                    className="h-8 rounded-lg bg-surface border border-hairline px-2.5 text-base sm:text-xs text-ink focus:outline-none focus:border-tone/50 cursor-pointer"
                  >
                    <option value="title">Title (A–Z)</option>
                    <option value="recent">Recently Added</option>
                    <option value="year">Release Year</option>
                    <option value="rating">Highest Rated</option>
                  </select>
                </div>
              </div>

              <LibraryFilterBar
                facets={activeFacets}
                filters={filters}
                onChange={setFilters}
                onReset={() => setFilters({})}
              />

              {(() => {
                const activeFilterCount = countActiveFilters(filters);
                const favIdSet = favoritesOnly ? new Set(favoriteItems.map((f) => f.id)) : null;
                const favSeriesSet = favoritesOnly
                  ? new Set(
                      favoriteItems
                        .filter((f) => f.series_title)
                        .map((f) => `${f.library_id}:${f.series_title!.toLowerCase()}`),
                    )
                  : null;
                const visibleSeries =
                  activeLibrary.kind !== 'anime' || animeFilter !== 'movies'
                    ? favSeriesSet
                      ? libSeries.filter((s) =>
                          favSeriesSet.has(`${s.library_id}:${s.title.toLowerCase()}`),
                        )
                      : libSeries
                    : [];
                const visibleItems =
                  activeLibrary.kind !== 'anime' || animeFilter !== 'series'
                    ? favIdSet
                      ? libItems.filter((it) => favIdSet.has(it.id))
                      : libItems
                    : [];

                if (visibleSeries.length === 0 && visibleItems.length === 0) {
                  return (
                    <div className="rounded-2xl bg-surface/60 border border-tone/[0.08] p-12 text-center space-y-3">
                      <div className="text-xs text-ink-secondary">
                        {favoritesOnly
                          ? `No favorites in ${activeLibrary.name} yet.`
                          : activeFilterCount > 0
                            ? `No titles match the active filters in ${activeLibrary.name}.`
                            : `No indexed media in ${activeLibrary.name} yet. Run a scan in Console.`}
                      </div>
                      {activeFilterCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setFilters({})}
                          className="rounded-lg bg-surface border border-hairline hover:border-tone/35 px-3 py-1.5 text-xs font-medium text-ink transition-colors cursor-pointer"
                        >
                          Clear filters
                        </button>
                      )}
                    </div>
                  );
                }

                if (viewMode === 'list') {
                  return (
                    <div className="flex flex-col gap-2">
                      {visibleSeries.map((s) => (
                        <SeriesListRow
                          key={`${s.library_id}:${s.title}`}
                          series={s}
                          onSelect={(ser) =>
                            navigateTo({
                              kind: 'series',
                              libraryId: ser.library_id,
                              title: ser.title,
                              initialSeries: ser,
                            })
                          }
                        />
                      ))}
                      {visibleItems.map((item) => (
                        <MediaListRow
                          key={item.id}
                          item={item}
                          onSelect={(it) =>
                            navigateTo({ kind: 'item', itemId: it.id, initialItem: it })
                          }
                        />
                      ))}
                    </div>
                  );
                }

                return (
                  <div className="lune-poster-grid">
                    {visibleSeries.map((s) => (
                      <SeriesCard
                        key={`${s.library_id}:${s.title}`}
                        series={s}
                        onSelect={(ser) =>
                          navigateTo({
                            kind: 'series',
                            libraryId: ser.library_id,
                            title: ser.title,
                            initialSeries: ser,
                          })
                        }
                      />
                    ))}
                    {visibleItems.map((item) => (
                      <MediaCard
                        key={item.id}
                        item={item}
                        onSelect={(it) =>
                          navigateTo({ kind: 'item', itemId: it.id, initialItem: it })
                        }
                      />
                    ))}
                  </div>
                );
              })()}
              {gridLoadMoreFooter}
            </div>
          )}
        </main>
        </>
      )}
      </div>

      {!isWatchView && <MobileTabBar {...shellNav} />}

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        libraries={libraries}
        activeLibrary={activeLibrary}
        collectionsEnabled={collectionsEnabled}
        commands={paletteCommands}
        onSelectSeries={(ser) =>
          navigateTo({ kind: 'series', libraryId: ser.library_id, title: ser.title, initialSeries: ser })
        }
        onSelectItem={(it) => navigateTo({ kind: 'item', itemId: it.id, initialItem: it })}
        onSelectCollection={(collectionId) =>
          navigateTo({ kind: 'collection', collectionId })
        }
        onShowAllResults={(q, libraryId) => {
          if (libraryId) {
            if (view.kind !== 'library' || view.libraryId !== libraryId) {
              navigateTo({ kind: 'library', libraryId });
            }
          } else if (view.kind !== 'home') {
            navigateTo({ kind: 'home' });
          }
          setSearch(q);
        }}
      />

      {view.kind === 'watch' && (
        <TheaterPlayer
          key={view.itemId}
          itemId={view.itemId}
          initialItem={view.initialItem ?? viewCache.getItemDetail(view.itemId) ?? undefined}
          launchOptions={view.launchOptions}
          userPreferences={user.preferences}
          onPreferencesSaved={(preferences) =>
            setUser((prev) => (prev ? { ...prev, preferences } : prev))
          }
          onClose={() => {
            setDetailRefreshKey((k) => k + 1);
            goBack({ kind: 'item', itemId: view.itemId, initialItem: view.initialItem });
          }}
          onSelectItem={(next) => {
            const nextView: View = { kind: 'watch', itemId: next.id, initialItem: next };
            const state = window.history.state as LuneHistoryState | null;
            window.history.replaceState(
              { lune: true, entryId: currentEntryIdRef.current, prevPath: state?.prevPath } satisfies LuneHistoryState,
              '',
              viewToPath(nextView),
            );
            setView(nextView);
          }}
          onProgressUpdated={() => {
            handleCatalogMutated();
            setDetailRefreshKey((k) => k + 1);
          }}
          together={together}
          publicUrl={systemInfo.public_url}
          onLeaveTogether={() => void leaveTogether()}
        />
      )}

      {showPrefs && (
        <PreferencesModal
          displayName={user.display_name}
          username={user.username}
          avatarUrl={user.avatar_url}
          avatarIcon={user.avatar_icon}
          initialPrefs={user.preferences}
          isManaged={Boolean(user.is_managed)}
          serverVersion={systemInfo.version}
          tagline={systemInfo.tagline}
          onClose={() => setShowPrefs(false)}
          onSaved={(displayName, preferences) =>
            setUser((prev) => (prev ? { ...prev, display_name: displayName, preferences } : prev))
          }
          onAvatarChanged={({ avatar_url, avatar_icon }) =>
            setUser((prev) => (prev ? { ...prev, avatar_url, avatar_icon } : prev))
          }
          onWatchStateImported={() => {
            handleCatalogMutated();
            setDetailRefreshKey((k) => k + 1);
          }}
          onOpenProfiles={() => {
            setShowPrefs(false);
            setShowProfileSwitcher(true);
          }}
          watchTogetherEnabled={watchTogetherEnabled}
          onOpenWatchTogether={() => {
            setShowPrefs(false);
            navigateTo({ kind: 'together' });
          }}
        />
      )}

      {watchTogetherEnabled && view.kind !== 'together' && (
        <WatchTogetherInviteToasts
          // Already in the room you were invited to: nothing to answer.
          invites={togetherInvites.filter((i) => i.room_id !== togetherRoom?.id)}
          onAccept={acceptTogetherInvite}
          onDecline={declineTogetherInvite}
        />
      )}

      {showProfileSwitcher && (
        <ProfileSwitcherModal
          currentUser={user}
          onClose={() => setShowProfileSwitcher(false)}
          onSwitched={handleProfileSwitched}
          onUserUpdated={setUser}
        />
      )}
    </div>
    </RatingSourcesContext.Provider>
    </PosterBadgesContext.Provider>
  );
}
