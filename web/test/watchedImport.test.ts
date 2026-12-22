import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchText, readLuneFile, reasonText, sourceName } from '../src/lib/watchedImport.ts';

test('only a file with a list of titles counts as saved from Lune', () => {
  assert.equal(readLuneFile('{"version":1,"items":[]}')?.items.length, 0);
  for (const text of ['', 'not json', 'null', '[]', '{}', '{"items":{}}']) assert.equal(readLuneFile(text), null, text);
});

test('the report reads as sentences, and keeps reasons it does not know', () => {
  assert.equal(reasonText('no matching item in accessible libraries'), 'Not in your libraries');
  assert.equal(reasonText('something new'), 'something new');
  assert.equal(reasonText(undefined), '');
  assert.equal(matchText('title'), 'Found by its title');
  assert.equal(matchText('tmdb_id'), '');
  assert.equal(sourceName('jellyfin'), 'Jellyfin');
});
