import { Fragment, lazy, startTransition, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  FolderKanban,
  Home,
  Smartphone,
  ChevronRight,
  SlidersHorizontal,
  Bookmark,
  Heart,
  Inbox,
  Server,
  Users,
  X,
} from 'lucide-react';
import { HoverAmbient, tintFrom } from './components/HoverAmbient';
import { useTheme } from './lib/theme';
import { LuneMark } from './components/LuneMark';
import { AppSidebar } from './components/shell/AppSidebar';
import { CommandPalette, type PaletteCommand } from './components/shell/CommandPalette';
import { MobileTabBar, MobileTopBar, MOBILE_TAB_BAR_PADDING } from './components/shell/MobileNav';
import { LibraryIcon, sortLibraries, type ShellNavProps, type ShellTarget } from './components/shell/nav';
import { CONSOLE_SECTIONS, type ConsoleBadges, type ConsoleSection } from './components/console/sections';
import {
  api,
  ApiError,
  type ContinueWatchingItem,
  type DiscoverFilter,
  type DiscoverFilterKind,
  type Library,
  type LibraryFacets,
  type LibraryFilters,
  type MediaItemSummary,
  type MediaRequest,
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
import { formatServerError } from './lib/errorMessage';
import { askToLeave, holdBack, holdLink, mayLeave } from './lib/leaveGuard';
import { WatchTogetherSession, expectedPositionMs, useTogetherClosed, useTogetherRoom } from './lib/watchTogether';
import { useTogetherMembership } from './lib/useTogetherMembership';
import {
  clearAllCaches,
  dedupeInFlight,
  getCacheEpoch,
  getSessionEpoch,
  invalidateCatalogCache,
  viewCache,
  type GridViewData,
} from './lib/cache';
import { fetchLibraryFirstPage, fetchLibraryItems, libraryGrid, libraryGridKey } from './lib/libraryGrid';
import { HOME_OK, allOfHomeFailed, type HomeFailed } from './lib/homeProblems';
import { placePage, sortOnReturn } from './lib/libraryWall';
import { useLibraryPages } from './lib/useLibraryPages';
import {
  chunkLoaders,
  fetchLibrariesDedupe,
  fetchMyList,
  prefetchCollectionDetail,
  prefetchCollectionsView,
  prefetchConsoleView,
  prefetchItemDetail,
  prefetchItemSimilar,
  prefetchLibraryView,
  prefetchMyListView,
  prefetchSeriesDetail,
  prefetchSeriesTrackPref,
  warmChunk,
} from './lib/prefetch';
import { mergeByScore } from './lib/searchMerge';
import { isLibraryGone, libraryOrHome } from './lib/titleBack';
import { subscribeServerEvents } from './lib/events';
import {
  formatBootstrapError,
  resetUnauthorizedNotice,
  setOnUnauthorized,
  verifySessionOnResume,
} from './lib/sessionAuth';
import { PosterBadgesContext } from './lib/posterBadges';
import {
  DEFAULT_AVAILABLE_RATING_SOURCES,
  DEFAULT_RATING_SOURCES,
  RatingSourcesContext,
  primaryRatingSource,
} from './lib/ratingSources';
import { RequestsUnavailable } from './components/requests/RequestsUnavailable';
import { MediaCard } from './components/MediaCard';
import { SeriesCard } from './components/SeriesCard';
import { MediaListRow, SeriesListRow } from './components/MediaListRow';
import { GridEmpty, GridHeader, LoadError, SortMenu, ViewToggle } from './components/library/GridPage';
import { PageMessage } from './components/PageMessage';
import { BAR_PILL } from './components/detail/DetailTabs';
import { MediaShelf, SHELF_CARD_CLASS, ShelfFailed } from './components/MediaShelf';
import { HomeStage, stageTitleKeys } from './components/home/HomeStage';
import { useHomeDiscovery } from './components/home/HomeDiscovery';
import { itemTitleKeys, markSeen, recentTitleKeys, seenAny } from './components/home/titleKeys';
import { DetailHeroSkeleton } from './components/detail/DetailHero';
import {
  HomePageSkeleton,
  LibraryPageSkeleton,
  ListRowsSkeleton,
  PosterGridSkeleton,
  RouteFallback,
} from './components/LoadingSkeleton';
import { ChunkErrorBoundary } from './components/ChunkErrorBoundary';
import { AuthScreen } from './components/AuthScreen';

const TotpEnrollmentScreen = lazy(() =>
  chunkLoaders.totpScreen().then((m) => ({ default: m.TotpEnrollmentScreen })),
);
const LibraryPage = lazy(() => chunkLoaders.libraryPage().then((m) => ({ default: m.LibraryPage })));
const MyListPage = lazy(() => chunkLoaders.myListPage().then((m) => ({ default: m.MyListPage })));
const ItemDetailPage = lazy(() => chunkLoaders.itemDetail().then((m) => ({ default: m.ItemDetailPage })));
const SeriesDetailPage = lazy(() => chunkLoaders.seriesDetail().then((m) => ({ default: m.SeriesDetailPage })));
const TheaterPlayer = lazy(() => chunkLoaders.theaterPlayer().then((m) => ({ default: m.TheaterPlayer })));
const AdminConsole = lazy(() => chunkLoaders.adminConsole().then((m) => ({ default: m.AdminConsole })));
const CollectionsPage = lazy(() => chunkLoaders.collectionsPage().then((m) => ({ default: m.CollectionsPage })));
const CollectionDetailPage = lazy(() =>
  chunkLoaders.collectionDetail().then((m) => ({ default: m.CollectionDetailPage })),
);
const RequestsPage = lazy(() => chunkLoaders.requestsPage().then((m) => ({ default: m.RequestsPage })));
const HistoryPage = lazy(() => chunkLoaders.historyPage().then((m) => ({ default: m.HistoryPage })));
const DevicePair = lazy(() => chunkLoaders.devicePair().then((m) => ({ default: m.DevicePair })));
const WatchTogetherJoin = lazy(() =>
  chunkLoaders.watchTogetherJoin().then((m) => ({ default: m.WatchTogetherJoin })),
);
const WatchTogetherPeople = lazy(() =>
  chunkLoaders.watchTogetherPeople().then((m) => ({ default: m.WatchTogetherPeople })),
);
const WatchTogetherPendingInvites = lazy(() =>
  chunkLoaders.watchTogetherPeople().then((m) => ({ default: m.WatchTogetherPendingInvites })),
);
const WatchTogetherInviteToasts = lazy(() =>
  import('./components/WatchTogetherInviteToasts').then((m) => ({ default: m.WatchTogetherInviteToasts })),
);
const HomeStart = lazy(() => import('./components/home/HomeStart').then((m) => ({ default: m.HomeStart })));
const HomeFilling = lazy(() => import('./components/home/HomeStart').then((m) => ({ default: m.HomeFilling })));
const PreferencesModal = lazy(() =>
  chunkLoaders.preferencesModal().then((m) => ({ default: m.PreferencesModal })),
);
const ProfileSwitcherModal = lazy(() =>
  chunkLoaders.profileSwitcher().then((m) => ({ default: m.ProfileSwitcherModal })),
);

function countActiveFilters(filters: LibraryFilters): number {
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

/** Preloads the JS chunk for a route immediately (no auth needed) so code downloads in parallel with bootstrap. */
function preloadRouteChunk(v: View): void {
  switch (v.kind) {
    case 'library':
      warmChunk(chunkLoaders.libraryPage);
      break;
    case 'mylist':
      warmChunk(chunkLoaders.myListPage);
      break;
    case 'item':
      warmChunk(chunkLoaders.itemDetail);
      break;
    case 'series':
      warmChunk(chunkLoaders.seriesDetail);
      break;
    case 'watch':
      warmChunk(chunkLoaders.theaterPlayer);
      break;
    case 'console':
      prefetchConsoleView(v.section);
      break;
    case 'collections':
      warmChunk(chunkLoaders.collectionsPage);
      break;
    case 'collection':
      warmChunk(chunkLoaders.collectionDetail);
      break;
    case 'requests':
      warmChunk(chunkLoaders.requestsPage);
      break;
    case 'history':
      warmChunk(chunkLoaders.historyPage);
      break;
    case 'pair':
      warmChunk(chunkLoaders.devicePair);
      break;
    case 'together':
      warmChunk(chunkLoaders.watchTogetherPeople);
      warmChunk(chunkLoaders.watchTogetherJoin);
      break;
    default:
      break;
  }
}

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
  | { kind: 'console'; section: ConsoleSection; insight?: InsightSubject; settings?: boolean }
  | { kind: 'series'; libraryId: string; title: string; initialSeries?: SeriesSummary }
  | { kind: 'item'; itemId: string; initialItem?: MediaItemSummary }
  | { kind: 'watch'; itemId: string; initialItem?: MediaItemSummary; launchOptions?: PlaybackLaunchOptions }
  | { kind: 'not_found'; path: string };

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
      if (v.section === 'requests' && v.settings) return '/console/requests/settings';
      return v.section === 'overview' ? '/console' : `/console/${v.section}`;
    case 'not_found':
      return v.path;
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
      const insight = parts.length > 2 ? parseInsightPath(parts.slice(2)) : undefined;
      if (parts.length > 2 && !insight) return { kind: 'not_found', path: clean };
      return { kind: 'console', section: 'insights', insight };
    }
    if (sec === 'requests' && parts[2] === 'settings' && parts.length === 3) {
      return { kind: 'console', section: 'requests', settings: true };
    }
    if (parts.length > 2 || !VALID_CONSOLE_SECTIONS.has(sec)) {
      return { kind: 'not_found', path: clean };
    }
    return { kind: 'console', section: sec };
  }
  if (parts[0] === 'history') {
    const insight = parseInsightPath(parts.slice(1));
    if (!insight) return { kind: 'not_found', path: clean };
    // Members drill into titles only.
    return { kind: 'history', insight: insight.kind === 'user' ? undefined : insight };
  }
  if (parts[0] === 'collections' && parts[1] && parts.length === 2) {
    return { kind: 'collection', collectionId: decodeURIComponent(parts[1]) };
  }
  if (parts[0] === 'libraries' && parts[1]) {
    if (parts[2] === 'recent' && parts.length === 3) {
      return { kind: 'recent', libraryId: decodeURIComponent(parts[1]) };
    }
    if (parts.length === 2) {
      return { kind: 'library', libraryId: decodeURIComponent(parts[1]) };
    }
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
  if (parts[0] === 'items' && parts[1] && parts.length === 2) {
    return { kind: 'item', itemId: decodeURIComponent(parts[1]) };
  }
  if (parts[0] === 'watch' && parts[1] && parts.length === 2) {
    return { kind: 'watch', itemId: decodeURIComponent(parts[1]) };
  }
  if (parts[0] === 'together' && parts[1] && parts.length === 2) {
    return { kind: 'together', code: decodeURIComponent(parts[1]) };
  }
  return { kind: 'not_found', path: clean };
}

type ViewMode = 'poster' | 'list';

/** Cache key for a grid view. The rating source is part of it: it changes filter and sort results. */
function gridKeyFor(
  v: View,
  search: string,
  sort: SortOption,
  filters: LibraryFilters,
  ratingSource: RatingSource,
): string | null {
  if (v.kind === 'library' && search.trim() === '') return libraryGridKey(ratingSource, v.libraryId, sort, filters);
  const key = baseGridKey(v, search, sort);
  return key && `${ratingSource}|${key}`;
}

function baseGridKey(v: View, search: string, sort: SortOption): string | null {
  const q = search.trim();
  if (q !== '' && (v.kind === 'home' || v.kind === 'library')) {
    return `search:${v.kind === 'library' ? v.libraryId : 'all'}:${sort}:${q}`;
  }
  switch (v.kind) {
    case 'recent':
      return `recent:${v.libraryId}`;
    case 'discover':
      return `discover:${v.filterKind}:${v.value}:${sort}`;
    default:
      return null;
  }
}

/** Page size for infinitely scrolled Discover grids (server max is 200). */
const GRID_PAGE_SIZE = 120;

type ListItemsParams = NonNullable<Parameters<typeof api.listItems>[0]>;

/** Query behind Discover's paginated item grid, or null for any other view. */
function pagedItemsQuery(v: View, sort: SortOption): ListItemsParams | null {
  if (v.kind !== 'discover') return null;
  const fp =
    v.filterKind === 'genre'
      ? { genre: v.value }
      : v.filterKind === 'studio'
        ? { studio: v.value }
        : { person: v.value };
  return { ...fp, sort };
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
  const [bootError, setBootError] = useState<{ title: string; message: string } | null>(null);
  const [systemInfo, setSystemInfo] = useState<SystemInfo | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const userRef = useRef<User | null>(user);
  userRef.current = user;

  const [view, setView] = useState<View>(() => pathToView(window.location.pathname));
  const [inviteToken, setInviteToken] = useState<string | undefined>(() =>
    extractInviteToken(window.location.pathname),
  );
  const [historyDepth, setHistoryDepth] = useState(0);
  const [libraries, setLibraries] = useState<Library[]>(() => viewCache.getLibraries() ?? []);
  const [librariesLoaded, setLibrariesLoaded] = useState<boolean>(() => Boolean(viewCache.getLibraries()));
  const librariesRef = useRef<Library[]>(libraries);
  librariesRef.current = libraries;
  // The last try at the list failed, so what it lacks may just not have arrived.
  const [librariesFailed, setLibrariesFailed] = useState(false);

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
  const [homeLoaded, setHomeLoaded] = useState<boolean>(() => Boolean(viewCache.getHome()));
  const [myListLoaded, setMyListLoaded] = useState<boolean>(() => Boolean(viewCache.getMyList()));
  const [favoritesLoaded, setFavoritesLoaded] = useState<boolean>(() => Boolean(viewCache.getFavorites()));
  /** Which of the saved lists couldn't be loaded last time. */
  const [myListFailed, setMyListFailed] = useState({ watchlist: false, favorites: false });
  const [homeLoading, setHomeLoading] = useState(false);
  /** What couldn't be loaded last time. */
  const [homeFailed, setHomeFailed] = useState<HomeFailed>(HOME_OK);
  // Read by loadData without making it re-run whenever a shelf lands.
  const homeShelvesRef = useRef(homeShelves);
  homeShelvesRef.current = homeShelves;

  // Per-view keyed grid state so Back/Forward never flashes another view's items
  const [gridState, setGridState] = useState<GridViewData & { key: string }>({ key: '', series: [], items: [] });
  const gridStateRef = useRef(gridState);
  gridStateRef.current = gridState;
  const [gridError, setGridError] = useState<{ key: string; message: string } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreFailed, setLoadMoreFailed] = useState(false);
  const loadMoreInFlightRef = useRef<string | null>(null);
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null);
  const [animeFilter, setAnimeFilter] = useState<'all' | 'series' | 'movies'>('all');
  const [showPrefs, setShowPrefs] = useState(false);
  const [showProfileSwitcher, setShowProfileSwitcher] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [consoleBadges, setConsoleBadges] = useState<ConsoleBadges>({});

  const [detailRefreshKey, setDetailRefreshKey] = useState(0);

  // Home's unwatched picks: the carousel's fallback when nothing is in progress.
  // Skip fetching when Continue Watching / Next Up already has items to show.
  const hasUpNext = continueItems.length > 0 || nextUpItems.length > 0;
  const homeDiscovery = useHomeDiscovery(Boolean(user) && view.kind === 'home', user?.id, hasUpNext);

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
  // A library's filters and sort per history entry, so Back returns to the list that was being looked at.
  const entryFiltersRef = useRef(new Map<number, { filters: LibraryFilters; animeFilter: typeof animeFilter; sort: SortOption }>());
  const libraryFiltersRef = useRef({ filters, animeFilter, sort });
  libraryFiltersRef.current = { filters, animeFilter, sort };
  /** The carousel card in front per visit to Home, as title keys (see titleKeys.ts). */
  const entryStageCardRef = useRef(new Map<number, string[]>());
  const nextEntryIdRef = useRef(2);
  const currentEntryIdRef = useRef(1);
  // Desktop library wall scrolls inside the viewport frame.
  const libraryScrollElRef = useRef<HTMLDivElement | null>(null);
  const handleLibraryScrollContainer = useCallback((el: HTMLDivElement | null) => {
    libraryScrollElRef.current = el;
  }, []);
  const readScrollTop = () => (libraryScrollElRef.current ? libraryScrollElRef.current.scrollTop : window.scrollY);
  const writeScrollTop = (y: number) => {
    if (libraryScrollElRef.current) libraryScrollElRef.current.scrollTop = y;
    else window.scrollTo(0, y);
  };
  /** Remembers where the page being left was, for Back and Forward. */
  const saveEntry = () => {
    scrollPositionsRef.current.set(currentEntryIdRef.current, readScrollTop());
    entryFiltersRef.current.set(currentEntryIdRef.current, libraryFiltersRef.current);
  };
  const pendingScrollTopRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (pendingScrollTopRef.current === null) return;
    const y = pendingScrollTopRef.current;
    pendingScrollTopRef.current = null;
    writeScrollTop(y);
  }, [view]);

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

  /** Set below, where Watch Together membership lives. */
  const dropPendingJoinsRef = useRef(() => {});

  // Real browser History API navigation so Back/Forward, trackpad swipe, and refresh work natively.
  const navigateTo = useCallback((nextView: View, { replace = false }: { replace?: boolean } = {}) => {
    setPaletteOpen(false);
    if (holdLink(() => navigateTo(nextView, { replace }))) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
    const nextPath = viewToPath(nextView);
    const currentPath = window.location.pathname;
    // Opening the player from another page is a choice to watch that, over any room still being joined.
    if (nextView.kind === 'watch' && pathToView(currentPath).kind !== 'watch') dropPendingJoinsRef.current();
    saveEntry();
    if (currentPath !== nextPath && replace) {
      // A dead link is swapped for where it leads, so Back doesn't return to it.
      const state = window.history.state as LuneHistoryState | null;
      window.history.replaceState(
        { lune: true, entryId: currentEntryIdRef.current, prevPath: state?.prevPath } satisfies LuneHistoryState,
        '',
        nextPath,
      );
    } else if (currentPath !== nextPath) {
      const nextEntryId = nextEntryIdRef.current++;
      window.history.pushState(
        { lune: true, entryId: nextEntryId, prevPath: currentPath } satisfies LuneHistoryState,
        '',
        nextPath,
      );
      currentEntryIdRef.current = nextEntryId;
      setHistoryDepth((d) => d + 1);
    }
    // Kick off the route chunk download, then commit the filter resets, the view and (in a layout
    // effect on `view`) the scroll reset together in one transition: the old view never renders
    // or re-fetches with cleared filters, and nothing jumps while a lazy chunk is still loading.
    preloadRouteChunk(nextView);
    pendingScrollTopRef.current = 0;
    startTransition(() => {
      setSearch('');
      setAnimeFilter('all');
      setFilters({});
      setView(nextView);
    });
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
        saveEntry();
        window.history.back();
        return;
      }
      navigateTo(fallback);
    },
    [historyDepth, navigateTo],
  );

  // Label for a title page's Back pill: where Back will actually go (the previous page when there is
  // one, otherwise the fallback the page navigates to).
  const backLabelFor = (fallback: View): string => {
    const prevPath = (window.history.state as LuneHistoryState | null)?.prevPath;
    const target = historyDepth > 0 && prevPath ? pathToView(prevPath) : fallback;
    switch (target.kind) {
      case 'home':
        return 'Home';
      case 'mylist':
        return target.tab === 'favorites' ? 'Favourites' : 'My List';
      case 'history':
        return 'History';
      case 'collections':
      case 'collection':
        return 'Collections';
      case 'requests':
        return 'Requests';
      case 'library':
      case 'recent':
        return libraries.find((l) => l.id === target.libraryId)?.name ?? 'Library';
      case 'discover':
        return target.value;
      case 'series':
        return target.title;
      case 'together':
        return 'Watch Together';
      case 'console':
        return 'Console';
      default:
        return 'Back';
    }
  };

  // From an Insights page to the title in the library.
  const openInsightInLibrary = useCallback(
    (subject: InsightSubject, entry: { item_id: string }) => {
      if (subject.kind === 'series') navigateTo({ kind: 'series', libraryId: subject.libraryId, title: subject.title });
      else navigateTo({ kind: 'item', itemId: entry.item_id });
    },
    [navigateTo],
  );

  const openRequestedTitle = useCallback(
    (req: MediaRequest) => {
      if (req.media_type === 'tv' && req.library_id && req.library_series_title) {
        navigateTo({ kind: 'series', libraryId: req.library_id, title: req.library_series_title });
      } else if (req.library_item_id) {
        navigateTo({ kind: 'item', itemId: req.library_item_id });
      }
    },
    [navigateTo],
  );

  // Requests were turned off, or this account may no longer ask, since the page loaded: read both
  // again, so Requests leaves the navigation too.
  const refreshRequestAccess = useCallback(() => {
    void Promise.all([api.getSystemInfo(), api.getMe()])
      .then(([info, me]) => {
        setSystemInfo(info);
        setUser(me.user);
      })
      .catch(() => {});
  }, []);

  // Navigate up to a parent view (e.g. Episode -> Series): pop history when the previous entry
  // is already that parent, otherwise replace the current entry so Back on the parent returns
  // to where the user originally came from (Home, Library, Watchlist) instead of looping back
  // into the episode.
  const goToTargetOrBack = useCallback(
    (target: View) => {
      if (holdLink(() => goToTargetOrBack(target))) return;
      const normalize = (p: string) => p.replace(/\/+$/, '') || '/';
      const state = window.history.state as LuneHistoryState | null;
      const prevPath = state?.prevPath;
      const targetPath = viewToPath(target);
      saveEntry();
      if (historyDepth > 0 && prevPath && normalize(prevPath) === normalize(targetPath)) {
        window.history.back();
        return;
      }
      window.history.replaceState(
        { lune: true, entryId: currentEntryIdRef.current, prevPath } satisfies LuneHistoryState,
        '',
        targetPath,
      );
      preloadRouteChunk(target);
      pendingScrollTopRef.current = 0;
      startTransition(() => {
        setSearch('');
        setAnimeFilter('all');
        setFilters({});
        setView(target);
      });
    },
    [historyDepth],
  );

  // Sync view when user clicks browser Back/Forward or swipes back.
  useEffect(() => {
    const onPopState = (e: PopStateEvent) => {
      if (holdBack()) return;
      saveEntry();
      const state = (e.state ?? window.history.state) as LuneHistoryState | null;
      let targetEntryId = typeof state?.entryId === 'number' ? state.entryId : undefined;
      if (targetEntryId === undefined) {
        targetEntryId = nextEntryIdRef.current++;
      } else if (targetEntryId >= nextEntryIdRef.current) {
        nextEntryIdRef.current = targetEntryId + 1;
      }
      currentEntryIdRef.current = targetEntryId;

      const popView = pathToView(window.location.pathname);
      if (popView.kind === 'watch') dropPendingJoinsRef.current();
      preloadRouteChunk(popView);
      const savedY = scrollPositionsRef.current.get(targetEntryId) ?? 0;
      const saved = entryFiltersRef.current.get(targetEntryId);
      pendingScrollTopRef.current = savedY;
      startTransition(() => {
        setSearch('');
        setFilters(saved?.filters ?? {});
        setAnimeFilter(saved?.animeFilter ?? 'all');
        if (saved) setSort((current) => sortOnReturn(popView.kind, saved.sort, current));
        setHistoryDepth((d) => Math.max(0, d - 1));
        setInviteToken(extractInviteToken(window.location.pathname));
        setView(popView);
      });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Watch Together membership. It lives here, not in TheaterPlayer, because the player remounts
  // whenever the room moves to another item.
  const { together, togetherRef, joinTogether, dropPendingJoins, resumeTogether, clearTogether, leaveTogether } =
    useTogetherMembership<WatchTogetherSession>(view.kind);
  const togetherRoom = useTogetherRoom(together);
  const togetherClosed = useTogetherClosed(together);
  useEffect(() => {
    if (!together) return;
    together.start();
    return () => together.stop();
  }, [together]);
  useEffect(() => {
    if (together && togetherClosed) clearTogether(together);
  }, [together, togetherClosed, clearTogether]);
  dropPendingJoinsRef.current = dropPendingJoins;

  /** Joins by code from the Watch Together page, which then follows the room into the player. */
  const joinTogetherByCode = useCallback(
    (code: string) => joinTogether(async () => new WatchTogetherSession(await api.joinTogetherRoom(code))),
    [joinTogether],
  );

  // Something may have been changed while the room was being joined. Staying with it gives the room up.
  const openRoom = useCallback(
    async (res: TogetherRoomResponse) => {
      if (!(await mayLeave())) dropPendingJoins();
      return new WatchTogetherSession(res);
    },
    [dropPendingJoins],
  );

  // Watch Together from a detail page: open a room (in its lobby) and go straight to the player,
  // which loads the title behind the lobby so it's ready when everyone presses Start.
  const startTogether = useCallback(
    async (item: MediaItemSummary, opts: PlaybackLaunchOptions) => {
      await joinTogether(
        async () =>
          openRoom(await api.createTogetherRoom({ item_id: item.id, start_position_ms: opts.startPositionMS ?? 0 })),
        () => navigateTo({ kind: 'watch', itemId: item.id, initialItem: item, launchOptions: opts }),
      );
    },
    [joinTogether, navigateTo, openRoom],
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
      // Ask about anything unsaved first: accepting tells everyone in the room.
      if (!(await mayLeave())) return;
      await joinTogether(
        async () => {
          const res = await api.acceptTogetherInvite(invite.room_id);
          setTogetherInvites((cur) => cur.filter((i) => i.room_id !== invite.room_id));
          return openRoom(res);
        },
        ({ room }) =>
          navigateTo({
            kind: 'watch',
            itemId: room.item_id,
            launchOptions: { startPositionMS: Math.floor(expectedPositionMs(room, room.server_time_ms)) },
          }),
      );
    },
    [joinTogether, navigateTo, openRoom],
  );
  const declineTogetherInvite = useCallback(async (invite: TogetherInvite) => {
    await api.declineTogetherInvite(invite.room_id);
    setTogetherInvites((cur) => cur.filter((i) => i.room_id !== invite.room_id));
  }, []);

  // Per-user in-app notifications inbox, kept live by `user.notifications` SSE events.
  const [userNotifications, setUserNotifications] = useState<UserNotification[]>([]);
  const [unreadNotificationsCount, setUnreadNotificationsCount] = useState(0);
  const [notificationsLoaded, setNotificationsLoaded] = useState(false);
  const refreshUserNotifications = useCallback(() => {
    api
      .listUserNotifications(30)
      .then((res) => {
        setUserNotifications(res.notifications ?? []);
        setUnreadNotificationsCount(res.unread_count ?? 0);
        setNotificationsLoaded(true);
      })
      .catch(() => {
        setNotificationsLoaded(true);
      });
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

  // Follow the room to its current item (on joining, and when anyone changes episode).
  const togetherItemId = togetherRoom?.item_id;
  const togetherCanWatch = together?.me?.can_watch !== false;
  useEffect(() => {
    if (!together || !togetherItemId || !togetherCanWatch) return;
    // Already leaving (Back from the player to the Watch Together page): don't pull them back in.
    if (togetherRef.current !== together) return;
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
  }, [together, togetherRef, togetherItemId, togetherCanWatch, view]);

  const bootstrap = useCallback(async () => {
    const initialView = pathToView(window.location.pathname);
    // Start downloading the active route's code chunk right away (public static asset, no auth needed)
    // so JS downloads in parallel with /system/info and /auth/me.
    preloadRouteChunk(initialView);
    setBootError(null);
    setBooting(true);
    try {
      // Fetch both at once: /auth/me simply fails (401) while setup is required or signed out.
      const mePromise = api.getMe().catch(() => null);
      const infoPromise = api.getSystemInfo();

      // The instant /auth/me confirms a valid session, bind the user's reload snapshot once and
      // kick off libraries + route data immediately without waiting for /system/info or re-render.
      const earlyPrefetch = mePromise.then((me) => {
        if (!me) return undefined;
        const restored = viewCache.bindUser(me.user.id);
        if (me.user.totp_required && !me.user.totp_enabled) return restored;
        const epoch = getCacheEpoch();
        const session = getSessionEpoch();
        const restoredLibs = restored?.libraries ?? viewCache.getLibraries() ?? [];
        const libsP = fetchLibrariesDedupe().catch(() => restoredLibs);
        if (initialView.kind === 'item') {
          void prefetchItemDetail(initialView.itemId);
          prefetchItemSimilar(initialView.itemId);
        } else if (initialView.kind === 'series') {
          void prefetchSeriesDetail(initialView.libraryId, initialView.title);
          prefetchSeriesTrackPref(initialView.libraryId, initialView.title);
        } else if (initialView.kind === 'mylist') {
          prefetchMyListView();
        } else if (initialView.kind === 'collections') {
          prefetchCollectionsView();
        } else if (initialView.kind === 'collection') {
          prefetchCollectionDetail(initialView.collectionId);
        } else if (initialView.kind === 'library') {
          void dedupeInFlight(`facets:${initialView.libraryId}`, () =>
            api.getLibraryFacets(initialView.libraryId).then((f) => {
              viewCache.setLibraryFacets(initialView.libraryId, f, epoch);
              return f;
            }),
          ).catch(() => {});
          const rSource = primaryRatingSource(
            me.user.preferences?.rating_sources ?? DEFAULT_RATING_SOURCES,
            DEFAULT_AVAILABLE_RATING_SOURCES,
          );
          const knownLib = restoredLibs.find((l) => l.id === initialView.libraryId);
          if (knownLib) {
            prefetchLibraryView(knownLib, 'title', rSource);
          } else {
            void libsP.then((fetchedLibs) => {
              if (getSessionEpoch() !== session) return;
              const found = fetchedLibs.find((l) => l.id === initialView.libraryId);
              if (found) prefetchLibraryView(found, 'title', rSource);
            });
          }
        } else if (initialView.kind === 'recent') {
          void dedupeInFlight(`recent:${initialView.libraryId}`, () =>
            api.listRecentlyAdded(initialView.libraryId, 30),
          ).catch(() => {});
        }
        return restored;
      }).catch(() => undefined);

      const info = await infoPromise;
      setSystemInfo(info);
      if (!info.setup_required) {
        const [me, restored] = await Promise.all([mePromise, earlyPrefetch]);
        if (me) {
          // The session is confirmed: paint this user's last Home from the reload snapshot
          // (stale, so loadData revalidates it straight away).
          if (restored?.libraries) {
            librariesRef.current = restored.libraries;
            setLibraries(restored.libraries);
            setLibrariesLoaded(true);
          }
          if (restored?.home) {
            setContinueItems(restored.home.continueItems);
            setNextUpItems(restored.home.nextUpItems);
            setWatchlistItems(restored.home.watchlistItems);
            setHomeShelves(restored.home.homeShelves);
            setHomeLoaded(true);
          }
        }
        setUser(me?.user ?? null);
      }
    } catch (err) {
      setBootError(formatBootstrapError(err));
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
    resumeTogether(async () => {
      const { current } = await api.getTogetherOverview();
      return current ? new WatchTogetherSession(current) : null;
    }).catch(() => {});
  }, [user, resumeTogether]);

  // The grid on screen. A refresh can answer after the sort, filter or page has changed: its reply is
  // kept in the cache but must not replace the list being shown now.
  const gridKeyRef = useRef<string | null>(null);
  gridKeyRef.current = gridKeyFor(view, search, sort, filters, ratingSource);
  const showGrid = useCallback((grid: GridViewData & { key: string }) => {
    if (grid.key === gridKeyRef.current) setGridState(grid);
  }, []);

  const loadData = useCallback(
    async (opts?: { force?: boolean; signal?: AbortSignal }) => {
      if (!user || (user.totp_required && !user.totp_enabled)) return;
      const force = opts?.force ?? false;
      const signal = opts?.signal;
      // Cache writes carry the catalog epoch (dropped after any invalidation); UI updates are only
      // dropped when aborted or after a sign-out / profile switch. A catalog invalidation reruns
      // loadData for the views that need it, which then replaces this response.
      const epoch = getCacheEpoch();
      const session = getSessionEpoch();
      const isStale = () => Boolean(signal?.aborted) || getSessionEpoch() !== session;

      // Home's personal shelves don't depend on the library list: start them before it is fetched.
      const homeNeedsFetch =
        view.kind === 'home' && search.trim() === '' && (force || !viewCache.isHomeFresh());
      const personalPromise = homeNeedsFetch
        ? Promise.all([
            api.getContinueWatching(signal).catch(() => null),
            api.getNextUp(20, signal).catch(() => null),
            api.listWatchlist(30, signal).catch(() => null),
          ])
        : null;
      if (homeNeedsFetch) setHomeLoading(true);

      // Start facets or recently-added immediately for library/recent views without blocking behind /libraries.
      if (view.kind === 'library') {
        if (force || !viewCache.isLibraryFacetsFresh(view.libraryId)) {
          const facetsReq = force
            ? api.getLibraryFacets(view.libraryId, signal)
            : dedupeInFlight(`facets:${view.libraryId}`, () => api.getLibraryFacets(view.libraryId));
          facetsReq
            .then((facets) => {
              if (isStale()) return;
              viewCache.setLibraryFacets(view.libraryId, facets, epoch);
              setFacetsState({ libraryId: view.libraryId, facets });
            })
            .catch(() => {});
        } else {
          const cachedFacets = viewCache.getLibraryFacets(view.libraryId) ?? null;
          setFacetsState({ libraryId: view.libraryId, facets: cachedFacets });
        }
      }
      const earlyRecentPromise =
        view.kind === 'recent' && (force || !viewCache.isGridFresh(gridKeyFor(view, search, sort, filters, ratingSource) ?? ''))
          ? (force
              ? api.listRecentlyAdded(view.libraryId, 30, signal)
              : dedupeInFlight(`recent:${view.libraryId}`, () => api.listRecentlyAdded(view.libraryId, 30))
            )
          : null;
      // Reported where it is awaited; /libraries is awaited first, so a quick failure isn't unhandled.
      earlyRecentPromise?.catch(() => {});

      // Avoid blocking every navigation behind /api/v1/libraries when libraries are already loaded.
      let libs = librariesRef.current;
      const libraryId = view.kind === 'library' || view.kind === 'recent' ? view.libraryId : undefined;
      // A library the held list lacks may be new: ask again before calling it gone.
      const unlisted = libraryId !== undefined && !libs.some((l) => l.id === libraryId);
      const needsBlockingLibs =
        unlisted ||
        ((force || libs.length === 0) &&
          (view.kind === 'home' || view.kind === 'library' || view.kind === 'recent' || view.kind === 'console'));
      const leaveIfGone = (fetched: Library[] | null) => {
        if (libraryId === undefined || !isLibraryGone(libraryId, fetched)) return false;
        navigateTo({ kind: 'home' }, { replace: true });
        return true;
      };
      if (needsBlockingLibs) {
        // Home keeps saying what failed until the new try has an answer.
        if (view.kind !== 'home') setLibrariesFailed(false);
        let libsUnauthorized = false;
        const fetchedLibs = await (force
          ? api.listLibraries(signal).then((r) => r.libraries)
          : fetchLibrariesDedupe()
        ).catch((err) => {
          if (err instanceof ApiError && err.status === 401) libsUnauthorized = true;
          return null;
        });
        if (isStale() || libsUnauthorized) return;
        if (fetchedLibs) {
          libs = fetchedLibs;
          viewCache.setLibraries(libs, epoch);
          setLibraries(libs);
        }
        setLibrariesLoaded(true);
        setLibrariesFailed(!fetchedLibs);
        if (leaveIfGone(fetchedLibs) || (unlisted && !fetchedLibs)) return;
      } else if (force || !viewCache.isLibrariesFresh() || libs.length === 0) {
        (force ? api.listLibraries(signal).then((r) => r.libraries) : fetchLibrariesDedupe())
          .then((fetchedLibs) => {
            if (isStale()) return;
            viewCache.setLibraries(fetchedLibs, epoch);
            setLibraries(fetchedLibs);
            setLibrariesLoaded(true);
            setLibrariesFailed(false);
            leaveIfGone(fetchedLibs);
          })
          .catch(() => {
            if (isStale()) return;
            setLibrariesLoaded(true);
            setLibrariesFailed(true);
          });
      }

      // Detail, watch, requests & pairing views fetch their own data; don't run unnecessary catalog fetches here.
      if (
        view.kind === 'item' ||
        view.kind === 'series' ||
        view.kind === 'watch' ||
        view.kind === 'pair' ||
        view.kind === 'together' ||
        view.kind === 'console' ||
        view.kind === 'requests' ||
        view.kind === 'collections' ||
        view.kind === 'collection' ||
        view.kind === 'history' ||
        view.kind === 'not_found'
      ) {
        return;
      }

      const q = search.trim();
      const gKey = gridKeyFor(view, search, sort, filters, ratingSource);

      if (q !== '' && (view.kind === 'home' || view.kind === 'library') && gKey) {
        if (!force && viewCache.isGridFresh(gKey)) {
          const cached = viewCache.getGrid(gKey);
          if (cached) setGridState({ key: gKey, series: cached.series, items: cached.items });
          setGridError((cur) => (cur?.key === gKey ? null : cur));
          return;
        }
        setGridError((cur) => (cur?.key === gKey ? null : cur));
        const libFilter = view.kind === 'library' ? view.libraryId : undefined;
        try {
          const [sRes, iRes] = await Promise.all([
            // Search results have no sort control: always best match first.
            api.listSeries({ library_id: libFilter, q, sort: 'relevance' }, signal),
            api.listItems({ library_id: libFilter, q, sort: 'relevance', limit: 80 }, signal),
          ]);
          if (isStale()) return;
          const items = iRes.items.filter((m) => m.kind !== 'episode');
          viewCache.setGrid(gKey, { series: sRes.series, items }, epoch);
          showGrid({ key: gKey, series: sRes.series, items });
        } catch (err) {
          if (isStale()) return;
          setGridError({ key: gKey, message: formatServerError(err, '') });
        }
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
            setHomeFailed(HOME_OK);
            setHomeLoaded(true);
          }
          setHomeLoading(false);
          return;
        }
        if (!personalPromise) return;
        try {
          // Continue Watching / Next Up / Watchlist (and with them the hero) land together.
          const personal = personalPromise.then((res) => {
            if (isStale()) return res;
            // A part that failed keeps what it last showed.
            if (res[0]) setContinueItems(res[0].items);
            if (res[1]) setNextUpItems(res[1].items);
            if (res[2]) setWatchlistItems(res[2].items);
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
          const failedShelves: string[] = [];
          const publish = () => setHomeShelves(slots.filter((sh): sh is HomeShelf => sh !== undefined));
          const shelves = await Promise.all(
            libs.map(async (lib, i): Promise<HomeShelf> => {
              const prev = previous.get(lib.id);
              const [res] = await Promise.all([
                api
                  .listRecentlyAdded(lib.id, 15, signal)
                  .catch(() => {
                    failedShelves.push(lib.id);
                    return { items: prev?.entries ?? ([] as RecentlyAddedEntry[]) };
                  }),
                personal,
              ]);
              const shelf = { library: lib, entries: res.items };
              if (!isStale()) {
                slots[i] = shelf;
                publish();
              }
              return shelf;
            }),
          );
          const [cwRes, nuRes, wlRes] = await personal;
          if (isStale()) return;
          setHomeFailed({ upNext: !cwRes || !nuRes, watchlist: !wlRes, shelves: failedShelves });
          // Only a whole Home is kept, so the next visit asks again for what is missing.
          if (cwRes && nuRes && wlRes && failedShelves.length === 0) {
            viewCache.setHome(
              {
                continueItems: cwRes.items,
                nextUpItems: nuRes.items,
                watchlistItems: wlRes.items,
                homeShelves: shelves,
              },
              epoch,
            );
          }
          setHomeShelves(shelves);
          setHomeLoaded(true);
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
            setMyListLoaded(true);
            setFavoritesLoaded(true);
          }
          return;
        }
        const { watchlist, favorites } = await (force
          ? fetchMyList(epoch, signal)
          : dedupeInFlight('mylist', () => fetchMyList(epoch)));
        if (isStale()) return;
        setMyListFailed({ watchlist: !watchlist, favorites: !favorites });
        if (watchlist) setWatchlistItems(watchlist.items);
        if (favorites) setFavoriteItems(favorites.items);
        setMyListLoaded(true);
        setFavoritesLoaded(true);
        return;
      }

      if (view.kind === 'recent' && gKey) {
        if (!force && viewCache.isGridFresh(gKey)) {
          const cached = viewCache.getGrid(gKey);
          if (cached) setGridState({ key: gKey, series: [], items: [], recent: cached.recent ?? [] });
          setGridError((cur) => (cur?.key === gKey ? null : cur));
          return;
        }
        setGridError((cur) => (cur?.key === gKey ? null : cur));
        try {
          const res = await (earlyRecentPromise ?? api.listRecentlyAdded(view.libraryId, 30, signal));
          if (isStale()) return;
          viewCache.setGrid(gKey, { series: [], items: [], recent: res.items }, epoch);
          showGrid({ key: gKey, series: [], items: [], recent: res.items });
        } catch (err) {
          if (isStale()) return;
          setGridError({ key: gKey, message: formatServerError(err, '') });
        }
        return;
      }

      if (view.kind === 'discover' && gKey) {
        if (!force && viewCache.isGridFresh(gKey)) {
          const cached = viewCache.getGrid(gKey);
          if (cached) setGridState({ key: gKey, ...cached });
          setGridError((cur) => (cur?.key === gKey ? null : cur));
          return;
        }
        setGridError((cur) => (cur?.key === gKey ? null : cur));
        const itemsQuery = pagedItemsQuery(view, sort)!;
        try {
          const [sRes, iRes] = await Promise.all([
            api.listSeries(itemsQuery, signal),
            api.listItems({ ...itemsQuery, limit: GRID_PAGE_SIZE }, signal),
          ]);
          if (isStale()) return;
          const grid = {
            series: sRes.series,
            items: appendGridItems([], iRes.items),
            itemsTotal: iRes.total,
            itemsOffset: iRes.items.length,
          };
          viewCache.setGrid(gKey, grid, epoch);
          showGrid({ key: gKey, ...grid });
        } catch (err) {
          if (isStale()) return;
          setGridError({ key: gKey, message: formatServerError(err, '') });
        }
        return;
      }

      if (view.kind === 'library' && gKey) {
        if (!force && viewCache.isGridFresh(gKey)) {
          const cached = viewCache.getGrid(gKey);
          if (cached) setGridState({ key: gKey, ...cached });
          setGridError((cur) => (cur?.key === gKey ? null : cur));
          return;
        }
        setGridError((cur) => (cur?.key === gKey ? null : cur));
        const lib = libs.find((l) => l.id === view.libraryId);
        if (!lib) return;
        try {
          const first = await (force
            ? fetchLibraryFirstPage(lib, sort, filters, signal)
            : dedupeInFlight(`grid:${gKey}`, () => fetchLibraryFirstPage(lib, sort, filters)));
          if (isStale()) return;
          const shown = gridStateRef.current;
          const grid = libraryGrid(first, shown.key === gKey ? shown : viewCache.getGrid(gKey));
          viewCache.setGrid(gKey, grid, epoch);
          showGrid({ key: gKey, ...grid });
        } catch (err) {
          if (isStale()) return;
          setGridError({ key: gKey, message: formatServerError(err, '') });
        }
      }
    },
    [user, view, search, sort, filters, ratingSource, navigateTo, showGrid],
  );

  useEffect(() => {
    const controller = new AbortController();
    loadData({ signal: controller.signal });
    return () => controller.abort();
  }, [loadData]);

  // A library's films load a page at a time, wherever the wall is scrolled or jumped to.
  const wallKey = view.kind === 'library' ? gridKeyFor(view, search, sort, filters, ratingSource) ?? '' : '';
  const loadLibraryPage = useCallback(
    async (page: number) => {
      const lib = view.kind === 'library' ? libraries.find((l) => l.id === view.libraryId) : undefined;
      if (!lib) return;
      const epoch = getCacheEpoch();
      const res = await fetchLibraryItems(lib, sort, filters, page);
      // The catalogue changed, or someone else is signed in: the wall is being fetched afresh.
      if (epoch !== getCacheEpoch()) return;
      const shown = gridStateRef.current;
      if (shown.key !== wallKey || !shown.slots) return;
      const { key, ...grid } = { ...shown, slots: placePage(shown.slots, page, res.items, res.total) };
      gridStateRef.current = { key, ...grid };
      viewCache.setGrid(key, grid, epoch);
      setGridState(gridStateRef.current);
      // The list grew or shrank since its letters were counted.
      if (res.total !== shown.slots.items.length) void loadData({ force: true });
    },
    [view, libraries, sort, filters, wallKey, loadData],
  );
  const libraryPages = useLibraryPages(
    wallKey,
    wallKey && gridState.key === wallKey ? gridState.slots : undefined,
    loadLibraryPage,
  );

  // Infinite scroll: fetch the next `/api/v1/items` page for the active Discover grid.
  const gridHasMore =
    gridState.itemsTotal !== undefined &&
    (gridState.itemsOffset ?? 0) < gridState.itemsTotal &&
    gridState.key === gridKeyFor(view, search, sort, filters, ratingSource);

  const loadMoreGridItems = useCallback(async () => {
    const key = gridKeyFor(view, search, sort, filters, ratingSource);
    if (!key || key !== gridState.key || loadMoreInFlightRef.current === key) return;
    const offset = gridState.itemsOffset ?? 0;
    if (gridState.itemsTotal === undefined || offset >= gridState.itemsTotal) return;
    const query = pagedItemsQuery(view, sort);
    if (!query) return;
    loadMoreInFlightRef.current = key;
    setLoadingMore(true);
    setLoadMoreFailed(false);
    const epoch = getCacheEpoch();
    const session = getSessionEpoch();
    try {
      const res = await api.listItems({ ...query, limit: GRID_PAGE_SIZE, offset });
      if (getSessionEpoch() !== session) return;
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
        viewCache.setGrid(
          key,
          {
            series: next.series,
            items: next.items,
            favorites: cached?.favorites,
            itemsTotal: next.itemsTotal,
            itemsOffset: next.itemsOffset,
          },
          epoch,
        );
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

  const watchTogetherBootEnabled = systemInfo?.watch_together_enabled !== false;
  useEffect(() => {
    if (!liveEventsActive) {
      setTogetherInvites([]);
      setUserNotifications([]);
      setUnreadNotificationsCount(0);
      setNotificationsLoaded(false);
      return;
    }
    let debounceTimer: number | null = null;
    let unsubscribe: (() => void) | null = null;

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

    // Defer background SSE & shell inbox fetches briefly so they don't compete with initial route
    // API calls and hero artwork for HTTP/1.1's 6-connection-per-origin limit on cold loads.
    const startTimer = window.setTimeout(() => {
      if (watchTogetherBootEnabled) {
        refreshTogetherInvitesRef.current();
      }
      if (notificationsEnabledRef.current) {
        refreshUserNotificationsRef.current();
      } else {
        setUserNotifications([]);
        setUnreadNotificationsCount(0);
        setNotificationsLoaded(true);
      }

      unsubscribe = subscribeServerEvents({
        onEvent: (ev) => {
          if (ev.type === 'together.invites') {
            if (watchTogetherBootEnabled) refreshTogetherInvitesRef.current();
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
        verifySession: () => verifySessionOnResume(() => api.getMe()),
        onVisibilityResume: () => {
          if (watchTogetherBootEnabled) refreshTogetherInvitesRef.current();
          if (notificationsEnabledRef.current) {
            refreshUserNotificationsRef.current();
          }
          if (!watchingRef.current) handleCatalogMutatedRef.current();
        },
      });
    }, 150);

    return () => {
      window.clearTimeout(startTimer);
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      unsubscribe?.();
    };
  }, [liveEventsActive, userId, notificationsEnabled, watchTogetherBootEnabled]);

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

  const handleSessionExpired = useCallback(() => {
    if (!userRef.current) return;
    dropPendingJoins();
    if (togetherRef.current) clearTogether(togetherRef.current);
    clearAllCaches();
    librariesRef.current = [];
    setLibraries([]);
    setLibrariesLoaded(false);
    setHomeLoaded(false);
    setHomeLoading(false);
    setHomeFailed(HOME_OK);
    setLibrariesFailed(false);
    setMyListLoaded(false);
    setFavoritesLoaded(false);
    setNotificationsLoaded(false);
    setContinueItems([]);
    setNextUpItems([]);
    setWatchlistItems([]);
    setFavoriteItems([]);
    setHomeShelves([]);
    setGridState({ key: '', series: [], items: [] });
    setFacetsState({ libraryId: '', facets: null });
    setTogetherInvites([]);
    setUserNotifications([]);
    setUnreadNotificationsCount(0);
    setShowPrefs(false);
    setShowProfileSwitcher(false);
    setPaletteOpen(false);
    setUser(null);
  }, [dropPendingJoins, togetherRef, clearTogether]);

  useEffect(() => {
    setOnUnauthorized(handleSessionExpired);
    return () => setOnUnauthorized(null);
  }, [handleSessionExpired]);

  async function handleLogout() {
    dropPendingJoins();
    await leaveTogether();
    await api.logout().catch(() => {});
    clearAllCaches();
    librariesRef.current = [];
    setLibraries([]);
    setLibrariesLoaded(false);
    setHomeLoaded(false);
    setHomeLoading(false);
    setHomeFailed(HOME_OK);
    setLibrariesFailed(false);
    setMyListLoaded(false);
    setFavoritesLoaded(false);
    setNotificationsLoaded(false);
    setContinueItems([]);
    setNextUpItems([]);
    setWatchlistItems([]);
    setFavoriteItems([]);
    setHomeShelves([]);
    setGridState({ key: '', series: [], items: [] });
    setUser(null);
    navigateTo({ kind: 'home' });
    bootstrap();
  }

  function handleProfileSwitched(nextUser: User) {
    dropPendingJoins();
    void leaveTogether();
    clearAllCaches();
    librariesRef.current = [];
    setLibraries([]);
    setLibrariesLoaded(false);
    setHomeLoaded(false);
    setHomeLoading(false);
    setHomeFailed(HOME_OK);
    setLibrariesFailed(false);
    setMyListLoaded(false);
    setFavoritesLoaded(false);
    setNotificationsLoaded(false);
    setContinueItems([]);
    setNextUpItems([]);
    setWatchlistItems([]);
    setFavoriteItems([]);
    setHomeShelves([]);
    setGridState({ key: '', series: [], items: [] });
    setFacetsState({ libraryId: '', facets: null });
    setSearch('');
    setFilters({});
    setShowProfileSwitcher(false);
    setShowPrefs(false);
    setDetailRefreshKey((k) => k + 1);
    setUser(nextUser);
    navigateTo({ kind: 'home' });
  }

  if (bootError && !systemInfo) {
    return (
      <div className="lune-backdrop min-h-screen flex items-center justify-center px-6">
        <div role="alert" className="max-w-sm w-full text-center space-y-4">
          <LuneMark alt="Lune" className="w-8 h-8 mx-auto" />
          <div className="space-y-1.5">
            <h1 className="text-lg font-semibold tracking-[-0.02em] text-ink">{bootError.title}</h1>
            <p className="text-sm text-ink-secondary leading-relaxed">{bootError.message}</p>
          </div>
          <button
            type="button"
            onClick={() => void bootstrap()}
            className="inline-flex items-center justify-center h-10 px-5 rounded-full bg-accent hover:bg-accent-hover text-on-accent font-semibold text-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
          >
            Try again
          </button>
        </div>
      </div>
    );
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
          setView({ kind: 'home' });
        }}
        onAuthenticated={(u) => {
          resetUnauthorizedNotice();
          setUser(u);
          setInviteToken(undefined);
          if (window.location.pathname.startsWith('/invite/')) {
            window.history.replaceState({ lune: true }, '', '/');
            setView({ kind: 'home' });
          }
          setSystemInfo({ ...systemInfo, setup_required: false });
        }}
      />
    );
  }

  if (user.totp_required && !user.totp_enabled) {
    return (
      <Suspense
        fallback={
          <div className="lune-backdrop min-h-screen flex items-center justify-center">
            <LuneMark alt="Lune" className="w-7 h-7 animate-pulse" />
          </div>
        }
      >
        <TotpEnrollmentScreen
          user={user}
          onCompleted={() => setUser({ ...user, totp_enabled: true })}
          onSignOut={handleLogout}
        />
      </Suspense>
    );
  }

  const activeGridKey = gridKeyFor(view, search, sort, filters, ratingSource);
  const cachedGrid = activeGridKey ? viewCache.getGrid(activeGridKey) : undefined;
  const gridReady = Boolean(activeGridKey && (gridState.key === activeGridKey || cachedGrid));
  const gridFailed = Boolean(activeGridKey && gridError?.key === activeGridKey && !gridReady);
  const retryGrid = () => void loadData({ force: true });
  const collectionsOff = (
    <PageMessage
      page="Collections"
      title="Collections are turned off"
      text={
        user?.role === 'admin'
          ? 'Turn them on to group films that belong together.'
          : 'Whoever runs this server can turn them on.'
      }
      action={
        user?.role === 'admin'
          ? { label: 'Open library settings', onClick: () => navigateTo({ kind: 'console', section: 'libraries' }) }
          : undefined
      }
    />
  );
  // A library page whose library isn't in hand: the list is still coming, or it failed to load.
  const awaitingLibrary = librariesFailed ? (
    <LoadError title="Couldn’t load this library" onRetry={retryGrid} />
  ) : (
    <LibraryPageSkeleton />
  );
  // When changing filters or sort inside the same library, keep the previous wall visible (dimmed)
  // while the new query loads instead of flashing a skeleton or empty state. Not once it has failed:
  // the old titles would pass for the new result.
  const sameLibraryPrev =
    !gridReady &&
    !gridFailed &&
    view.kind === 'library' &&
    gridState.key.includes(`|library:${view.libraryId}:`) &&
    (gridState.series.length > 0 || (gridState.slots?.items.length ?? 0) > 0);
  const sameSearchPrev =
    !gridReady &&
    !gridFailed &&
    search.trim() !== '' &&
    gridState.key.includes('|search:') &&
    (gridState.series.length > 0 || gridState.items.length > 0);
  const libSeries =
    (activeGridKey && gridState.key === activeGridKey
      ? gridState.series
      : cachedGrid?.series ?? (sameLibraryPrev || sameSearchPrev ? gridState.series : undefined)) ?? [];
  const libItems =
    (activeGridKey && gridState.key === activeGridKey
      ? gridState.items
      : cachedGrid?.items ?? (sameLibraryPrev || sameSearchPrev ? gridState.items : undefined)) ?? [];
  const recentEntries =
    (activeGridKey && gridState.key === activeGridKey ? gridState.recent : cachedGrid?.recent) ?? [];
  const searchEntries = mergeByScore(libSeries, libItems);

  const activeLibrary =
    view.kind === 'library' ? libraries.find((l) => l.id === view.libraryId) ?? null : null;

  // Footer under Discover's grid: an IntersectionObserver sentinel, a spinner while fetching,
  // and a manual retry if a page failed.
  const gridLoadMoreFooter =
    gridHasMore ? (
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
            <span
              className={`w-3.5 h-3.5 rounded-full border-2 border-tone/20 border-t-tone/70 ${loadingMore ? 'motion-safe:animate-spin' : ''}`}
            />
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
  const canAccessRequests = requestsEnabled && !user.is_kids && (user.role === 'admin' || user.can_request !== false);
  const collectionsEnabled = systemInfo.collections_enabled === true;
  const watchTogetherEnabled = systemInfo.watch_together_enabled !== false;

  const activeShellKey: string = isSearching
    ? 'search'
    : view.kind === 'home' ||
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
  // shows its S1 E5 · title line).
  const renderRecentCard = (entry: RecentlyAddedEntry) =>
    entry.type === 'series' ? (
      <SeriesCard
        series={entry.series}
        newEpisodeCount={entry.new_episode_count}
        watched={entry.watched}
        onSelect={openSeries}
        onPreview={tintFrom}
      />
    ) : (
      <MediaCard item={entry.item} watched={entry.watched} onSelect={openItem} onPreview={tintFrom} recent />
    );
  const renderRecentRow = (entry: RecentlyAddedEntry) =>
    entry.type === 'series' ? (
      <SeriesListRow key={recentEntryKey(entry)} series={entry.series} onSelect={openSeries} onPreview={tintFrom} />
    ) : (
      <MediaListRow key={recentEntryKey(entry)} item={entry.item} onSelect={openItem} onPreview={tintFrom} />
    );

  const showHomeStage =
    view.kind === 'home' &&
    !isSearching &&
    (upNextEntries.length > 0 || watchlistItems.length > 0 || homeShelves.some((sh) => sh.entries.length > 0));

  const homePartFailed = homeFailed.upNext || homeFailed.watchlist || homeFailed.shelves.length > 0;
  const homeAllFailed = allOfHomeFailed(homeFailed, {
    libraries: libraries.length,
    librariesFailed,
    shelves: homeShelves.length,
    hasTitles: showHomeStage,
  });

  // Nothing appears twice on Home: each row leaves out what the carousel and the rows above it already
  // show, matching episodes to their series as well as items by id.
  const homeRows = (() => {
    if (view.kind !== 'home') return { watchlist: watchlistItems, recent: homeShelves };
    const seen = new Set(
      stageTitleKeys(upNextEntries, homeDiscovery.unwatched, homeDiscovery.unwatchedSettled, homeShelves),
    );
    const watchlist = watchlistItems.filter((i) => !seenAny(seen, itemTitleKeys(i)));
    watchlist.slice(0, 15).forEach((i) => markSeen(seen, itemTitleKeys(i)));
    const recent = homeShelves.map((sh) => ({
      ...sh,
      entries: sh.entries.filter((e) => !seenAny(seen, recentTitleKeys(e))),
    }));
    return { watchlist, recent };
  })();

  const pendingTogetherInvites = watchTogetherEnabled
    ? togetherInvites.filter((i) => i.room_id !== togetherRoom?.id)
    : [];

  const prefetchShellTarget = (target: ShellTarget) => {
    switch (target.kind) {
      case 'library': {
        const lib = libraries.find((l) => l.id === target.libraryId);
        if (lib) prefetchLibraryView(lib, sort, ratingSource);
        else warmChunk(chunkLoaders.libraryPage);
        break;
      }
      case 'mylist':
        prefetchMyListView();
        break;
      case 'collections':
        prefetchCollectionsView();
        break;
      case 'history':
        warmChunk(chunkLoaders.historyPage);
        break;
      case 'requests':
        warmChunk(chunkLoaders.requestsPage);
        break;
      case 'console':
        prefetchConsoleView(target.section);
        break;
      case 'pair':
        warmChunk(chunkLoaders.devicePair);
        break;
      case 'together':
        warmChunk(chunkLoaders.watchTogetherPeople);
        warmChunk(chunkLoaders.watchTogetherJoin);
        break;
      default:
        break;
    }
  };

  // Title pages: where Back goes when there is no earlier page.
  const titleFallback: View | null =
    view.kind === 'item'
      ? { kind: 'home' }
      : view.kind === 'series'
        ? libraryOrHome(view.libraryId, libraries, librariesLoaded && !librariesFailed)
        : view.kind === 'collection'
          ? { kind: 'collections' }
          : null;
  const titleBack = titleFallback
    ? { label: backLabelFor(titleFallback), onBack: () => goBack(titleFallback) }
    : undefined;

  const shellNav: ShellNavProps = {
    user,
    libraries,
    librariesLoaded,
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
          loading: !notificationsLoaded,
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
    onPrefetch: prefetchShellTarget,
    onOpenSearch: () => setPaletteOpen(true),
    onOpenPreferences: () => {
      warmChunk(chunkLoaders.preferencesModal);
      setShowPrefs(true);
    },
    onOpenProfileSwitcher: () => {
      warmChunk(chunkLoaders.profileSwitcher);
      askToLeave(() => setShowProfileSwitcher(true));
    },
    onSignOut: () => askToLeave(() => void handleLogout()),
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
      label: 'Favourites',
      detail: 'My List',
      keywords: 'favorites favourites liked hearts saved',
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
      label: 'Switch profile',
      detail: 'Change household profile',
      keywords: 'profile user account kids household pin',
      icon: <Users className={iconClass} />,
      run: () => askToLeave(() => setShowProfileSwitcher(true)),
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
    <div className="lune-backdrop isolate min-h-dvh flex">
      {!isWatchView && (
        <a
          href="#main-content"
          onClick={(e) => {
            // Following the hash would fire `popstate`, which the router treats as Back.
            e.preventDefault();
            document.getElementById('main-content')?.focus();
          }}
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[80] focus:inline-flex focus:items-center focus:h-11 focus:px-5 focus:rounded-full focus:bg-accent focus:text-on-accent focus:text-sm font-semibold focus:shadow-lg focus:outline-none focus:ring-2 focus:ring-tone/55"
        >
          Skip to content
        </a>
      )}
      {!isWatchView && <AppSidebar {...shellNav} />}

      <div className={`flex-1 min-w-0 flex flex-col ${isWatchView ? '' : MOBILE_TAB_BAR_PADDING}`}>
      {!isWatchView && <MobileTopBar {...shellNav} back={titleBack} />}

      {/* Full-Bleed Detail Pages (Item / Series) */}
      {isFullBleedPage ? (
        <main id="main-content" tabIndex={-1} className="flex-1 w-full focus:outline-none">
          <ChunkErrorBoundary resetKey={viewToPath(view)}>
          {view.kind === 'item' && (
            <Suspense
              fallback={
                <DetailHeroSkeleton
                  backLabel={backLabelFor({ kind: 'home' })}
                  onBack={() => goBack({ kind: 'home' })}
                />
              }
            >
              <ItemDetailPage
                key={view.itemId}
                itemId={view.itemId}
                initialItem={view.initialItem}
                isAdmin={user.role === 'admin'}
                collectionsEnabled={collectionsEnabled}
                refreshKey={detailRefreshKey}
                backLabel={backLabelFor({ kind: 'home' })}
                onBack={() => goBack({ kind: 'home' })}
                onGoHome={() => navigateTo({ kind: 'home' })}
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
            </Suspense>
          )}
          {view.kind === 'collection' && (
            collectionsEnabled ? (
              <Suspense
                fallback={
                  <DetailHeroSkeleton
                    backLabel={backLabelFor({ kind: 'collections' })}
                    onBack={() => goBack({ kind: 'collections' })}
                  />
                }
              >
                <CollectionDetailPage
                  key={view.collectionId}
                  collectionId={view.collectionId}
                  isAdmin={user.role === 'admin'}
                  backLabel={backLabelFor({ kind: 'collections' })}
                  onBack={() => goBack({ kind: 'collections' })}
                  onGoHome={() => navigateTo({ kind: 'home' })}
                  onSelectItem={(it) => navigateTo({ kind: 'item', itemId: it.id, initialItem: it })}
                  onPlay={(it) => startPlayback(it)}
                  onDeleted={() => navigateTo({ kind: 'collections' })}
                />
              </Suspense>
            ) : (
              <div className="max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-12 py-5 sm:py-8">{collectionsOff}</div>
            )
          )}
          {view.kind === 'series' && (
            <Suspense
              fallback={
                <DetailHeroSkeleton
                  backLabel={titleBack!.label}
                  onBack={titleBack!.onBack}
                />
              }
            >
              <SeriesDetailPage
                key={`${view.libraryId}:${view.title}`}
                libraryId={view.libraryId}
                title={view.title}
                initialSeries={view.initialSeries}
                isAdmin={user.role === 'admin'}
                backLabel={titleBack!.label}
                onBack={titleBack!.onBack}
                onGoHome={() => navigateTo({ kind: 'home' })}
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
            </Suspense>
          )}
          </ChunkErrorBoundary>
        </main>
      ) : (
        <div
          id={showHomeStage ? 'main-content' : undefined}
          tabIndex={showHomeStage ? -1 : undefined}
          className="flex-1 min-w-0 flex flex-col focus:outline-none"
        >
        {showHomeStage && (
          <HomeStage
            upNext={upNextEntries}
            shelves={homeShelves}
            unwatched={homeDiscovery.unwatched}
            discoverySettled={homeDiscovery.unwatchedSettled}
            onRemoveUpNext={handleRemoveContinueWatching}
            startAt={entryStageCardRef.current.get(currentEntryIdRef.current)}
            onFront={(keys) => entryStageCardRef.current.set(currentEntryIdRef.current, keys)}
            onPlay={(it) => startPlayback(it)}
            onOpenItem={(it) => navigateTo({ kind: 'item', itemId: it.id, initialItem: it })}
            onOpenSeries={(ser) =>
              navigateTo({ kind: 'series', libraryId: ser.library_id, title: ser.title, initialSeries: ser })
            }
          />
        )}
        {/* Standard Padded Container Views */}
        <main
          id={showHomeStage ? undefined : 'main-content'}
          tabIndex={showHomeStage ? undefined : -1}
          className={`flex-1 w-full mx-auto px-4 sm:px-6 lg:px-12 focus:outline-none ${
            // The console is a working surface: let it use the whole window.
            view.kind === 'console' ? '' : 'max-w-[1600px] '
          }${
            showHomeStage ? 'pt-10 sm:pt-12 pb-5 sm:pb-8' : 'py-5 sm:py-8'
          }${
            view.kind === 'library' && activeLibrary && !isSearching && viewMode === 'poster'
              ? ' xl:h-dvh xl:flex-none xl:flex xl:flex-col xl:pt-7 xl:pb-3'
              : ''
          }`}
        >
          <ChunkErrorBoundary resetKey={viewToPath(view)}>
          {view.kind === 'not_found' && (
            <div className="py-24 flex flex-col items-center text-center">
              <h1 className="text-[34px] sm:text-[44px] font-bold tracking-[-0.04em] leading-none text-ink">
                Page not found
              </h1>
              <p className="mt-3 text-[15px] text-ink-secondary max-w-md leading-relaxed">
                We couldn’t find a page at this address.
              </p>
              <button
                type="button"
                onClick={() => navigateTo({ kind: 'home' })}
                className="mt-6 inline-flex items-center justify-center h-11 px-6 rounded-full bg-accent hover:bg-accent-hover text-on-accent font-semibold text-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              >
                Go home
              </button>
            </div>
          )}

          {view.kind === 'console' && user.role !== 'admin' && (
            <PageMessage
              page="Console"
              title="The Console is for admins"
              text="It’s where this server is looked after. Whoever runs it can open it."
              action={{ label: 'Go home', onClick: () => navigateTo({ kind: 'home' }) }}
            />
          )}
          {view.kind === 'console' && user.role === 'admin' && (
            <Suspense fallback={<RouteFallback />}>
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
                requestsEnabled={requestsEnabled}
                requestSettings={view.settings === true}
                onRequestSettings={(open) =>
                  open
                    ? navigateTo({ kind: 'console', section: 'requests', settings: true })
                    : goToTargetOrBack({ kind: 'console', section: 'requests' })
                }
                onOpenRequested={openRequestedTitle}
                onBadgesChange={setConsoleBadges}
                currentUserId={user.id}
                libraries={libraries}
                librariesLoaded={librariesLoaded}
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
            </Suspense>
          )}

          {view.kind === 'collections' && (
            collectionsEnabled ? (
              <Suspense fallback={<PosterGridSkeleton count={8} />}>
                <CollectionsPage
                  isAdmin={user.role === 'admin'}
                  onSelectCollection={(collectionId) =>
                    navigateTo({ kind: 'collection', collectionId })
                  }
                />
              </Suspense>
            ) : (
              collectionsOff
            )
          )}

          {view.kind === 'history' && (
            <Suspense fallback={<RouteFallback />}>
              <HistoryPage
                subject={view.insight?.kind === 'user' ? undefined : view.insight}
                onBack={() => goToTargetOrBack({ kind: 'history' })}
                onOpenTitle={(insight) => navigateTo({ kind: 'history', insight })}
                onOpen={(e) => navigateTo({ kind: 'item', itemId: e.item_id, initialItem: e.item })}
                onOpenInLibrary={openInsightInLibrary}
                onResume={(e, fromMS) => e.item && startPlayback(e.item, fromMS ? { startPositionMS: fromMS } : undefined)}
              />
            </Suspense>
          )}

          {view.kind === 'requests' && (
            canAccessRequests ? (
              <Suspense fallback={<PosterGridSkeleton count={12} />}>
                <RequestsPage
                  user={user}
                  onSelectItem={(itemId) => navigateTo({ kind: 'item', itemId })}
                  onSelectSeries={(libraryId, title) => navigateTo({ kind: 'series', libraryId, title })}
                  onOpenConsole={() => navigateTo({ kind: 'console', section: 'requests' })}
                  onAccessChanged={refreshRequestAccess}
                />
              </Suspense>
            ) : (
              <RequestsUnavailable
                serverOff={!requestsEnabled}
                isAdmin={user.role === 'admin'}
                onOpenSettings={() => navigateTo({ kind: 'console', section: 'requests', settings: true })}
              />
            )
          )}

          {view.kind === 'pair' && (
            <Suspense fallback={<RouteFallback />}>
              <DevicePair publicUrl={systemInfo.public_url} />
            </Suspense>
          )}

          {view.kind === 'together' && (
            <div className="relative space-y-6">
              <header className="min-w-0">
                <h1 className="text-[34px] sm:text-[44px] font-bold tracking-[-0.04em] leading-none text-ink">
                  Watch Together
                </h1>
                <p className="mt-2 text-[15px] text-ink-secondary text-balance">
                  Press play at the same moment, wherever you both are.
                </p>
              </header>
              <Suspense fallback={<RouteFallback />}>
                {systemInfo.watch_together_enabled !== false ? (
                  <WatchTogetherPeople
                    lead={
                      <div className="space-y-4">
                        <WatchTogetherPendingInvites
                          invites={togetherInvites}
                          onAccept={acceptTogetherInvite}
                          onDecline={declineTogetherInvite}
                        />
                        <WatchTogetherJoin key={view.code ?? ''} initialCode={view.code} onJoin={joinTogetherByCode} />
                      </div>
                    }
                  />
                ) : (
                  <div className="max-w-xl space-y-4">
                    <WatchTogetherPendingInvites
                      invites={togetherInvites}
                      onAccept={acceptTogetherInvite}
                      onDecline={declineTogetherInvite}
                    />
                    <WatchTogetherJoin key={view.code ?? ''} initialCode={view.code} onJoin={joinTogetherByCode} />
                  </div>
                )}
              </Suspense>
            </div>
          )}

          {isSearching && (() => {
            const count = libSeries.length + libItems.length;
            const firstPoster = searchEntries
              .map((e) => (e.kind === 'series' ? e.series.poster_url : e.item.poster_url))
              .find(Boolean);
            const searchLoading = !gridReady && !gridFailed;
            return (
              <div className="relative">
                <HoverAmbient fallback={firstPoster} resetKey={search.trim()} />
                <GridHeader
                  title={<>“{search.trim()}”</>}
                  subtitle={
                    searchLoading && count === 0
                      ? 'Searching…'
                      : count === 0
                        ? undefined
                        : `${count} ${count === 1 ? 'result' : 'results'} ${activeLibrary ? `in ${activeLibrary.name}` : 'across your libraries'}`
                  }
                  tools={
                    <>
                      {count > 0 && <ViewToggle mode={viewMode} onChange={setViewMode} />}
                      <button type="button" onClick={() => setSearch('')} className={BAR_PILL}>
                        <X className="w-4 h-4" aria-hidden="true" />
                        Clear search
                      </button>
                    </>
                  }
                />
                {gridFailed ? (
                  <LoadError title="Couldn’t load these results" onRetry={retryGrid} />
                ) : searchLoading && count === 0 ? (
                  viewMode === 'list' ? (
                    <ListRowsSkeleton count={6} className="relative mt-6" />
                  ) : (
                    <PosterGridSkeleton count={10} className="relative mt-7" />
                  )
                ) : count === 0 ? (
                  <GridEmpty
                    message={`Nothing ${activeLibrary ? `in ${activeLibrary.name}` : 'in your libraries'} matches “${search.trim()}”. Try a shorter word, or a person’s name.`}
                  />
                ) : viewMode === 'list' ? (
                  <div className={`relative mt-6 flex flex-col transition-opacity ${searchLoading ? 'opacity-60' : ''}`}>
                    {searchEntries.map((entry) =>
                      entry.kind === 'series' ? (
                        <SeriesListRow
                          key={`${entry.series.library_id}:${entry.series.title}`}
                          series={entry.series}
                          onPreview={tintFrom}
                          onSelect={(ser) =>
                    navigateTo({ kind: 'series', libraryId: ser.library_id, title: ser.title, initialSeries: ser })}
                        />
                      ) : (
                        <MediaListRow key={entry.item.id} item={entry.item} onPreview={tintFrom} onSelect={(it) => navigateTo({ kind: 'item', itemId: it.id, initialItem: it })} />
                      ),
                    )}
                  </div>
                ) : (
                  <div className={`relative mt-7 lune-poster-grid transition-opacity ${searchLoading ? 'opacity-60' : ''}`}>
                    {searchEntries.map((entry) =>
                      entry.kind === 'series' ? (
                        <SeriesCard
                          key={`${entry.series.library_id}:${entry.series.title}`}
                          series={entry.series}
                          onPreview={tintFrom}
                          onSelect={(ser) =>
                    navigateTo({ kind: 'series', libraryId: ser.library_id, title: ser.title, initialSeries: ser })}
                        />
                      ) : (
                        <MediaCard key={entry.item.id} item={entry.item} onPreview={tintFrom} onSelect={(it) => navigateTo({ kind: 'item', itemId: it.id, initialItem: it })} />
                      ),
                    )}
                  </div>
                )}
              </div>
            );
          })()}

          {view.kind === 'home' && !isSearching && (
            <div className="space-y-10">
              {homeAllFailed && <LoadError title="Couldn’t load Home" retrying={homeLoading} onRetry={retryGrid} />}
              {!homeAllFailed && homeFailed.upNext && upNextEntries.length === 0 && (
                <ShelfFailed name="Continue watching" retrying={homeLoading} onRetry={retryGrid} />
              )}
              {!homeAllFailed && homeFailed.watchlist && watchlistItems.length === 0 && (
                <ShelfFailed name="My watchlist" retrying={homeLoading} onRetry={retryGrid} />
              )}
              {homeRows.watchlist.length > 0 && (
                <MediaShelf
                  itemCount={homeRows.watchlist.length}
                  header={
                    <button
                      type="button"
                      onClick={() => navigateTo({ kind: 'mylist', tab: 'watchlist' })}
                      className="group inline-flex items-center gap-1 text-lg font-semibold tracking-[-0.02em] text-ink hover:text-ink transition-colors cursor-pointer"
                    >
                      <span>My watchlist</span>
                      <ChevronRight className="w-4 h-4 text-ink-secondary group-hover:text-ink group-hover:translate-x-0.5 transition-all" />
                    </button>
                  }
                >
                  {homeRows.watchlist.slice(0, 15).map((item) => (
                    <div key={item.id} className={SHELF_CARD_CLASS}>
                      <MediaCard
                        item={item}
                        onSelect={(it) =>
                          navigateTo({ kind: 'item', itemId: it.id, initialItem: it })
                        }
                        onPreview={tintFrom}
                        onRemove={handleRemoveWatchlist}
                        removeLabel="Remove from watchlist"
                      />
                    </div>
                  ))}
                </MediaShelf>
              )}

              {homeAllFailed ? null : libraries.length === 0 ? (
                !librariesLoaded || homeLoading ? (
                  <HomePageSkeleton />
                ) : librariesFailed ? (
                  <LoadError title="Couldn’t load your libraries" onRetry={retryGrid} />
                ) : (
                  <Suspense fallback={null}>
                    <HomeStart
                      isAdmin={user.role === 'admin'}
                      onChanged={handleCatalogMutated}
                      onOpenConsole={() => navigateTo({ kind: 'console', section: 'libraries' })}
                    />
                  </Suspense>
                )
              ) : homeShelves.length === 0 && (!homeLoaded || homeLoading) ? (
                <HomePageSkeleton />
              ) : homeLoaded && !showHomeStage && !homePartFailed ? (
                <Suspense fallback={null}>
                  <HomeFilling
                    libraries={libraries}
                    isAdmin={user.role === 'admin'}
                    onChanged={handleCatalogMutated}
                    onOpenConsole={() => navigateTo({ kind: 'console', section: 'libraries' })}
                  />
                </Suspense>
              ) : (
                homeRows.recent.map(({ library, entries }) => {
                  const count = entries.length;
                  if (homeFailed.shelves.includes(library.id) && !homeShelves.some((sh) => sh.library.id === library.id && sh.entries.length > 0)) {
                    return (
                      <ShelfFailed
                        key={library.id}
                        name={`Recently added in ${library.name}`}
                        retrying={homeLoading}
                        onRetry={retryGrid}
                      />
                    );
                  }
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
                          <span>Recently added in {library.name}</span>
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

          {view.kind === 'mylist' && (() => {
            const firstLib = sortLibraries(libraries)[0];
            const listLoading =
              view.tab === 'favorites'
                ? !favoritesLoaded && favoriteItems.length === 0
                : !myListLoaded && watchlistItems.length === 0;
            const listFailed =
              view.tab === 'favorites'
                ? myListFailed.favorites && favoriteItems.length === 0
                : myListFailed.watchlist && watchlistItems.length === 0;
            return (
              <Suspense fallback={<PosterGridSkeleton count={10} />}>
                <MyListPage
                  tab={view.tab}
                  onTabChange={(tab) => navigateTo({ kind: 'mylist', tab })}
                  watchlistItems={watchlistItems}
                  favoriteItems={favoriteItems}
                  loading={listLoading}
                  failed={listFailed}
                  onRetry={retryGrid}
                  viewMode={viewMode}
                  onViewModeChange={setViewMode}
                  onSelectItem={(it) => navigateTo({ kind: 'item', itemId: it.id, initialItem: it })}
                  onRemoveWatchlist={handleRemoveWatchlist}
                  onRemoveFavorite={handleRemoveFavorite}
                  browseLabel={firstLib ? `Browse ${firstLib.name}` : undefined}
                  onBrowse={firstLib ? () => navigateTo({ kind: 'library', libraryId: firstLib.id }) : undefined}
                />
              </Suspense>
            );
          })()}

          {view.kind === 'recent' && !recentLibrary && awaitingLibrary}

          {view.kind === 'recent' && recentLibrary && (
            <div className="relative">
              <HoverAmbient
                fallback={recentEntries
                  .map((e) => (e.type === 'series' ? e.series.poster_url : e.item.poster_url))
                  .find(Boolean)}
                resetKey={recentLibrary.id}
              />
              <GridHeader
                back={{ label: backLabelFor({ kind: 'home' }), onBack: () => goBack({ kind: 'home' }) }}
                title="Recently added"
                subtitle={
                  !gridReady
                    ? recentLibrary.name
                    : `${recentLibrary.name} · the latest ${recentEntries.length} ${recentEntries.length === 1 ? 'addition' : 'additions'}`
                }
                tools={
                  <>
                    {recentEntries.length > 0 && <ViewToggle mode={viewMode} onChange={setViewMode} />}
                    <button
                      type="button"
                      onClick={() => navigateTo({ kind: 'library', libraryId: recentLibrary.id })}
                      className={BAR_PILL}
                    >
                      All of {recentLibrary.name}
                      <ChevronRight className="w-4 h-4 -mr-1" aria-hidden="true" />
                    </button>
                  </>
                }
              />
              {gridFailed ? (
                <LoadError title="Couldn’t load what’s new" onRetry={retryGrid} />
              ) : !gridReady ? (
                viewMode === 'list' ? (
                  <ListRowsSkeleton count={8} className="relative mt-6" />
                ) : (
                  <PosterGridSkeleton count={12} className="relative mt-7" />
                )
              ) : recentEntries.length === 0 ? (
                <GridEmpty message={`Nothing has been added to ${recentLibrary.name} yet. A scan from the Console fills it.`} />
              ) : viewMode === 'list' ? (
                <div className="relative mt-6 flex flex-col">{recentEntries.map(renderRecentRow)}</div>
              ) : (
                <div className="relative mt-7 lune-poster-grid">
                  {recentEntries.map((entry) => (
                    <Fragment key={recentEntryKey(entry)}>{renderRecentCard(entry)}</Fragment>
                  ))}
                </div>
              )}
            </div>
          )}

          {view.kind === 'discover' && (() => {
            const count = libSeries.length + libItems.length;
            const kindLabel =
              view.filterKind === 'genre' ? 'Genre' : view.filterKind === 'studio' ? 'Studio' : 'Cast and crew';
            return (
              <div className="relative">
                <HoverAmbient
                  fallback={[...libItems.map((i) => i.poster_url), ...libSeries.map((x) => x.poster_url)].find(Boolean)}
                  resetKey={`${view.filterKind}:${view.value}`}
                />
                <GridHeader
                  back={{ label: backLabelFor({ kind: 'home' }), onBack: () => goBack({ kind: 'home' }) }}
                  title={view.value}
                  subtitle={
                    !gridReady
                      ? kindLabel
                      : `${kindLabel} · ${count}${gridHasMore ? '+' : ''} ${count === 1 && !gridHasMore ? 'title' : 'titles'} in your libraries`
                  }
                  tools={
                    count > 0 ? (
                      <>
                        <ViewToggle mode={viewMode} onChange={setViewMode} />
                        <SortMenu sort={sort} onChange={setSort} />
                      </>
                    ) : undefined
                  }
                />
                {gridFailed ? (
                  <LoadError title={`Couldn’t load ${view.value}`} onRetry={retryGrid} />
                ) : !gridReady ? (
                  viewMode === 'list' ? (
                    <ListRowsSkeleton count={8} className="relative mt-6" />
                  ) : (
                    <PosterGridSkeleton count={12} className="relative mt-7" />
                  )
                ) : count === 0 ? (
                  <GridEmpty message={`Nothing in your libraries matches “${view.value}”.`} />
                ) : viewMode === 'list' ? (
                  <div className="relative mt-6 flex flex-col">
                    {libSeries.map((x) => (
                      <SeriesListRow key={`${x.library_id}:${x.title}`} series={x} onPreview={tintFrom} onSelect={(ser) =>
                    navigateTo({ kind: 'series', libraryId: ser.library_id, title: ser.title, initialSeries: ser })} />
                    ))}
                    {libItems.map((item) => (
                      <MediaListRow key={item.id} item={item} onPreview={tintFrom} onSelect={(it) => navigateTo({ kind: 'item', itemId: it.id, initialItem: it })} />
                    ))}
                  </div>
                ) : (
                  <div className="relative mt-7 lune-poster-grid">
                    {libSeries.map((x) => (
                      <SeriesCard key={`${x.library_id}:${x.title}`} series={x} onPreview={tintFrom} onSelect={(ser) =>
                    navigateTo({ kind: 'series', libraryId: ser.library_id, title: ser.title, initialSeries: ser })} />
                    ))}
                    {libItems.map((item) => (
                      <MediaCard key={item.id} item={item} onPreview={tintFrom} onSelect={(it) => navigateTo({ kind: 'item', itemId: it.id, initialItem: it })} />
                    ))}
                  </div>
                )}
                {gridLoadMoreFooter}
              </div>
            );
          })()}

          {view.kind === 'library' && !activeLibrary && !isSearching && awaitingLibrary}

          {view.kind === 'library' && activeLibrary && !isSearching && (() => {
            const wall =
              (gridState.key === activeGridKey ? gridState : cachedGrid) ?? (sameLibraryPrev ? gridState : undefined);
            const libFilms = wall?.slots?.items ?? [];
            const visibleSeries = activeLibrary.kind === 'anime' && animeFilter === 'movies' ? [] : libSeries;
            const visibleItems = activeLibrary.kind === 'anime' && animeFilter === 'series' ? [] : libFilms;
            const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
            const filmTotal = libFilms.length;
            const filtered = countActiveFilters(filters) > 0 || Boolean(filters.favorite);
            const libraryLoading = !gridFailed && !gridReady && !sameLibraryPrev;
            const librarySubtitle = libraryLoading || gridFailed
              ? activeLibrary.kind === 'movies'
                ? plural(activeLibrary.item_count, 'film', 'films')
                : activeLibrary.kind === 'shows'
                  ? plural(activeLibrary.item_count, 'episode', 'episodes')
                  : plural(activeLibrary.item_count, 'item', 'items')
              : filtered
                ? activeLibrary.kind === 'movies'
                  ? `${filmTotal} of ${plural(activeLibrary.item_count, 'film', 'films')}`
                  : `Showing ${[
                      visibleSeries.length > 0 || activeLibrary.kind === 'shows'
                        ? plural(visibleSeries.length, 'series', 'series')
                        : null,
                      activeLibrary.kind !== 'shows' && (visibleItems.length > 0 || visibleSeries.length === 0)
                        ? activeLibrary.kind === 'anime'
                          ? plural(filmTotal, 'film', 'films')
                          : plural(filmTotal, 'title', 'titles')
                        : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}`
                : activeLibrary.kind === 'shows'
                  ? `${plural(libSeries.length, 'series', 'series')} · ${plural(activeLibrary.item_count, 'episode', 'episodes')}`
                  : activeLibrary.kind === 'anime'
                    ? [
                        libSeries.length > 0 ? plural(libSeries.length, 'series', 'series') : null,
                        filmTotal > 0 ? plural(filmTotal, 'film', 'films') : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')
                    : activeLibrary.kind === 'movies'
                      ? plural(activeLibrary.item_count, 'film', 'films')
                      : plural(activeLibrary.item_count, 'item', 'items');
            const activeFilterCount = countActiveFilters(filters);
            // Stays while it is narrowing the list, or there would be no way back from an empty one.
            const showAnimeSwitch =
              activeLibrary.kind === 'anime' && (animeFilter !== 'all' || (libSeries.length > 0 && filmTotal > 0));
            return (
              <Suspense fallback={<LibraryPageSkeleton />}>
                <LibraryPage
                  library={activeLibrary}
                  subtitle={librarySubtitle}
                  series={visibleSeries}
                  items={visibleItems}
                  letters={wall?.letters}
                  onNeedItems={libraryPages.want}
                  pagesFailed={libraryPages.failed}
                  onRetryPages={libraryPages.retry}
                  loading={libraryLoading}
                  refreshing={sameLibraryPrev}
                  loadError={gridFailed ? `Couldn’t load ${activeLibrary.name}` : undefined}
                  onRetry={retryGrid}
                  facets={activeFacets}
                  filters={filters}
                  onFiltersChange={setFilters}
                  sort={sort}
                  onSortChange={setSort}
                  viewMode={viewMode}
                  onViewModeChange={setViewMode}
                  animeFilter={showAnimeSwitch ? animeFilter : undefined}
                  onAnimeFilterChange={showAnimeSwitch ? setAnimeFilter : undefined}
                  emptyMessage={
                    filters.favorite && activeFilterCount === 0
                      ? `No favourites in ${activeLibrary.name} yet.`
                      : activeFilterCount > 0
                        ? `Nothing in ${activeLibrary.name} matches these filters.`
                        : `${activeLibrary.name} is empty. Run a scan in Console to fill it.`
                  }
                  onOpenItem={(it) => navigateTo({ kind: 'item', itemId: it.id, initialItem: it })}
                  onOpenSeries={(ser) =>
                    navigateTo({ kind: 'series', libraryId: ser.library_id, title: ser.title, initialSeries: ser })
                  }
                  onPlay={(it) => startPlayback(it)}
                  onScrollContainerChange={handleLibraryScrollContainer}
                />
              </Suspense>
            );
          })()}
          </ChunkErrorBoundary>
        </main>
        </div>
      )}
      </div>

      {!isWatchView && <MobileTabBar {...shellNav} />}

      {paletteOpen && (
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
          onShowAllResults={(q, libraryId) =>
            askToLeave(() => {
              if (libraryId) {
                if (view.kind !== 'library' || view.libraryId !== libraryId) {
                  navigateTo({ kind: 'library', libraryId });
                }
              } else if (view.kind !== 'home') {
                navigateTo({ kind: 'home' });
              }
              setSearch(q);
            })
          }
        />
      )}

      {view.kind === 'watch' && (
        <ChunkErrorBoundary resetKey={`watch:${view.itemId}`}>
          <Suspense
            fallback={
              <div className="fixed inset-0 z-50 bg-black flex items-center justify-center">
                <LuneMark alt="Lune" className="w-8 h-8 animate-pulse" />
              </div>
            }
          >
          <TheaterPlayer
            key={view.itemId}
            itemId={view.itemId}
            initialItem={view.initialItem ?? viewCache.getItemDetail(view.itemId) ?? undefined}
            animeLibraryIds={new Set(libraries.filter((l) => l.kind === 'anime').map((l) => l.id))}
            launchOptions={view.launchOptions}
            userPreferences={user.preferences}
            userId={user.id}
            onPreferencesSaved={(preferences) =>
              setUser((prev) => (prev?.id === user.id ? { ...prev, preferences } : prev))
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
            isAdmin={user.role === 'admin'}
          />
          </Suspense>
        </ChunkErrorBoundary>
      )}

      {showPrefs && (
        <ChunkErrorBoundary resetKey="prefs" compact>
          <Suspense fallback={null}>
          <PreferencesModal
            user={user}
            serverVersion={systemInfo.version}
            tagline={systemInfo.tagline}
            onClose={() => setShowPrefs(false)}
            onUserChanged={(changes) => setUser((prev) => (prev?.id === user.id ? { ...prev, ...changes } : prev))}
            onWatchStateImported={() => {
              handleCatalogMutated();
              setDetailRefreshKey((k) => k + 1);
            }}
            onOpenProfiles={() => {
              setShowPrefs(false);
              askToLeave(() => setShowProfileSwitcher(true));
            }}
            watchTogetherEnabled={watchTogetherEnabled}
            onOpenWatchTogether={() => {
              setShowPrefs(false);
              navigateTo({ kind: 'together' });
            }}
          />
          </Suspense>
        </ChunkErrorBoundary>
      )}

      {watchTogetherEnabled && view.kind !== 'together' && pendingTogetherInvites.length > 0 && (
        <ChunkErrorBoundary resetKey="toasts" compact>
          <Suspense fallback={null}>
            <WatchTogetherInviteToasts
              // Already in the room you were invited to: nothing to answer.
              invites={pendingTogetherInvites}
              onAccept={acceptTogetherInvite}
              onDecline={declineTogetherInvite}
            />
          </Suspense>
        </ChunkErrorBoundary>
      )}

      {showProfileSwitcher && (
        <ChunkErrorBoundary resetKey="profiles" compact>
          <Suspense fallback={null}>
            <ProfileSwitcherModal
              currentUser={user}
              onClose={() => setShowProfileSwitcher(false)}
              onSwitched={handleProfileSwitched}
              onUserUpdated={setUser}
            />
          </Suspense>
        </ChunkErrorBoundary>
      )}
    </div>
    </RatingSourcesContext.Provider>
    </PosterBadgesContext.Provider>
  );
}
