import type {
  ContinueWatchingItem,
  DiscoverItem,
  DiscoverSort,
  Library,
  LibraryFacets,
  MediaItemDetail,
  MediaItemSummary,
  MediaRequest,
  NextUpItem,
  RatingSource,
  RecentlyAddedEntry,
  SeriesDetail,
  SeriesSummary,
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
    window.localStorage.removeItem(SNAPSHOT_KEY);
  } catch {
    // ignore storage errors
  }
}

function writeSnapshot(): void {
  if (!persistUserId) return;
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
let myListCache: CacheEntry<MyListData> | undefined;
let requestsStateCache: RequestsViewState | undefined;
const libraryFacetsCache = new Map<string, CacheEntry<LibraryFacets>>();
const gridCache = new Map<string, CacheEntry<GridViewData>>();
const itemDetailCache = new Map<string, CacheEntry<MediaItemDetail>>();
const itemSimilarCache = new Map<string, CacheEntry<SimilarMediaResponse>>();
const seriesDetailCache = new Map<string, CacheEntry<SeriesDetail>>();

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
  librariesCache = undefined;
  homeCache = undefined;
  myListCache = undefined;
  requestsStateCache = undefined;
  libraryFacetsCache.clear();
  gridCache.clear();
  itemDetailCache.clear();
  itemSimilarCache.clear();
  seriesDetailCache.clear();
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

  getMyList(): MyListData | undefined {
    return myListCache?.value;
  },
  isMyListFresh(freshMs = DEFAULT_FRESH_MS): boolean {
    return isFresh(myListCache, freshMs);
  },
  setMyList(data: MyListData): void {
    myListCache = { value: data, fetchedAt: Date.now(), epoch: catalogEpoch };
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

  getRequestsState(): RequestsViewState | undefined {
    return requestsStateCache;
  },
  setRequestsState(state: RequestsViewState): void {
    requestsStateCache = state;
  },
};
