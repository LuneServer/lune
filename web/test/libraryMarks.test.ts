import assert from 'node:assert/strict';
import { test } from 'node:test';

import { libraryMarks } from '../src/lib/libraryMarks.ts';
import { CONSOLE_GROUPS, CONSOLE_SECTIONS } from '../src/components/console/sections.ts';

const lib = (id: string, name: string, kind = 'movies') => ({ id, name, kind });
const marks = (...libs: ReturnType<typeof lib>[]) => Object.fromEntries(libraryMarks(libs));

test('a library whose icon is its own keeps the icon', () => {
  assert.deepEqual(marks(lib('a', 'Movies'), lib('b', 'TV Shows', 'shows'), lib('c', 'Anime', 'anime')), {});
});

test('libraries that share an icon show the first letter of their name', () => {
  assert.deepEqual(marks(lib('a', 'Movies'), lib('b', 'documentaries'), lib('c', 'TV', 'shows')), { a: 'M', b: 'D' });
});

test('names that start with the same letter get a second one', () => {
  assert.deepEqual(marks(lib('a', 'Movies'), lib('b', 'Movies 4K'), lib('c', 'Kids')), { a: 'M', b: 'M4', c: 'K' });
});

test('odd names are safe', () => {
  assert.deepEqual(marks(lib('a', '  '), lib('b', '🎬 Films'), lib('c', 'Émile')), { b: '🎬', c: 'É' });
});

test('Console pages keep one entry each, with Overview first', () => {
  assert.equal(CONSOLE_GROUPS[0].label, undefined);
  assert.deepEqual(CONSOLE_GROUPS.map((g) => g.sections.length), [1, 2, 4, 4]);
  assert.equal(new Set(CONSOLE_SECTIONS.map((s) => s.id)).size, 11);
});
