import assert from 'node:assert/strict';
import { test } from 'node:test';

import { artworkSrcSet, artworkThumbUrl, sharperArtworkUrl, tmdbSrcSet } from '../src/lib/artworkUrl.ts';

test('artworkThumbUrl appends w= only to resizable same-origin artwork URLs', () => {
  assert.equal(artworkThumbUrl(undefined, 360), undefined);
  assert.equal(
    artworkThumbUrl('/api/v1/items/abc/artwork/backdrop?v=1', 1920),
    '/api/v1/items/abc/artwork/backdrop?v=1&w=1920',
  );
  assert.equal(
    artworkThumbUrl('/api/v1/items/abc/artwork/poster', 720),
    '/api/v1/items/abc/artwork/poster?w=720',
  );
  assert.equal(
    artworkThumbUrl('/api/v1/items/abc/artwork/backdrop?v=1&w=720', 2560),
    '/api/v1/items/abc/artwork/backdrop?v=1&w=720',
  );
  assert.equal(
    artworkThumbUrl('/api/v1/items/abc/artwork/chapters/0', 360),
    '/api/v1/items/abc/artwork/chapters/0',
  );
  assert.equal(
    artworkThumbUrl('https://image.tmdb.org/t/p/w342/abc.jpg', 360),
    'https://image.tmdb.org/t/p/w342/abc.jpg',
  );
});

test('artworkSrcSet emits width-descriptor candidates for resizable URLs', () => {
  assert.equal(artworkSrcSet(undefined, [720, 1280]), undefined);
  assert.equal(artworkSrcSet('/api/v1/items/abc/artwork/backdrop?v=1', []), undefined);
  assert.equal(
    artworkSrcSet('/api/v1/items/abc/artwork/backdrop?v=1', [720, 1280, 1920, 2560]),
    '/api/v1/items/abc/artwork/backdrop?v=1&w=720 720w, /api/v1/items/abc/artwork/backdrop?v=1&w=1280 1280w, /api/v1/items/abc/artwork/backdrop?v=1&w=1920 1920w, /api/v1/items/abc/artwork/backdrop?v=1&w=2560 2560w',
  );
  assert.equal(
    artworkSrcSet('/api/v1/collections/c1/artwork/poster', [360, 720]),
    '/api/v1/collections/c1/artwork/poster?w=360 360w, /api/v1/collections/c1/artwork/poster?w=720 720w',
  );
  assert.equal(
    artworkSrcSet('https://image.tmdb.org/t/p/w342/abc.jpg', [360, 720]),
    undefined,
  );
  assert.equal(
    artworkSrcSet('/api/v1/items/abc/artwork/backdrop?w=1280', [720, 1280]),
    undefined,
  );
});

test('tmdbSrcSet rewrites TMDB CDN sizes into width descriptors', () => {
  assert.equal(tmdbSrcSet(undefined, [['w342', 342]]), undefined);
  assert.equal(
    tmdbSrcSet('/api/v1/items/abc/artwork/poster', [['w342', 342]]),
    undefined,
  );
  assert.equal(
    tmdbSrcSet('https://image.tmdb.org/t/p/w342/poster.jpg', [
      ['w342', 342],
      ['w500', 500],
    ]),
    'https://image.tmdb.org/t/p/w342/poster.jpg 342w, https://image.tmdb.org/t/p/w500/poster.jpg 500w',
  );
  assert.equal(
    tmdbSrcSet('https://image.tmdb.org/t/p/w780/bg.jpg', [
      ['w780', 780],
      ['w1280', 1280],
    ]),
    'https://image.tmdb.org/t/p/w780/bg.jpg 780w, https://image.tmdb.org/t/p/w1280/bg.jpg 1280w',
  );
});

test('sharperArtworkUrl asks for 1920 only when 1280 falls short on this screen', () => {
  const url = '/api/v1/items/abc/artwork/backdrop?v=1';
  // The Home card on a 1440 and a 1920 wide window, at double density.
  assert.equal(sharperArtworkUrl(url, 923, 2), `${url}&w=1920`);
  assert.equal(sharperArtworkUrl(url, 1080, 2), `${url}&w=1920`);
  // Ordinary screens, slight display scaling, tablets and phones.
  assert.equal(sharperArtworkUrl(url, 1080, 1), undefined);
  assert.equal(sharperArtworkUrl(url, 1080, 1.25), undefined);
  assert.equal(sharperArtworkUrl(url, 571, 2), undefined);
  assert.equal(sharperArtworkUrl(url, 330, 3), undefined);
  // Pictures the server can't resize.
  assert.equal(sharperArtworkUrl('https://image.tmdb.org/t/p/w1280/abc.jpg', 1080, 2), undefined);
  assert.equal(sharperArtworkUrl(undefined, 1080, 2), undefined);
});
