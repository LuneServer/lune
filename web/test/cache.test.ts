import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearAllCaches,
  dedupeInFlight,
  getCacheEpoch,
  getCollectionsVersion,
  getSessionEpoch,
  invalidateCatalogCache,
  viewCache,
} from '../src/lib/cache.ts';
import type { CollectionDetail } from '../src/lib/api.ts';
import { artworkThumbUrl } from '../src/lib/artworkUrl.ts';

test('dedupeInFlight shares one promise for concurrent callers and clears after settle', async () => {
  clearAllCaches();
  let calls = 0;
  let resolve!: (v: string) => void;
  const factory = () => {
    calls += 1;
    return new Promise<string>((r) => {
      resolve = r;
    });
  };
  const p1 = dedupeInFlight('k', factory);
  const p2 = dedupeInFlight('k', factory);
  assert.equal(calls, 1);
  resolve('ok');
  assert.deepEqual(await Promise.all([p1, p2]), ['ok', 'ok']);

  // Once settled, a subsequent call starts a fresh request.
  const p3 = dedupeInFlight('k', () => {
    calls += 1;
    return Promise.resolve('second');
  });
  assert.equal(await p3, 'second');
  assert.equal(calls, 2);
});

test('viewCache tracks favorites, collections, home discovery, and admin console with epoch invalidation', () => {
  clearAllCaches();
  const sampleItem = {
    id: 'item-1',
    library_id: 'lib-1',
    kind: 'movie' as const,
    title: 'Test Movie',
    duration_ms: 6000000,
    file_size_bytes: 1000,
    created_at: '2026-01-01T00:00:00Z',
  };

  viewCache.setFavorites([sampleItem]);
  assert.equal(viewCache.isFavoritesFresh(), true);
  assert.equal(viewCache.getFavorites()?.length, 1);

  viewCache.setHomeDiscovery('u1', [sampleItem]);
  assert.equal(viewCache.isHomeDiscoveryFresh('u1'), true);
  assert.equal(viewCache.isHomeDiscoveryFresh('u2'), false);
  assert.equal(viewCache.getHomeDiscovery('u2'), undefined);

  viewCache.setCollections('', { collections: [], total: 0 });
  assert.equal(viewCache.isCollectionsFresh(''), true);

  // Epoch invalidation marks entries stale while keeping them readable for SWR.
  invalidateCatalogCache();
  assert.equal(viewCache.isFavoritesFresh(), false);
  assert.equal(viewCache.getFavorites()?.length, 1);
  assert.equal(viewCache.isHomeDiscoveryFresh('u1'), false);
  assert.equal(viewCache.isCollectionsFresh(''), false);

  // clearAllCaches drops every entry completely.
  clearAllCaches();
  assert.equal(viewCache.getFavorites(), undefined);
  assert.equal(viewCache.getHomeDiscovery('u1'), undefined);
  assert.equal(viewCache.getCollections(''), undefined);
});

test('artworkThumbUrl appends width hint only to same-origin item/series/collection artwork URLs', () => {
  assert.equal(
    artworkThumbUrl('/api/v1/items/abc/artwork/poster?v=123', 360),
    '/api/v1/items/abc/artwork/poster?v=123&w=360',
  );
  assert.equal(
    artworkThumbUrl('/api/v1/items/abc/artwork/poster', 360),
    '/api/v1/items/abc/artwork/poster?w=360',
  );
  assert.equal(
    artworkThumbUrl('/api/v1/items/abc/artwork/poster?v=123&w=160', 360),
    '/api/v1/items/abc/artwork/poster?v=123&w=160',
  );
  assert.equal(
    artworkThumbUrl('/api/v1/items/abc/artwork/chapters/0?v=1', 360),
    '/api/v1/items/abc/artwork/chapters/0?v=1',
  );
  assert.equal(
    artworkThumbUrl('https://image.tmdb.org/t/p/w500/foo.jpg', 360),
    'https://image.tmdb.org/t/p/w500/foo.jpg',
  );
  assert.equal(artworkThumbUrl(undefined, 360), undefined);
});

function sampleCollection(id: string, name: string, itemCount = 0): CollectionDetail {
  return {
    id,
    name,
    source: 'manual',
    item_count: itemCount,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    items: [],
  };
}

test('collection edits patch the list cache, drop filtered lists, and delete removes every entry', () => {
  clearAllCaches();
  const a = sampleCollection('a', 'Alien');
  const b = sampleCollection('b', 'Bond');
  viewCache.setCollections('', { collections: [a, b], total: 2 });
  viewCache.setCollections('ali', { collections: [a], total: 1 });
  viewCache.setCollectionDetail('a', a);

  // Edit (rename + add an item): detail and the unfiltered list entry both update.
  viewCache.upsertCollectionDetail({ ...a, name: 'Aliens', item_count: 1 });
  assert.equal(viewCache.getCollectionDetail('a')?.name, 'Aliens');
  const list = viewCache.getCollections('');
  assert.deepEqual(
    list?.collections.map((c) => [c.id, c.name, c.item_count]),
    [
      ['a', 'Aliens', 1],
      ['b', 'Bond', 0],
    ],
  );
  assert.equal(list?.total, 2);
  assert.equal((list?.collections[0] as { items?: unknown }).items, undefined);
  // A rename can change which searches match, so filtered lists are dropped.
  assert.equal(viewCache.getCollections('ali'), undefined);

  // Create: prepended to the unfiltered list.
  viewCache.upsertCollectionDetail(sampleCollection('c', 'Cars'));
  assert.deepEqual(viewCache.getCollections('')?.collections.map((c) => c.id), ['c', 'a', 'b']);
  assert.equal(viewCache.getCollections('')?.total, 3);

  // Delete: gone from the detail cache and every list entry.
  viewCache.setCollections('b', { collections: [b], total: 1 });
  viewCache.deleteCollection('b');
  assert.equal(viewCache.getCollectionDetail('b'), undefined);
  assert.deepEqual(viewCache.getCollections('')?.collections.map((c) => c.id), ['c', 'a']);
  assert.equal(viewCache.getCollections('')?.total, 2);
  assert.deepEqual(viewCache.getCollections('b'), { collections: [], total: 0 });
});

test('cache writes captured before an invalidation or sign-out are dropped', () => {
  clearAllCaches();
  const libs = [{ id: 'lib-1', name: 'Movies', kind: 'movies' }] as never;

  const before = getCacheEpoch();
  invalidateCatalogCache();
  assert.equal(viewCache.setLibraries(libs, before), false);
  assert.equal(viewCache.getLibraries(), undefined);
  assert.equal(viewCache.setCollectionDetail('a', sampleCollection('a', 'Alien'), before), false);
  assert.equal(viewCache.getCollectionDetail('a'), undefined);

  // A profile switch / sign-out (clearAllCaches) also invalidates requests started before it,
  // and is the only thing that moves the session epoch UI updates are checked against.
  const preSwitch = getCacheEpoch();
  const session = getSessionEpoch();
  invalidateCatalogCache();
  assert.equal(getSessionEpoch(), session);
  clearAllCaches();
  assert.notEqual(getSessionEpoch(), session);
  assert.equal(
    viewCache.setSeriesTrackPref('lib-1', 'Show', { has_override: true } as never, preSwitch),
    false,
  );
  assert.equal(viewCache.getSeriesTrackPref('lib-1', 'Show'), undefined);

  // Writes from the current epoch (and unguarded local patches) still land.
  assert.equal(viewCache.setLibraries(libs, getCacheEpoch()), true);
  assert.equal(viewCache.getLibraries()?.length, 1);
  viewCache.setSeriesTrackPref('lib-1', 'Show', { has_override: true } as never);
  viewCache.deleteSeriesTrackPref('lib-1', 'Show');
  assert.equal(viewCache.getSeriesTrackPref('lib-1', 'Show'), undefined);
});

test('dedupeInFlight never hands a pre-invalidation request to a new caller', async () => {
  clearAllCaches();
  let calls = 0;
  const factory = () => {
    calls += 1;
    return new Promise<number>((r) => setTimeout(() => r(calls), 5));
  };
  const stale = dedupeInFlight('lib', factory);
  invalidateCatalogCache();
  const fresh = dedupeInFlight('lib', factory);
  assert.notEqual(stale, fresh);
  assert.equal(calls, 2);
  await Promise.all([stale, fresh]);
});

test('a collections fetch started before a local edit cannot write the pre-edit data back', () => {
  clearAllCaches();
  const a = sampleCollection('a', 'Alien');
  viewCache.setCollections('', { collections: [a], total: 1 });

  // A list and a detail fetch start (e.g. hover prefetch) ...
  const epoch = getCacheEpoch();
  const version = getCollectionsVersion();
  // ... then the user renames the collection before they resolve.
  viewCache.upsertCollectionDetail({ ...a, name: 'Aliens' });

  assert.equal(viewCache.setCollections('', { collections: [a], total: 1 }, epoch, version), false);
  assert.equal(viewCache.setCollectionDetail('a', a, epoch, version), false);
  assert.equal(viewCache.getCollections('')?.collections[0].name, 'Aliens');
  assert.equal(viewCache.getCollectionDetail('a')?.name, 'Aliens');

  // Deletes count as edits too; fetches started afterwards write normally.
  const beforeDelete = getCollectionsVersion();
  viewCache.deleteCollection('a');
  assert.equal(viewCache.setCollectionDetail('a', a, getCacheEpoch(), beforeDelete), false);
  assert.equal(viewCache.setCollections('', { collections: [], total: 0 }, getCacheEpoch(), getCollectionsVersion()), true);
});
