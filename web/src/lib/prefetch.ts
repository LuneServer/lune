import {
  api,
  type Library,
  type MediaItemDetail,
  type RatingSource,
  type SeriesDetail,
  type SortOption,
} from './api';
import { dedupeInFlight, getCacheEpoch, getCollectionsVersion, seriesCacheKey, viewCache } from './cache';
export { artworkSrcSet, artworkThumbUrl, tmdbSrcSet, type ArtworkWidth } from './artworkUrl';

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

/** Fire-and-forget chunk preload that swallows rejections (stale hash / offline). */
export function warmChunk(loader: () => Promise<unknown>): void {
  void loader().catch(() => {});
}

export function preloadConsoleSection(section: string): void {
  switch (section) {
    case 'libraries':
      warmChunk(chunkLoaders.consoleLibraries);
      break;
    case 'users':
      warmChunk(chunkLoaders.consoleUsers);
      break;
    case 'invites':
      warmChunk(chunkLoaders.consoleInvites);
      break;
    case 'activity':
      warmChunk(chunkLoaders.consoleActivity);
      break;
    case 'requests':
      warmChunk(chunkLoaders.consoleRequests);
      break;
    case 'playback':
      warmChunk(chunkLoaders.consolePlayback);
      warmChunk(chunkLoaders.consoleWatchTogether);
      break;
    case 'insights':
      warmChunk(chunkLoaders.watchInsights);
      break;
    case 'network':
      warmChunk(chunkLoaders.consoleNetwork);
      break;
    case 'notifications':
      warmChunk(chunkLoaders.consoleNotifications);
      warmChunk(chunkLoaders.consoleAPIKeys);
      break;
    case 'maintenance':
      warmChunk(chunkLoaders.consoleMaintenance);
      break;
    default:
      break;
  }
}

export function fetchLibrariesDedupe(): Promise<Library[]> {
  const epoch = getCacheEpoch();
  return dedupeInFlight('libraries', async () => {
    const res = await api.listLibraries();
    viewCache.setLibraries(res.libraries, epoch);
    return res.libraries;
  });
}

export function prefetchItemDetail(itemId: string): Promise<MediaItemDetail | null> {
  warmChunk(chunkLoaders.itemDetail);
  if (viewCache.isItemDetailFresh(itemId)) {
    return Promise.resolve(viewCache.getItemDetail(itemId) ?? null);
  }
  const epoch = getCacheEpoch();
  return dedupeInFlight(`item:${itemId}`, async () => {
    const detail = await api.getItem(itemId);
    viewCache.setItemDetail(itemId, detail, epoch);
    return detail;
  }).catch(() => null);
}

export function prefetchItemSimilar(itemId: string): void {
  if (viewCache.isItemSimilarFresh(itemId)) return;
  const epoch = getCacheEpoch();
  void dedupeInFlight(`similar:${itemId}`, async () => {
    const res = await api.getSimilarItems(itemId, 12);
    viewCache.setItemSimilar(itemId, res, epoch);
    return res;
  }).catch(() => {});
}

export function prefetchSeriesDetail(libraryId: string, title: string): Promise<SeriesDetail | null> {
  warmChunk(chunkLoaders.seriesDetail);
  if (viewCache.isSeriesDetailFresh(libraryId, title)) {
    return Promise.resolve(viewCache.getSeriesDetail(libraryId, title) ?? null);
  }
  const epoch = getCacheEpoch();
  const key = `series:${seriesCacheKey(libraryId, title)}`;
  return dedupeInFlight(key, async () => {
    const detail = await api.getSeriesDetail(libraryId, title);
    viewCache.setSeriesDetail(libraryId, title, detail, epoch);
    return detail;
  }).catch(() => null);
}

export function prefetchSeriesTrackPref(libraryId: string, title: string): void {
  if (viewCache.isSeriesTrackPrefFresh(libraryId, title)) return;
  const epoch = getCacheEpoch();
  const key = `series-track:${seriesCacheKey(libraryId, title)}`;
  void dedupeInFlight(key, async () => {
    const pref = await api.getSeriesTrackPreference(libraryId, title);
    viewCache.setSeriesTrackPref(libraryId, title, pref, epoch);
    return pref;
  }).catch(() => {});
}

export function prefetchLibraryView(
  lib: Library,
  sort: SortOption,
  ratingSource: RatingSource,
  pageSize = 120,
): void {
  warmChunk(chunkLoaders.libraryPage);
  const epoch = getCacheEpoch();
  if (!viewCache.isLibraryFacetsFresh(lib.id)) {
    void dedupeInFlight(`facets:${lib.id}`, async () => {
      const facets = await api.getLibraryFacets(lib.id);
      viewCache.setLibraryFacets(lib.id, facets, epoch);
      return facets;
    }).catch(() => {});
  }
  const gKey = `${ratingSource}|library:${lib.id}:${sort}`;
  if (viewCache.isGridFresh(gKey)) return;

  void dedupeInFlight(`grid:${gKey}`, async () => {
    if (lib.kind === 'shows') {
      const sRes = await api.listSeries({ library_id: lib.id, sort });
      const data = { series: sRes.series, items: [] };
      viewCache.setGrid(gKey, data, epoch);
      return data;
    }
    if (lib.kind === 'movies') {
      const iRes = await api.listItems({ library_id: lib.id, sort, limit: pageSize });
      const items = iRes.items.filter((m) => m.kind !== 'episode');
      const data = { series: [], items, itemsTotal: iRes.total, itemsOffset: iRes.items.length };
      viewCache.setGrid(gKey, data, epoch);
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
    viewCache.setGrid(gKey, data, epoch);
    return data;
  }).catch(() => {});
}

export function prefetchMyListView(): void {
  warmChunk(chunkLoaders.myListPage);
  if (viewCache.isMyListFresh()) return;
  const epoch = getCacheEpoch();
  void dedupeInFlight('mylist', async () => {
    const [wlRes, favRes] = await Promise.all([
      api.listWatchlist(200).catch(() => ({ items: [], total: 0 })),
      api.listFavorites(200).catch(() => ({ items: [], total: 0 })),
    ]);
    const data = { watchlistItems: wlRes.items, favoriteItems: favRes.items };
    viewCache.setMyList(data, epoch);
    return data;
  }).catch(() => {});
}

export function prefetchCollectionsView(): void {
  warmChunk(chunkLoaders.collectionsPage);
  if (viewCache.isCollectionsFresh('')) return;
  const epoch = getCacheEpoch();
  const version = getCollectionsVersion();
  void dedupeInFlight('collections:', async () => {
    const res = await api.listCollections({ limit: 200 });
    const data = { collections: res.collections ?? [], total: res.total ?? 0 };
    viewCache.setCollections('', data, epoch, version);
    return data;
  }).catch(() => {});
}

export function prefetchCollectionDetail(collectionId: string): void {
  warmChunk(chunkLoaders.collectionDetail);
  if (viewCache.isCollectionDetailFresh(collectionId)) return;
  const epoch = getCacheEpoch();
  const version = getCollectionsVersion();
  void dedupeInFlight(`collection:${collectionId}`, async () => {
    const res = await api.getCollection(collectionId);
    viewCache.setCollectionDetail(collectionId, res, epoch, version);
    return res;
  }).catch(() => {});
}

export function prefetchConsoleView(section?: string): void {
  warmChunk(chunkLoaders.adminConsole);
  if (section) preloadConsoleSection(section);
}

export function prefetchPlayer(): void {
  warmChunk(chunkLoaders.theaterPlayer);
}

/** Schedules a hover prefetch after a short settle delay so fast cursor sweeps don't flood the network. */
export function scheduleHoverPrefetch(fn: () => void, delayMs = 75): () => void {
  if (typeof window === 'undefined') return () => {};
  const id = window.setTimeout(fn, delayMs);
  return () => window.clearTimeout(id);
}
