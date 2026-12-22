import assert from 'node:assert/strict';
import { test } from 'node:test';

import { dayLabel, groupByDay } from '../src/lib/dayGroups.ts';

const now = new Date(2026, 11, 21, 9, 0);

test('days read Today, Yesterday, then the date, with the year once it differs', () => {
  assert.equal(dayLabel(new Date(2026, 11, 21, 0, 1), now, 'en-GB'), 'Today');
  assert.equal(dayLabel(new Date(2026, 11, 20, 23, 59), now, 'en-GB'), 'Yesterday');
  assert.equal(dayLabel(new Date(2026, 11, 19, 12), now, 'en-GB'), 'Saturday 19 December');
  assert.match(dayLabel(new Date(2025, 11, 21, 12), now, 'en-GB'), /21 December 2025$/);
  assert.equal(dayLabel(new Date('nonsense'), now), 'Date not known');
});

test('yesterday crosses a month and a year', () => {
  assert.equal(dayLabel(new Date(2025, 11, 31, 22), new Date(2026, 0, 1, 1)), 'Yesterday');
});

test('grouping keeps every row, in order', () => {
  const rows = [
    new Date(2026, 11, 21, 8),
    new Date(2026, 11, 21, 7),
    new Date(2026, 11, 20, 23),
    new Date(2026, 11, 18, 1),
  ].map((d, id) => ({ id, at: d.toISOString() }));
  const days = groupByDay(rows, (r) => r.at, now, 'en-GB');
  assert.deepEqual(days.map((d) => d.label), ['Today', 'Yesterday', 'Friday 18 December']);
  assert.deepEqual(days.flatMap((d) => d.items.map((r) => r.id)), [0, 1, 2, 3]);
  assert.equal(days[0].key, '2026-12-21');
  assert.equal(groupByDay([{ at: 'bad' }], (r) => r.at, now)[0].items.length, 1);
});
