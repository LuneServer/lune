import type {
  ActiveStream,
  AdminUser,
  AuditEvent,
  CollectionDetail,
  CollectionSummary,
  ContinueWatchingItem,
  DiscoverItem,
  HealthStatus,
  Invite,
  Library,
  LibraryFacets,
  MediaItemDetail,
  MediaItemSummary,
  NextUpItem,
  PlaybackStats,
  RecentlyAddedEntry,
  SeriesDetail,
  SeriesSummary,
  SeriesTrackPreference,
  SimilarMediaResponse,
  TitleLetter,
} from './api';
import type { BrowseFilters, DiscoverTab, RequestCounts, RequestPage } from './requestStatus';
import type { HistoryControlsState } from '../components/insights/useHistoryQuery';
import type { HistoryList } from './historyPages';
import type { TitleSlots } from './libraryWall';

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

/** Where each first letter starts in a library's series and in its films, when sorted by name. */
export interface LibraryLetters {
  series?: TitleLetter[];
  items?: TitleLetter[];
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
  /** A library's films by position, loaded a page at a time (`items` is then empty). */
  slots?: TitleSlots;
  letters?: LibraryLetters;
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
  activeTab: 'browse' | 'mine' | 'approve';
  discoverTab: DiscoverTab;
  filters: BrowseFilters;
  searchInput: string;
  debouncedQuery: string;
  discoverItems: DiscoverItem[];
  /** The tab, search, filters and rating source `discoverItems` answers. */
  discoverKey: string;
  nextPage: number;
  serverHasMore: boolean;
  counts: { mine: RequestCounts; all: RequestCounts };
  /** Loaded request lists, by scope and group. */
  lists: Map<string, RequestPage>;
}

/** A History page as it was left, so Back returns to the same day. */
export interface HistoryViewState {
  controls: HistoryControlsState;
  showShort: boolean;
  insightsOpen: boolean;
  /** Unset when the page was left before the plays for its filters had loaded; likewise `stats`. */
  list?: HistoryList;
  stats: PlaybackStats | null;
}

const DEFAULT_FRESH_MS = 30_000;
const MAX_CACHE_ENTRIES = 80;

let catalogEpoch = 1;

/** Bumped only by clearAllCaches (sign-out / profile switch), unlike catalogEpoch. */
let sessionEpoch = 1;

/**
 * Returns the current cache epoch. Capture it when a request starts and pass it to viewCache.set*
 * so a response that lands after an invalidation, sign-out or profile switch isn't stored as fresh.
 */
export function getCacheEpoch(): number {
  return catalogEpoch;
}

/**
 * Returns the current session epoch. Compare it before applying a response to UI state: a change
 * means the user signed out or switched profile, so the response belongs to someone else.
 */
export function getSessionEpoch(): number {
  return sessionEpoch;
}

function acceptEpoch(expectedEpoch?: number): boolean {
  return expectedEpoch === undefined || expectedEpoch === catalogEpoch;
}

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
// In-flight request deduplication: scoped to the current catalogEpoch so a
// post-invalidation or post-profile-switch caller never awaits a stale request.
// ---------------------------------------------------------------------------

const inFlight = new Map<string, Promise<unknown>>();

export function dedupeInFlight<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
  const scopedKey = `${catalogEpoch}:${key}`;
  const existing = inFlight.get(scopedKey) as Promise<T> | undefined;
  if (existing) return existing;
  const p = fetcher().finally(() => {
    if (inFlight.get(scopedKey) === p) inFlight.delete(scopedKey);
  });
  inFlight.set(scopedKey, p);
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
let requestsStateCache: Partial<RequestsViewState> | undefined;
let adminConsoleCache: CacheEntry<AdminConsoleCacheData> | undefined;
let adminWeekStatsCache: CacheEntry<PlaybackStats> | undefined;
const collectionsListCache = new Map<string, CacheEntry<CollectionsListData>>();
const collectionDetailCache = new Map<string, CacheEntry<CollectionDetail>>();
/** Bumped by every local collection edit, so collection fetches started before it can't write pre-edit data back. */
let collectionsVersion = 1;

/** Capture with getCacheEpoch() when a collections list or detail fetch starts; pass both to the setter. */
export function getCollectionsVersion(): number {
  return collectionsVersion;
}

function acceptCollectionsVersion(expected?: number): boolean {
  return expected === undefined || expected === collectionsVersion;
}
const historyStates = new Map<string, HistoryViewState>();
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
 * Clears in-flight deduplication entries so new callers never reuse pre-mutation fetches.
 */
export function invalidateCatalogCache(): void {
  catalogEpoch += 1;
  inFlight.clear();
}

/** Completely clears all caches, including the reload snapshot (call on sign-out / profile switch). */
export function clearAllCaches(): void {
  catalogEpoch += 1;
  sessionEpoch += 1;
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
  historyStates.clear();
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
  setLibraries(libs: Library[], expectedEpoch?: number): boolean {
    if (!acceptEpoch(expectedEpoch)) return false;
    librariesCache = { value: libs, fetchedAt: Date.now(), epoch: catalogEpoch };
    writeSnapshot();
    return true;
  },

  getHome(): HomeData | undefined {
    return homeCache?.value;
  },
  isHomeFresh(freshMs = DEFAULT_FRESH_MS): boolean {
    return isFresh(homeCache, freshMs);
  },
  setHome(data: HomeData, expectedEpoch?: number): boolean {
    if (!acceptEpoch(expectedEpoch)) return false;
    homeCache = { value: data, fetchedAt: Date.now(), epoch: catalogEpoch };
    writeSnapshot();
    return true;
  },

  getHomeDiscovery(userId: string): MediaItemSummary[] | undefined {
    return homeDiscoveryCache?.userId === userId ? homeDiscoveryCache.value : undefined;
  },
  isHomeDiscoveryFresh(userId: string, freshMs = 120_000): boolean {
    return homeDiscoveryCache?.userId === userId && isFresh(homeDiscoveryCache, freshMs);
  },
  setHomeDiscovery(userId: string, items: MediaItemSummary[], expectedEpoch?: number): boolean {
    if (!acceptEpoch(expectedEpoch)) return false;
    homeDiscoveryCache = { userId, value: items, fetchedAt: Date.now(), epoch: catalogEpoch };
    return true;
  },

  getMyList(): MyListData | undefined {
    return myListCache?.value;
  },
  isMyListFresh(freshMs = DEFAULT_FRESH_MS): boolean {
    return isFresh(myListCache, freshMs);
  },
  setMyList(data: MyListData, expectedEpoch?: number): boolean {
    if (!acceptEpoch(expectedEpoch)) return false;
    const now = Date.now();
    myListCache = { value: data, fetchedAt: now, epoch: catalogEpoch };
    favoritesCache = { value: data.favoriteItems, fetchedAt: now, epoch: catalogEpoch };
    return true;
  },

  getFavorites(): MediaItemSummary[] | undefined {
    return favoritesCache?.value ?? myListCache?.value.favoriteItems;
  },
  isFavoritesFresh(freshMs = DEFAULT_FRESH_MS): boolean {
    return isFresh(favoritesCache, freshMs) || isFresh(myListCache, freshMs);
  },
  setFavorites(items: MediaItemSummary[], expectedEpoch?: number): boolean {
    if (!acceptEpoch(expectedEpoch)) return false;
    favoritesCache = { value: items, fetchedAt: Date.now(), epoch: catalogEpoch };
    if (myListCache) {
      myListCache = {
        ...myListCache,
        value: { ...myListCache.value, favoriteItems: items },
      };
    }
    return true;
  },

  getCollections(query = ''): CollectionsListData | undefined {
    return getEntry(collectionsListCache, query)?.value;
  },
  isCollectionsFresh(query = '', freshMs = DEFAULT_FRESH_MS): boolean {
    return isFresh(getEntry(collectionsListCache, query), freshMs);
  },
  setCollections(
    query: string,
    data: CollectionsListData,
    expectedEpoch?: number,
    expectedCollectionsVersion?: number,
  ): boolean {
    if (!acceptEpoch(expectedEpoch) || !acceptCollectionsVersion(expectedCollectionsVersion)) return false;
    putBounded(collectionsListCache, query, data);
    return true;
  },

  getCollectionDetail(collectionId: string): CollectionDetail | undefined {
    return getEntry(collectionDetailCache, collectionId)?.value;
  },
  isCollectionDetailFresh(collectionId: string, freshMs = DEFAULT_FRESH_MS): boolean {
    return isFresh(getEntry(collectionDetailCache, collectionId), freshMs);
  },
  setCollectionDetail(
    collectionId: string,
    detail: CollectionDetail,
    expectedEpoch?: number,
    expectedCollectionsVersion?: number,
  ): boolean {
    if (!acceptEpoch(expectedEpoch) || !acceptCollectionsVersion(expectedCollectionsVersion)) return false;
    putBounded(collectionDetailCache, collectionId, detail);
    return true;
  },
  /**
   * Records a collection after any local edit, add, remove, reorder or create (collections have no
   * SSE event): updates its detail entry, patches it into the unfiltered list, and drops filtered
   * list entries since the edit may change which searches it matches.
   */
  upsertCollectionDetail(detail: CollectionDetail): void {
    collectionsVersion += 1;
    putBounded(collectionDetailCache, detail.id, detail);
    const unfiltered = collectionsListCache.get('');
    collectionsListCache.clear();
    if (!unfiltered) return;
    const { items: _items, ...summary } = detail;
    const list = unfiltered.value.collections;
    const exists = list.some((c) => c.id === detail.id);
    collectionsListCache.set('', {
      ...unfiltered,
      value: {
        collections: exists
          ? list.map((c) => (c.id === detail.id ? summary : c))
          : [summary, ...list],
        total: exists ? unfiltered.value.total : unfiltered.value.total + 1,
      },
    });
  },
  /** Removes a deleted collection from both the detail and list caches. */
  deleteCollection(collectionId: string): void {
    collectionsVersion += 1;
    collectionDetailCache.delete(collectionId);
    for (const [key, entry] of Array.from(collectionsListCache.entries())) {
      const filtered = entry.value.collections.filter((c) => c.id !== collectionId);
      if (filtered.length !== entry.value.collections.length) {
        putBounded(collectionsListCache, key, {
          collections: filtered,
          total: Math.max(0, entry.value.total - 1),
        });
      }
    }
  },

  getLibraryFacets(libraryId: string): LibraryFacets | undefined {
    return getEntry(libraryFacetsCache, libraryId)?.value;
  },
  isLibraryFacetsFresh(libraryId: string, freshMs = 60_000): boolean {
    return isFresh(getEntry(libraryFacetsCache, libraryId), freshMs);
  },
  setLibraryFacets(libraryId: string, facets: LibraryFacets, expectedEpoch?: number): boolean {
    if (!acceptEpoch(expectedEpoch)) return false;
    putBounded(libraryFacetsCache, libraryId, facets);
    return true;
  },

  getGrid(key: string): GridViewData | undefined {
    return getEntry(gridCache, key)?.value;
  },
  isGridFresh(key: string, freshMs = DEFAULT_FRESH_MS): boolean {
    return isFresh(getEntry(gridCache, key), freshMs);
  },
  setGrid(key: string, data: GridViewData, expectedEpoch?: number): boolean {
    if (!acceptEpoch(expectedEpoch)) return false;
    putBounded(gridCache, key, data);
    return true;
  },

  getItemDetail(itemId: string): MediaItemDetail | undefined {
    return getEntry(itemDetailCache, itemId)?.value;
  },
  isItemDetailFresh(itemId: string, freshMs = DEFAULT_FRESH_MS): boolean {
    return isFresh(getEntry(itemDetailCache, itemId), freshMs);
  },
  setItemDetail(itemId: string, detail: MediaItemDetail, expectedEpoch?: number): boolean {
    if (!acceptEpoch(expectedEpoch)) return false;
    putBounded(itemDetailCache, itemId, detail);
    return true;
  },

  getItemSimilar(itemId: string): SimilarMediaResponse | undefined {
    return getEntry(itemSimilarCache, itemId)?.value;
  },
  isItemSimilarFresh(itemId: string, freshMs = 120_000): boolean {
    return isFresh(getEntry(itemSimilarCache, itemId), freshMs);
  },
  setItemSimilar(itemId: string, res: SimilarMediaResponse, expectedEpoch?: number): boolean {
    if (!acceptEpoch(expectedEpoch)) return false;
    putBounded(itemSimilarCache, itemId, res);
    return true;
  },

  getSeriesDetail(libraryId: string, title: string): SeriesDetail | undefined {
    return getEntry(seriesDetailCache, seriesCacheKey(libraryId, title))?.value;
  },
  isSeriesDetailFresh(libraryId: string, title: string, freshMs = DEFAULT_FRESH_MS): boolean {
    return isFresh(getEntry(seriesDetailCache, seriesCacheKey(libraryId, title)), freshMs);
  },
  setSeriesDetail(libraryId: string, title: string, detail: SeriesDetail, expectedEpoch?: number): boolean {
    if (!acceptEpoch(expectedEpoch)) return false;
    putBounded(seriesDetailCache, seriesCacheKey(libraryId, title), detail);
    return true;
  },

  getSeriesTrackPref(libraryId: string, title: string): SeriesTrackPreference | undefined {
    return getEntry(seriesTrackPrefCache, seriesCacheKey(libraryId, title))?.value;
  },
  isSeriesTrackPrefFresh(libraryId: string, title: string, freshMs = 60_000): boolean {
    return isFresh(getEntry(seriesTrackPrefCache, seriesCacheKey(libraryId, title)), freshMs);
  },
  setSeriesTrackPref(
    libraryId: string,
    title: string,
    pref: SeriesTrackPreference,
    expectedEpoch?: number,
  ): boolean {
    if (!acceptEpoch(expectedEpoch)) return false;
    putBounded(seriesTrackPrefCache, seriesCacheKey(libraryId, title), pref);
    return true;
  },
  deleteSeriesTrackPref(libraryId: string, title: string): void {
    seriesTrackPrefCache.delete(seriesCacheKey(libraryId, title));
  },

  getAdminConsole(): AdminConsoleCacheData | undefined {
    return adminConsoleCache?.value;
  },
  isAdminConsoleFresh(freshMs = 15_000): boolean {
    return isFresh(adminConsoleCache, freshMs);
  },
  setAdminConsole(data: AdminConsoleCacheData, expectedEpoch?: number): boolean {
    if (!acceptEpoch(expectedEpoch)) return false;
    adminConsoleCache = { value: data, fetchedAt: Date.now(), epoch: catalogEpoch };
    return true;
  },

  getAdminWeekStats(): PlaybackStats | undefined {
    return adminWeekStatsCache?.value;
  },
  isAdminWeekStatsFresh(freshMs = 60_000): boolean {
    return isFresh(adminWeekStatsCache, freshMs);
  },
  setAdminWeekStats(stats: PlaybackStats, expectedEpoch?: number): boolean {
    if (!acceptEpoch(expectedEpoch)) return false;
    adminWeekStatsCache = { value: stats, fetchedAt: Date.now(), epoch: catalogEpoch };
    return true;
  },

  getHistoryState(key: string): HistoryViewState | undefined {
    return historyStates.get(key);
  },
  /** Keeps the few pages Back is likely to reach; a long history is a lot of rows. */
  setHistoryState(key: string, state: HistoryViewState): void {
    historyStates.delete(key);
    historyStates.set(key, state);
    if (historyStates.size > 5) historyStates.delete(historyStates.keys().next().value!);
  },

  getRequestsState(): Partial<RequestsViewState> | undefined {
    return requestsStateCache;
  },
  patchRequestsState(patch: Partial<RequestsViewState>): void {
    requestsStateCache = { ...requestsStateCache, ...patch };
  },
};
