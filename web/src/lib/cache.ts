import type {
  ActiveStream,
  AdminUser,
  AuditEvent,
  CollectionDetail,
  CollectionSummary,
  ContinueWatchingItem,
  DiscoverItem,
  DiscoverSort,
  HealthStatus,
  Invite,
  Library,
  LibraryFacets,
  MediaItemDetail,
  MediaItemSummary,
  MediaRequest,
  NextUpItem,
  PlaybackStats,
  RatingSource,
  RecentlyAddedEntry,
  SeriesDetail,
  SeriesSummary,
  SeriesTrackPreference,
  SimilarMediaResponse,
} from './api';

interface CacheEntry<T> {
  value: T;
  fetchedAt: number;
  epoch: number;
}

export interface HomeData {
  continueItems: ContinueWatchingItem[];
  nextUpItems: NextUpItem[];
  watchlistItems: MediaItemSummary[];
  homeShelves: {
    library: Library;
    entries: RecentlyAddedEntry[];
  }[];
}

export interface MyListData {
  watchlistItems: MediaItemSummary[];
  favoriteItems: MediaItemSummary[];
}

export interface GridViewData {
  series: SeriesSummary[];
  items: MediaItemSummary[];
  favorites?: MediaItemSummary[];
  /** Recently Added cards in server order (the "Recently Added in <Library>" page). */
  recent?: RecentlyAddedEntry[];
  /** Server-side `total` for the paginated `/api/v1/items` query behind `items`. */
  itemsTotal?: number;
  /** Raw rows fetched so far (before client-side episode filtering); the next page's `offset`. */
  itemsOffset?: number;
}

export interface CollectionsListData {
  collections: CollectionSummary[];
  total: number;
}

export interface AdminConsoleCacheData {
  health: HealthStatus | null;
  streams: ActiveStream[];
  transcodingEnabled: boolean;
  events: AuditEvent[];
  users: AdminUser[];
  invites: Invite[];
  pendingRequestsCount: number;
  restorePending: boolean;
  dismissedIds: string[];
}

export interface RequestsViewState {
  activeTab: 'discover' | 'mine' | 'all';
  discoverTab: 'trending' | 'movies' | 'tv' | 'anime';
  sort: DiscoverSort;
  genre: number;
  year: number;
  dateFrom: string;
  dateTo: string;
  minRating: number;
  language: string;
  availability: 'all' | 'requestable' | 'available';
  searchInput: string;
  debouncedQuery: string;
  discoverItems: DiscoverItem[];
  nextPage: number;
  serverHasMore: boolean;
  ratingSource: RatingSource;
  requests: MediaRequest[];
  pendingCount: number;
}

const DEFAULT_FRESH_MS = 30_000;
const MAX_CACHE_ENTRIES = 80;

let catalogEpoch = 1;

function putBounded<T>(map: Map<string, CacheEntry<T>>, key: string, value: T): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, { value, fetchedAt: Date.now(), epoch: catalogEpoch });
}

function getEntry<T>(map: Map<string, CacheEntry<T>>, key: string): CacheEntry<T> | undefined {
  return map.get(key);
}

function isFresh<T>(entry: CacheEntry<T> | undefined, freshMs = DEFAULT_FRESH_MS): boolean {
  if (!entry) return false;
  if (entry.epoch !== catalogEpoch) return false;
  return Date.now() - entry.fetchedAt < freshMs;
}

// ---------------------------------------------------------------------------
// In-flight request deduplication: when hover prefetching or early bootstrap
// starts a request before a component mounts, the component awaits the exact
// same Promise instead of firing a duplicate HTTP request.
// ---------------------------------------------------------------------------

const inFlight = new Map<string, Promise<unknown>>();

export function dedupeInFlight<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
  const existing = inFlight.get(key) as Promise<T> | undefined;
  if (existing) return existing;
  const p = fetcher().finally(() => {
    if (inFlight.get(key) === p) inFlight.delete(key);
  });
  inFlight.set(key, p);
  return p;
}

// ---------------------------------------------------------------------------
// Reload persistence: libraries + Home are mirrored to localStorage for the signed-in user,
// so a browser refresh paints the last Home immediately and revalidates in the background.
// Restored entries are always stale (fetchedAt 0). Nothing is restored until the caller has
// confirmed the session (GET /auth/me) and the snapshot belongs to that same user.
// ---------------------------------------------------------------------------

const SNAPSHOT_KEY = 'lune_home_snapshot';
const SNAPSHOT_VERSION = 1;
/** Snapshots older than this are discarded rather than shown. */
const SNAPSHOT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

interface HomeSnapshot {
  v: number;
  userId: string;
  savedAt: number;
  libraries?: Library[];
  home?: HomeData;
}

let persistUserId: string | null = null;

function readSnapshot(): HomeSnapshot | null {
  try {
    if (typeof window === 'undefined') return null;
    const raw = window.localStorage.getItem(SNAPSHOT_KEY);
    if (!raw) return null;
    const snap = JSON.parse(raw) as HomeSnapshot;
    if (!snap || snap.v !== SNAPSHOT_VERSION || typeof snap.userId !== 'string') return null;
    return snap;
  } catch {
    return null;
  }
}

function removeSnapshot(): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.removeItem(SNAPSHOT_KEY);
  } catch {
    // ignore storage errors
  }
}

function writeSnapshot(): void {
  if (!persistUserId || typeof window === 'undefined') return;
  const snap: HomeSnapshot = {
    v: SNAPSHOT_VERSION,
    userId: persistUserId,
    savedAt: Date.now(),
    libraries: librariesCache?.value,
    home: homeCache?.value,
  };
  try {
    window.localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(snap));
  } catch {
    // Quota exceeded or storage disabled: drop the snapshot rather than keep a stale one.
    removeSnapshot();
  }
}

let librariesCache: CacheEntry<Library[]> | undefined;
let homeCache: CacheEntry<HomeData> | undefined;
let homeDiscoveryCache: (CacheEntry<MediaItemSummary[]> & { userId: string }) | undefined;
let myListCache: CacheEntry<MyListData> | undefined;
let favoritesCache: CacheEntry<MediaItemSummary[]> | undefined;
let requestsStateCache: RequestsViewState | undefined;
let adminConsoleCache: CacheEntry<AdminConsoleCacheData> | undefined;
let adminWeekStatsCache: CacheEntry<PlaybackStats> | undefined;
const collectionsListCache = new Map<string, CacheEntry<CollectionsListData>>();
const collectionDetailCache = new Map<string, CacheEntry<CollectionDetail>>();
const libraryFacetsCache = new Map<string, CacheEntry<LibraryFacets>>();
const gridCache = new Map<string, CacheEntry<GridViewData>>();
const itemDetailCache = new Map<string, CacheEntry<MediaItemDetail>>();
const itemSimilarCache = new Map<string, CacheEntry<SimilarMediaResponse>>();
const seriesDetailCache = new Map<string, CacheEntry<SeriesDetail>>();
const seriesTrackPrefCache = new Map<string, CacheEntry<SeriesTrackPreference>>();

export function seriesCacheKey(libraryId: string, title: string): string {
  return `${libraryId}:${title.toLowerCase()}`;
}

/**
 * Marks all cached views stale without evicting them, so Back/Forward navigation
 * still renders immediately on frame 0 while revalidating silently in the background.
 */
export function invalidateCatalogCache(): void {
  catalogEpoch += 1;
}

/** Completely clears all caches, including the reload snapshot (call on sign-out / profile switch). */
export function clearAllCaches(): void {
  catalogEpoch += 1;
  persistUserId = null;
  removeSnapshot();
  inFlight.clear();
  librariesCache = undefined;
  homeCache = undefined;
  homeDiscoveryCache = undefined;
  myListCache = undefined;
  favoritesCache = undefined;
  requestsStateCache = undefined;
  adminConsoleCache = undefined;
  adminWeekStatsCache = undefined;
  collectionsListCache.clear();
  collectionDetailCache.clear();
  libraryFacetsCache.clear();
  gridCache.clear();
  itemDetailCache.clear();
  itemSimilarCache.clear();
  seriesDetailCache.clear();
  seriesTrackPrefCache.clear();
}

export const viewCache = {
  /**
   * Binds reload persistence to the confirmed signed-in user. When the stored snapshot belongs
   * to that user (and nothing is cached in memory yet), it is restored as stale entries and its
   * data returned so the caller can hydrate state; a snapshot of anyone else is deleted.
   */
  bindUser(userId: string): { libraries?: Library[]; home?: HomeData } | undefined {
    persistUserId = userId;
    const snap = readSnapshot();
    if (!snap) return undefined;
    if (snap.userId !== userId || Date.now() - snap.savedAt > SNAPSHOT_MAX_AGE_MS) {
      removeSnapshot();
      return undefined;
    }
    const restored: { libraries?: Library[]; home?: HomeData } = {};
    if (!librariesCache && Array.isArray(snap.libraries)) {
      librariesCache = { value: snap.libraries, fetchedAt: 0, epoch: catalogEpoch };
      restored.libraries = snap.libraries;
    }
    if (!homeCache && snap.home && Array.isArray(snap.home.homeShelves)) {
      const home: HomeData = {
        continueItems: snap.home.continueItems ?? [],
        nextUpItems: snap.home.nextUpItems ?? [],
        watchlistItems: snap.home.watchlistItems ?? [],
        homeShelves: snap.home.homeShelves,
      };
      homeCache = { value: home, fetchedAt: 0, epoch: catalogEpoch };
      restored.home = home;
    }
    return restored;
  },

  getLibraries(): Library[] | undefined {
    return librariesCache?.value;
  },
  isLibrariesFresh(freshMs = 60_000): boolean {
    return isFresh(librariesCache, freshMs);
  },
  setLibraries(libs: Library[]): void {
    librariesCache = { value: libs, fetchedAt: Date.now(), epoch: catalogEpoch };
    writeSnapshot();
  },

  getHome(): HomeData | undefined {
    return homeCache?.value;
  },
  isHomeFresh(freshMs = DEFAULT_FRESH_MS): boolean {
    return isFresh(homeCache, freshMs);
  },
  setHome(data: HomeData): void {
    homeCache = { value: data, fetchedAt: Date.now(), epoch: catalogEpoch };
    writeSnapshot();
  },

  getHomeDiscovery(userId: string): MediaItemSummary[] | undefined {
    return homeDiscoveryCache?.userId === userId ? homeDiscoveryCache.value : undefined;
  },
  isHomeDiscoveryFresh(userId: string, freshMs = 120_000): boolean {
    return homeDiscoveryCache?.userId === userId && isFresh(homeDiscoveryCache, freshMs);
  },
  setHomeDiscovery(userId: string, items: MediaItemSummary[]): void {
    homeDiscoveryCache = { userId, value: items, fetchedAt: Date.now(), epoch: catalogEpoch };
  },

  getMyList(): MyListData | undefined {
    return myListCache?.value;
  },
  isMyListFresh(freshMs = DEFAULT_FRESH_MS): boolean {
    return isFresh(myListCache, freshMs);
  },
  setMyList(data: MyListData): void {
    const now = Date.now();
    myListCache = { value: data, fetchedAt: now, epoch: catalogEpoch };
    favoritesCache = { value: data.favoriteItems, fetchedAt: now, epoch: catalogEpoch };
  },

  getFavorites(): MediaItemSummary[] | undefined {
    return favoritesCache?.value ?? myListCache?.value.favoriteItems;
  },
  isFavoritesFresh(freshMs = DEFAULT_FRESH_MS): boolean {
    return isFresh(favoritesCache, freshMs) || isFresh(myListCache, freshMs);
  },
  setFavorites(items: MediaItemSummary[]): void {
    favoritesCache = { value: items, fetchedAt: Date.now(), epoch: catalogEpoch };
    if (myListCache) {
      myListCache = {
        ...myListCache,
        value: { ...myListCache.value, favoriteItems: items },
      };
    }
  },

  getCollections(query = ''): CollectionsListData | undefined {
    return getEntry(collectionsListCache, query)?.value;
  },
  isCollectionsFresh(query = '', freshMs = DEFAULT_FRESH_MS): boolean {
    return isFresh(getEntry(collectionsListCache, query), freshMs);
  },
  setCollections(query: string, data: CollectionsListData): void {
    putBounded(collectionsListCache, query, data);
  },

  getCollectionDetail(collectionId: string): CollectionDetail | undefined {
    return getEntry(collectionDetailCache, collectionId)?.value;
  },
  isCollectionDetailFresh(collectionId: string, freshMs = DEFAULT_FRESH_MS): boolean {
    return isFresh(getEntry(collectionDetailCache, collectionId), freshMs);
  },
  setCollectionDetail(collectionId: string, detail: CollectionDetail): void {
    putBounded(collectionDetailCache, collectionId, detail);
  },

  getLibraryFacets(libraryId: string): LibraryFacets | undefined {
    return getEntry(libraryFacetsCache, libraryId)?.value;
  },
  isLibraryFacetsFresh(libraryId: string, freshMs = 60_000): boolean {
    return isFresh(getEntry(libraryFacetsCache, libraryId), freshMs);
  },
  setLibraryFacets(libraryId: string, facets: LibraryFacets): void {
    putBounded(libraryFacetsCache, libraryId, facets);
  },

  getGrid(key: string): GridViewData | undefined {
    return getEntry(gridCache, key)?.value;
  },
  isGridFresh(key: string, freshMs = DEFAULT_FRESH_MS): boolean {
    return isFresh(getEntry(gridCache, key), freshMs);
  },
  setGrid(key: string, data: GridViewData): void {
    putBounded(gridCache, key, data);
  },

  getItemDetail(itemId: string): MediaItemDetail | undefined {
    return getEntry(itemDetailCache, itemId)?.value;
  },
  isItemDetailFresh(itemId: string, freshMs = DEFAULT_FRESH_MS): boolean {
    return isFresh(getEntry(itemDetailCache, itemId), freshMs);
  },
  setItemDetail(itemId: string, detail: MediaItemDetail): void {
    putBounded(itemDetailCache, itemId, detail);
  },

  getItemSimilar(itemId: string): SimilarMediaResponse | undefined {
    return getEntry(itemSimilarCache, itemId)?.value;
  },
  isItemSimilarFresh(itemId: string, freshMs = 120_000): boolean {
    return isFresh(getEntry(itemSimilarCache, itemId), freshMs);
  },
  setItemSimilar(itemId: string, res: SimilarMediaResponse): void {
    putBounded(itemSimilarCache, itemId, res);
  },

  getSeriesDetail(libraryId: string, title: string): SeriesDetail | undefined {
    return getEntry(seriesDetailCache, seriesCacheKey(libraryId, title))?.value;
  },
  isSeriesDetailFresh(libraryId: string, title: string, freshMs = DEFAULT_FRESH_MS): boolean {
    return isFresh(getEntry(seriesDetailCache, seriesCacheKey(libraryId, title)), freshMs);
  },
  setSeriesDetail(libraryId: string, title: string, detail: SeriesDetail): void {
    putBounded(seriesDetailCache, seriesCacheKey(libraryId, title), detail);
  },

  getSeriesTrackPref(libraryId: string, title: string): SeriesTrackPreference | undefined {
    return getEntry(seriesTrackPrefCache, seriesCacheKey(libraryId, title))?.value;
  },
  isSeriesTrackPrefFresh(libraryId: string, title: string, freshMs = 60_000): boolean {
    return isFresh(getEntry(seriesTrackPrefCache, seriesCacheKey(libraryId, title)), freshMs);
  },
  setSeriesTrackPref(libraryId: string, title: string, pref: SeriesTrackPreference): void {
    putBounded(seriesTrackPrefCache, seriesCacheKey(libraryId, title), pref);
  },

  getAdminConsole(): AdminConsoleCacheData | undefined {
    return adminConsoleCache?.value;
  },
  isAdminConsoleFresh(freshMs = 15_000): boolean {
    return isFresh(adminConsoleCache, freshMs);
  },
  setAdminConsole(data: AdminConsoleCacheData): void {
    adminConsoleCache = { value: data, fetchedAt: Date.now(), epoch: catalogEpoch };
  },

  getAdminWeekStats(): PlaybackStats | undefined {
    return adminWeekStatsCache?.value;
  },
  isAdminWeekStatsFresh(freshMs = 60_000): boolean {
    return isFresh(adminWeekStatsCache, freshMs);
  },
  setAdminWeekStats(stats: PlaybackStats): void {
    adminWeekStatsCache = { value: stats, fetchedAt: Date.now(), epoch: catalogEpoch };
  },

  getRequestsState(): RequestsViewState | undefined {
    return requestsStateCache;
  },
  setRequestsState(state: RequestsViewState): void {
    requestsStateCache = state;
  },
};
