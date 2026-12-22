import assert from 'node:assert/strict';
import { test } from 'node:test';

import { indexOfTitle } from '../src/components/home/titleKeys.ts';
import { formatRuntime } from '../src/lib/api.ts';

test('coming back to Home finds the same card, or another episode of its series', () => {
  const cards = [['item:film'], ['item:e2', 'series:lib::silo'], ['item:e9', 'series:lib::dark']];
  assert.equal(indexOfTitle(cards, ['item:e9', 'series:lib::dark']), 2);
  assert.equal(indexOfTitle(cards, ['item:e1', 'series:lib::silo']), 1);
  assert.equal(indexOfTitle(cards, ['item:gone']), -1);
});

test('lengths are whole minutes, with seconds only under a minute', () => {
  assert.equal(formatRuntime(44 * 60_000 + 7_000), '44m');
  assert.equal(formatRuntime(3_600_000 + 72_000), '1h 1m');
  assert.equal(formatRuntime(45_000), '45s');
  assert.equal(formatRuntime(59_900), '59s');
  assert.equal(formatRuntime(0), '');
});
