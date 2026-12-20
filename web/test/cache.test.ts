import test from 'node:test';
import assert from 'node:assert/strict';
import { clearAllCaches, dedupeInFlight, invalidateCatalogCache, viewCache } from '../src/lib/cache.ts';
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
