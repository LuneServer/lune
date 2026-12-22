import assert from 'node:assert/strict';
import test from 'node:test';
import type { MediaItemSummary } from '../src/lib/api.ts';
import {
  letterInView,
  letterRuns,
  letterStart,
  nearestLetter,
  pagesToLoad,
  placePage,
  refreshSlots,
  sortOnReturn,
  stripLetters,
  visibleRows,
} from '../src/lib/libraryWall.ts';

const film = (id: string) => ({ id, title: id }) as MediaItemSummary;
const ids = (items: (MediaItemSummary | null)[]) => items.map((m) => m?.id ?? '-').join(' ');

test('a page loads in place without the ones before it', () => {
  const first = refreshSlots(undefined, [film('a'), film('b')], 7, 2);
  assert.equal(ids(first.items), 'a b - - - - -');
  const jumped = placePage(first, 2, [film('e'), film('f')], 7, 2);
  assert.equal(ids(jumped.items), 'a b - - e f -');
  assert.deepEqual(jumped.pages, [0, 2]);
  assert.deepEqual(pagesToLoad(jumped, 0, 7, 2), [1, 3]);
  assert.deepEqual(pagesToLoad(jumped, 4, 6, 2), []);
  assert.deepEqual(pagesToLoad(jumped, 5, 900, 2), [3]);
});

test('a refresh keeps titles on show but fetches their pages again', () => {
  const loaded = placePage(refreshSlots(undefined, [film('a'), film('b')], 4, 2), 1, [film('c'), film('d')], 4, 2);
  const refreshed = refreshSlots(loaded, [film('a'), film('b')], 4, 2);
  assert.equal(ids(refreshed.items), 'a b c d');
  assert.deepEqual(pagesToLoad(refreshed, 0, 4, 2), [1]);
});

test('a title that moved between requests is never listed twice', () => {
  const loaded = placePage(refreshSlots(undefined, [film('a'), film('b')], 4, 2), 1, [film('c'), film('d')], 4, 2);
  // "new" was added at the top, so b moved to the second page.
  const next = refreshSlots(loaded, [film('new'), film('a')], 5, 2);
  assert.equal(ids(next.items), 'new a c d -');
  assert.equal(ids(placePage(next, 1, [film('b'), film('c')], 5, 2).items), 'new a b c -');
  // A shorter list drops what fell off its end.
  assert.equal(ids(refreshSlots(loaded, [film('a')], 1, 2).items), 'a');
});

const runs = letterRuns(
  [{ letter: 'A', offset: 0, count: 2 }, { letter: 'T', offset: 2, count: 1 }],
  [{ letter: '#', offset: 0, count: 1 }, { letter: 'T', offset: 1, count: 3 }, { letter: 'other', offset: 4, count: 1 }],
  3,
);

test('letters point into a wall of series followed by films', () => {
  assert.equal(letterStart(runs, 'T'), 2);
  assert.equal(letterStart(runs, '#'), 3);
  assert.equal(letterStart(runs, 'other'), 7);
  assert.equal(letterStart(runs, 'B'), undefined);
  assert.equal(stripLetters(runs).length, 28);
  assert.equal(stripLetters(runs).at(-1), 'other');
  assert.equal(stripLetters([]).length, 27);
});

test('the marked letter is one that starts in the top row, else the one running through it', () => {
  const films = letterRuns(undefined, [{ letter: 'S', offset: 0, count: 6 }, { letter: 'T', offset: 6, count: 9 }], 0);
  assert.equal(letterInView(films, 0, 4), 'S');
  assert.equal(letterInView(films, 4, 8), 'T');
  assert.equal(letterInView(films, 8, 12), 'T');
  assert.equal(letterInView(films, 99, 103), undefined);
});

test('scrubbing over an empty letter lands on the nearest one with titles', () => {
  const letters = ['A', 'B', 'C', 'D', 'E'];
  const has = (l: string) => l === 'A' || l === 'E';
  assert.equal(nearestLetter(letters, has, 1), 'A');
  assert.equal(nearestLetter(letters, has, 2), 'E');
  assert.equal(nearestLetter(letters, has, 4), 'E');
  assert.equal(nearestLetter(letters, () => false, 2), undefined);
});

test('visible rows stay inside the wall', () => {
  assert.deepEqual(visibleRows(-300, 500, 100, 40), { from: 0, to: 5 });
  assert.deepEqual(visibleRows(950, 1500, 100, 40), { from: 9, to: 15 });
  assert.deepEqual(visibleRows(9000, 9900, 100, 40), { from: 39, to: 40 });
  assert.deepEqual(visibleRows(0, 500, 0, 40), { from: 0, to: 0 });
});

test('a page that loses a title to another page is fetched again', () => {
  let slots = placePage(undefined, 0, [film('a'), film('b')], 4, 2);
  slots = placePage(slots, 1, [film('b'), film('c')], 4, 2);
  assert.deepEqual(slots.items.map((m) => m?.id ?? null), ['a', null, 'b', 'c']);
  assert.deepEqual(slots.pages, [1]);
  assert.deepEqual(pagesToLoad(slots, 0, 4, 2), [0]);
});

test('Back brings back the sort of a list, and nothing else changes the one chosen since', () => {
  assert.equal(sortOnReturn('library', 'title', 'rating'), 'title');
  assert.equal(sortOnReturn('discover', 'title', 'rating'), 'title');
  for (const page of ['home', 'item', 'series', 'console', 'recent']) assert.equal(sortOnReturn(page, 'title', 'rating'), 'rating');
});
