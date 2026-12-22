import assert from 'node:assert/strict';
import { test } from 'node:test';

import { firstLibraryName, folderName, kindFromFolder } from '../src/lib/firstFolder.ts';

test('kindFromFolder reads the last folder in the path only', () => {
  assert.equal(kindFromFolder('/media/movies'), 'movies');
  assert.equal(kindFromFolder('/media/TV Shows/'), 'shows');
  assert.equal(kindFromFolder('/media/tv/Anime'), 'anime');
  assert.equal(kindFromFolder('/movies/home videos'), null);
  assert.equal(kindFromFolder('/media/showcase'), null);
  assert.equal(kindFromFolder(''), null);
});

test('firstLibraryName uses the usual word, or the folder for anything else', () => {
  assert.equal(firstLibraryName('movies', '/media/films-4k'), 'Movies');
  assert.equal(firstLibraryName('shows', '/media/x'), 'TV Shows');
  assert.equal(firstLibraryName('other', '/media/home videos/'), 'Home videos');
  assert.equal(firstLibraryName('other', '/'), 'Videos');
});

test('folderName copes with trailing and backward slashes', () => {
  assert.equal(folderName('D:\\Films\\'), 'Films');
  assert.equal(folderName('/media/movies//'), 'movies');
});
