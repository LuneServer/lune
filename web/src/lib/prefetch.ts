import {
  api,
  type Library,
  type MediaItemDetail,
  type RatingSource,
  type SeriesDetail,
  type SortOption,
} from './api';
import { dedupeInFlight, seriesCacheKey, viewCache } from './cache';
export { artworkThumbUrl } from './artworkUrl';

/**
 * Shared dynamic-import chunk loaders so React.lazy and hover/focus/bootstrap prefetching
 * warm the exact same chunks without duplicating import paths.
 */
export const chunkLoaders = {
  authScreen: () => import('../components/AuthScreen'),
  totpScreen: () => import('../components/TotpEnrollmentScreen'),
  libraryPage: () => import('../components/library/LibraryPage'),
  myListPage: () => import('../components/MyListPage'),
  itemDetail: () => import('../components/ItemDetailPage'),
  seriesDetail: () => import('../components/SeriesDetailPage'),
  theaterPlayer: () => import('../components/TheaterPlayer'),
  adminConsole: () => import('../components/AdminConsole'),
  consoleLibraries: () => import('../components/console/ConsoleLibraries'),
  consoleUsers: () => import('../components/console/ConsoleUsers'),
  consoleInvites: () => import('../components/console/ConsoleInvites'),
  consoleActivity: () => import('../components/console/ConsoleActivity'),
  consoleRequests: () => import('../components/console/ConsoleRequests'),
  consolePlayback: () => import('../components/console/ConsolePlayback'),
  consoleWatchTogether: () => import('../components/console/ConsoleWatchTogether'),
  consoleNetwork: () => import('../components/console/ConsoleNetwork'),
  consoleNotifications: () => import('../components/console/ConsoleNotifications'),
  consoleAPIKeys: () => import('../components/console/ConsoleAPIKeys'),
  consoleMaintenance: () => import('../components/console/ConsoleMaintenance'),
  collectionsPage: () => import('../components/CollectionsPage'),
  collectionDetail: () => import('../components/CollectionDetailPage'),
  requestsPage: () => import('../components/RequestsPage'),
  watchInsights: () => import('../components/WatchInsights'),
  insightsDetail: () => import('../components/InsightsDetail'),
  devicePair: () => import('../components/DevicePair'),
  watchTogetherJoin: () => import('../components/WatchTogetherJoin'),
  watchTogetherPeople: () => import('../components/WatchTogetherPeople'),
  preferencesModal: () => import('../components/PreferencesModal'),
  profileSwitcher: () => import('../components/ProfileSwitcherModal'),
};

export function preloadConsoleSection(section: string): void {
  switch (section) {
    case 'libraries':
      void chunkLoaders.consoleLibraries();
      break;
    case 'users':
      void chunkLoaders.consoleUsers();
      break;
    case 'invites':
      void chunkLoaders.consoleInvites();
      break;
    case 'activity':
      void chunkLoaders.consoleActivity();
      break;
    case 'requests':
      void chunkLoaders.consoleRequests();
      break;
    case 'playback':
      void chunkLoaders.consolePlayback();
      void chunkLoaders.consoleWatchTogether();
      break;
    case 'insights':
      void chunkLoaders.watchInsights();
      break;
    case 'network':
      void chunkLoaders.consoleNetwork();
      break;
    case 'notifications':
      void chunkLoaders.consoleNotifications();
      void chunkLoaders.consoleAPIKeys();
      break;
    case 'maintenance':
      void chunkLoaders.consoleMaintenance();
      break;
    default:
      break;
  }
}

export function fetchLibrariesDedupe(): Promise<Library[]> {
  return dedupeInFlight('libraries', async () => {
    const res = await api.listLibraries();
    viewCache.setLibraries(res.libraries);
    return res.libraries;
  });
}

export function prefetchItemDetail(itemId: string): Promise<MediaItemDetail | null> {
  void chunkLoaders.itemDetail();
  if (viewCache.isItemDetailFresh(itemId)) {
    return Promise.resolve(viewCache.getItemDetail(itemId) ?? null);
  }
  return dedupeInFlight(`item:${itemId}`, async () => {
    const detail = await api.getItem(itemId);
    viewCache.setItemDetail(itemId, detail);
    return detail;
  }).catch(() => null);
}

export function prefetchItemSimilar(itemId: string): void {
  if (viewCache.isItemSimilarFresh(itemId)) return;
  void dedupeInFlight(`similar:${itemId}`, async () => {
    const res = await api.getSimilarItems(itemId, 12);
    viewCache.setItemSimilar(itemId, res);
    return res;
  }).catch(() => {});
}

export function prefetchSeriesDetail(libraryId: string, title: string): Promise<SeriesDetail | null> {
  void chunkLoaders.seriesDetail();
  if (viewCache.isSeriesDetailFresh(libraryId, title)) {
    return Promise.resolve(viewCache.getSeriesDetail(libraryId, title) ?? null);
  }
  const key = `series:${seriesCacheKey(libraryId, title)}`;
  return dedupeInFlight(key, async () => {
    const detail = await api.getSeriesDetail(libraryId, title);
    viewCache.setSeriesDetail(libraryId, title, detail);
    return detail;
  }).catch(() => null);
}

export function prefetchSeriesTrackPref(libraryId: string, title: string): void {
  if (viewCache.isSeriesTrackPrefFresh(libraryId, title)) return;
  const key = `series-track:${seriesCacheKey(libraryId, title)}`;
  void dedupeInFlight(key, async () => {
    const pref = await api.getSeriesTrackPreference(libraryId, title);
    viewCache.setSeriesTrackPref(libraryId, title, pref);
    return pref;
  }).catch(() => {});
}

export function prefetchLibraryView(
  lib: Library,
  sort: SortOption,
  ratingSource: RatingSource,
  pageSize = 120,
): void {
  void chunkLoaders.libraryPage();
  if (!viewCache.isLibraryFacetsFresh(lib.id)) {
    void dedupeInFlight(`facets:${lib.id}`, async () => {
      const facets = await api.getLibraryFacets(lib.id);
      viewCache.setLibraryFacets(lib.id, facets);
      return facets;
    }).catch(() => {});
  }
  const gKey = `${ratingSource}|library:${lib.id}:${sort}`;
  if (viewCache.isGridFresh(gKey)) return;

  void dedupeInFlight(`grid:${gKey}`, async () => {
    if (lib.kind === 'shows') {
      const sRes = await api.listSeries({ library_id: lib.id, sort });
      const data = { series: sRes.series, items: [] };
      viewCache.setGrid(gKey, data);
      return data;
    }
    if (lib.kind === 'movies') {
      const iRes = await api.listItems({ library_id: lib.id, sort, limit: pageSize });
      const items = iRes.items.filter((m) => m.kind !== 'episode');
      const data = { series: [], items, itemsTotal: iRes.total, itemsOffset: iRes.items.length };
      viewCache.setGrid(gKey, data);
      return data;
    }
    const [sRes, iRes] = await Promise.all([
      api.listSeries({ library_id: lib.id, sort }),
      api.listItems({
        library_id: lib.id,
        ...(lib.kind === 'anime' ? { kind: 'movie' } : {}),
        sort,
        limit: pageSize,
      }),
    ]);
    const items = iRes.items.filter((m) => m.kind !== 'episode');
    const data = { series: sRes.series, items, itemsTotal: iRes.total, itemsOffset: iRes.items.length };
    viewCache.setGrid(gKey, data);
    return data;
  }).catch(() => {});
}

export function prefetchMyListView(): void {
  void chunkLoaders.myListPage();
  if (viewCache.isMyListFresh()) return;
  void dedupeInFlight('mylist', async () => {
    const [wlRes, favRes] = await Promise.all([
      api.listWatchlist(200).catch(() => ({ items: [], total: 0 })),
      api.listFavorites(200).catch(() => ({ items: [], total: 0 })),
    ]);
    const data = { watchlistItems: wlRes.items, favoriteItems: favRes.items };
    viewCache.setMyList(data);
    return data;
  }).catch(() => {});
}

export function prefetchCollectionsView(): void {
  void chunkLoaders.collectionsPage();
  if (viewCache.isCollectionsFresh('')) return;
  void dedupeInFlight('collections:', async () => {
    const res = await api.listCollections({ limit: 200 });
    const data = { collections: res.collections ?? [], total: res.total ?? 0 };
    viewCache.setCollections('', data);
    return data;
  }).catch(() => {});
}

export function prefetchCollectionDetail(collectionId: string): void {
  void chunkLoaders.collectionDetail();
  if (viewCache.isCollectionDetailFresh(collectionId)) return;
  void dedupeInFlight(`collection:${collectionId}`, async () => {
    const res = await api.getCollection(collectionId);
    viewCache.setCollectionDetail(collectionId, res);
    return res;
  }).catch(() => {});
}

export function prefetchConsoleView(section?: string): void {
  void chunkLoaders.adminConsole();
  if (section) preloadConsoleSection(section);
}

export function prefetchPlayer(): void {
  void chunkLoaders.theaterPlayer();
}

/** Schedules a hover prefetch after a short settle delay so fast cursor sweeps don't flood the network. */
export function scheduleHoverPrefetch(fn: () => void, delayMs = 75): () => void {
  if (typeof window === 'undefined') return () => {};
  const id = window.setTimeout(fn, delayMs);
  return () => window.clearTimeout(id);
}
