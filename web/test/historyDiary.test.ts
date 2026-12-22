import assert from 'node:assert/strict';
import test from 'node:test';
import type { MediaItemSummary, PlaybackHistoryEntry, PlaybackProgress } from '../src/lib/api.ts';
import { dayHeading, diaryDays, historySummary, localDay, outcomeOf } from '../src/lib/historyDiary.ts';

const play = (id: string, item: string, at: Date, more: Partial<PlaybackHistoryEntry> = {}) =>
  ({
    id,
    item_id: item,
    started_at: at.toISOString(),
    watched_ms: 60_000,
    position_ms: 1_200_000,
    duration_ms: 6_000_000,
    completed: false,
    status: 'abandoned',
    item: { id: item } as MediaItemSummary,
    ...more,
  }) as PlaybackHistoryEntry;
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m);
const progress = (position_ms: number, completed = false) => ({ position_ms, duration_ms: 6_000_000, completed }) as PlaybackProgress;

test('plays are grouped by the day they started on this clock', () => {
  // Dune began just before midnight and ran into the 19th.
  const days = diaryDays([play('3', 'alien', at(19, 0, 5)), play('2', 'dune', at(18, 23, 58)), play('1', 'heat', at(18, 9))]);
  assert.deepEqual(days.map((d) => [d.day, d.rows.map((r) => r.entry.item_id)]), [
    ['2026-12-19', ['alien']],
    ['2026-12-18', ['dune', 'heat']],
  ]);
});

test('a title played several times in a day is one row, with the latest play and all the time', () => {
  const plays = [play('4', 'dune', at(18, 22)), play('3', 'heat', at(18, 20)), play('2', 'dune', at(18, 12)), play('1', 'dune', at(17, 12))];
  const [first, second] = diaryDays(plays);
  assert.deepEqual(first.rows.map((r) => [r.entry.id, r.plays, r.watched_ms]), [['4', 2, 120_000], ['3', 1, 60_000]]);
  assert.equal(second.rows[0].plays, 1);
  // A title's own page lists each play.
  assert.equal(diaryDays(plays, false)[0].rows.length, 3);
});

test('a day carries on across pages', () => {
  const page1 = [play('3', 'a', at(18, 22))];
  const page2 = [play('2', 'b', at(18, 12)), play('1', 'a', at(18, 9))];
  const days = diaryDays([...page1, ...page2]);
  assert.equal(days.length, 1);
  assert.deepEqual(days[0].rows.map((r) => r.plays), [2, 1]);
});

test('day headings', () => {
  const now = at(1, 9);
  assert.equal(dayHeading('2026-12-01', now), 'Today');
  assert.equal(dayHeading('2026-11-30', now), 'Yesterday');
  assert.equal(dayHeading('2026-11-28', now, 'en-GB'), 'Saturday 28 November');
  assert.equal(dayHeading('2025-12-01', now, 'en-GB'), 'Monday 1 December 2025');
  assert.equal(localDay(at(5, 23, 59)), '2026-12-05');
});

test('what a row offers depends on what happened since', () => {
  const when = at(18, 20);
  assert.deepEqual(outcomeOf(play('1', 'a', when, { item: undefined })), { kind: 'gone' });
  assert.deepEqual(outcomeOf(play('1', 'a', when, { status: 'watched' })), { kind: 'finished' });
  // Finished in a later session.
  assert.deepEqual(outcomeOf(play('1', 'a', when, { progress: progress(6_000_000, true) })), { kind: 'finished' });
  // Finished here, and being watched again since.
  assert.deepEqual(outcomeOf(play('1', 'a', when, { completed: true, progress: progress(60_000) })), { kind: 'finished' });
  // Got further since.
  assert.deepEqual(outcomeOf(play('1', 'a', when, { progress: progress(3_000_000) })), { kind: 'resume', pct: 50 });
  // Resume point cleared since.
  assert.deepEqual(outcomeOf(play('1', 'a', when)), { kind: 'resume', pct: 20, fromMS: 1_200_000 });
});

test('the summary counts in plain words', () => {
  const stats = { unique_items: 23, plays: 40, watched_ms: 31.2 * 3_600_000 };
  assert.equal(historySummary(stats, '30', false), '23 titles and 31 hours in the last 30 days');
  assert.equal(historySummary({ unique_items: 1, plays: 1, watched_ms: 60_000 }, 'all', false), '1 title and 1 minute in all');
  assert.equal(historySummary({ ...stats, unique_items: 1 }, '365', true), '40 plays and 31 hours in the last year');
});
