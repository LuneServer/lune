import test from 'node:test';
import assert from 'node:assert/strict';
import { entryScriptSrc, failedAssetUrl, isChunkLoadError, mayAutoReload } from '../src/lib/chunkReload.ts';

const origin = 'https://lune.example';

test('failedAssetUrl reads the asset URL from Chrome, Firefox and Vite CSS errors', () => {
  assert.equal(
    failedAssetUrl(new TypeError(`Failed to fetch dynamically imported module: ${origin}/assets/Library-abc.js`), origin),
    `${origin}/assets/Library-abc.js`,
  );
  assert.equal(
    failedAssetUrl(new TypeError(`error loading dynamically imported module: ${origin}/assets/x-1.js`), origin),
    `${origin}/assets/x-1.js`,
  );
  assert.equal(failedAssetUrl(new Error('Unable to preload CSS for /assets/x-2.css'), origin), `${origin}/assets/x-2.css`);
  // Safari gives no URL; other origins are never probed.
  assert.equal(failedAssetUrl(new TypeError('Importing a module script failed.'), origin), null);
  assert.equal(
    failedAssetUrl(new TypeError('Failed to fetch dynamically imported module: https://cdn.other/x.js'), origin),
    null,
  );
  assert.equal(failedAssetUrl(undefined, origin), null);
});

test('mayAutoReload never reloads mid-playback or offline', () => {
  assert.equal(mayAutoReload('/', true), true);
  assert.equal(mayAutoReload('/library/abc', true), true);
  assert.equal(mayAutoReload('/watch/item-1', true), false);
  assert.equal(mayAutoReload('/', false), false);
});

test('entryScriptSrc finds the module entry in a built index.html', () => {
  const html =
    '<head><script type="module" crossorigin src="/assets/index-Ab12.js"></script>' +
    '<link rel="modulepreload" crossorigin href="/assets/react-vendor-x.js"></head>';
  assert.equal(entryScriptSrc(html), '/assets/index-Ab12.js');
  assert.equal(entryScriptSrc('<html></html>'), null);
});

test('isChunkLoadError recognises failed lazy imports only', () => {
  assert.equal(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: /assets/a.js')), true);
  assert.equal(isChunkLoadError(new TypeError('Importing a module script failed.')), true);
  assert.equal(isChunkLoadError(new Error('Unable to preload CSS for /assets/a.css')), true);
  assert.equal(isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'id')")), false);
  assert.equal(isChunkLoadError('nope'), false);
});
