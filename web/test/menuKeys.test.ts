import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextMenuIndex, typeaheadIndex } from '../src/lib/menuKeys.ts';

test('arrows move one item and wrap at both ends', () => {
  assert.equal(nextMenuIndex('ArrowDown', 0, 3), 1);
  assert.equal(nextMenuIndex('ArrowDown', 2, 3), 0);
  assert.equal(nextMenuIndex('ArrowUp', 0, 3), 2);
  assert.equal(nextMenuIndex('ArrowUp', 2, 3), 1);
});

test('arrows enter the menu from its near end when no item has focus', () => {
  assert.equal(nextMenuIndex('ArrowDown', -1, 3), 0);
  assert.equal(nextMenuIndex('ArrowUp', -1, 3), 2);
});

test('Home and End jump; other keys and empty menus do nothing', () => {
  assert.equal(nextMenuIndex('Home', 2, 3), 0);
  assert.equal(nextMenuIndex('End', 0, 3), 2);
  assert.equal(nextMenuIndex('ArrowLeft', 1, 3), null);
  assert.equal(nextMenuIndex('ArrowDown', -1, 0), null);
});

test('typing a letter cycles through the items that start with it', () => {
  const labels = ['Media info', 'Edit metadata', 'Edit images', 'mark as watched'];
  assert.equal(typeaheadIndex('e', 0, labels), 1);
  assert.equal(typeaheadIndex('e', 1, labels), 2);
  assert.equal(typeaheadIndex('E', 2, labels), 1);
  assert.equal(typeaheadIndex('m', 0, labels), 3);
  assert.equal(typeaheadIndex('m', -1, labels), 0);
  assert.equal(typeaheadIndex('z', 0, labels), null);
  assert.equal(typeaheadIndex(' ', 0, labels), null);
  assert.equal(typeaheadIndex('e', -1, []), null);
});
