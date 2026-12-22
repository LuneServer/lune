import test from 'node:test';
import assert from 'node:assert/strict';
import { joinLabels, keepSummary, keptKeys, lostChanges } from '../src/lib/keptFields.ts';

const none = { keeping: [], releasing: [], unprotected: [] };

test('labels read as part of a sentence', () => {
  assert.equal(joinLabels(['Tagline']), 'tagline');
  assert.equal(joinLabels(['Tagline', 'Age rating']), 'tagline and age rating');
  assert.equal(joinLabels(['Tagline', 'Year', 'Genres']), 'tagline, year and genres');
});

test('says what will be kept', () => {
  assert.equal(keepSummary(none, 'film'), '');
  assert.equal(keepSummary({ ...none, keeping: ['Tagline'] }, 'film'), 'Tagline will be kept when Lune next looks up this film.');
  assert.equal(
    keepSummary({ ...none, keeping: ['Title', 'Tagline', 'Year', 'Genres'] }, 'series'),
    '4 details will be kept when Lune next looks up this series.',
  );
});

test('says when a kept field is handed back, and when an edit could be replaced', () => {
  assert.equal(keepSummary({ ...none, releasing: ['Overview'] }, 'film'), 'Lune will update the overview again.');
  assert.equal(
    keepSummary({ ...none, releasing: ['Overview'], unprotected: ['Overview'] }, 'film'),
    'Lune may replace your change to the overview, because it isn’t kept.',
  );
});

test('says what leaving throws away', () => {
  assert.equal(lostChanges(['Tagline']), 'Your change to the tagline will be lost.');
  assert.equal(lostChanges(['Tagline', 'Year']), 'Your changes to the tagline and year will be lost.');
  assert.equal(lostChanges(['A', 'B', 'C', 'D']), 'Your 4 changes will be lost.');
});

test('a changed series field stays kept, and undoing the change brings their choice back', () => {
  const chosen = new Set(['year']);
  assert.deepEqual([...keptKeys(chosen, ['overview', 'year'], true)], ['year', 'overview']);
  assert.deepEqual([...keptKeys(chosen, [], true)], ['year']);
  assert.deepEqual([...keptKeys(chosen, ['overview'], false)], ['year'], 'a film may keep the change without it');
});
