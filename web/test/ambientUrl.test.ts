import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ambientFetchTarget } from '../src/lib/ambientUrl.ts';

test('rewrites TMDB artwork sizes to w92 and keeps default HTTP caching', () => {
  assert.deepEqual(
    ambientFetchTarget('https://image.tmdb.org/t/p/w342/abc123.jpg', 'https://lune.example.com'),
    { url: 'https://image.tmdb.org/t/p/w92/abc123.jpg', cache: 'default' },
  );
  assert.deepEqual(
    ambientFetchTarget('https://image.tmdb.org/t/p/w780/backdrop.jpg', 'https://lune.example.com'),
    { url: 'https://image.tmdb.org/t/p/w92/backdrop.jpg', cache: 'default' },
  );
  assert.deepEqual(
    ambientFetchTarget('https://image.tmdb.org/t/p/original/full.jpg', 'https://lune.example.com'),
    { url: 'https://image.tmdb.org/t/p/w92/full.jpg', cache: 'default' },
  );
});

test('keeps same-origin artwork on default cache and other remote origins on no-store', () => {
  assert.deepEqual(
    ambientFetchTarget('/api/v1/items/123/artwork/poster?v=1', 'https://lune.example.com'),
    { url: '/api/v1/items/123/artwork/poster?v=1', cache: 'default' },
  );
  assert.deepEqual(
    ambientFetchTarget('https://cdn.example.org/poster.jpg', 'https://lune.example.com'),
    { url: 'https://cdn.example.org/poster.jpg', cache: 'no-store' },
  );
});
