import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HOME_OK, allOfHomeFailed } from '../src/lib/homeProblems.ts';

const personal = { upNext: true, watchlist: true, shelves: [] as string[] };
const two = { libraries: 2, librariesFailed: false, shelves: 2, hasTitles: false };

test('Home says it once when nothing could be loaded, the list of libraries included', () => {
  assert.equal(allOfHomeFailed({ ...personal, shelves: ['a', 'b'] }, two), true);
  assert.equal(allOfHomeFailed(personal, { libraries: 0, librariesFailed: true, shelves: 0, hasTitles: false }), true);
});

test('Home names the parts that failed when something else loaded', () => {
  assert.equal(allOfHomeFailed(HOME_OK, two), false);
  assert.equal(allOfHomeFailed({ ...personal, shelves: ['a'] }, two), false);
  assert.equal(allOfHomeFailed({ ...personal, shelves: ['a', 'b'] }, { ...two, hasTitles: true }), false);
  assert.equal(allOfHomeFailed({ ...personal, watchlist: false, shelves: ['a', 'b'] }, two), false);
  // A new server with no libraries yet.
  assert.equal(allOfHomeFailed(personal, { libraries: 0, librariesFailed: false, shelves: 0, hasTitles: false }), false);
});
