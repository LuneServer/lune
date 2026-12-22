import assert from 'node:assert/strict';
import test from 'node:test';
import type { PlaybackHistoryEntry } from '../src/lib/api.ts';
import { newestPlays } from '../src/lib/historyPages.ts';

function server(total: number) {
  const asked: { limit: number; offset: number; as_of?: string }[] = [];
  const plays = Array.from({ length: total }, (_, i) => ({ id: String(i) }) as PlaybackHistoryEntry);
  return {
    asked,
    page: async (p: { limit: number; offset: number; as_of?: string }) => {
      asked.push(p);
      return { entries: plays.slice(p.offset, p.offset + p.limit), total, as_of: 'now' };
    },
  };
}

test('Back into a long history fetches every row it had again, not just the newest', async () => {
  const s = server(1000);
  const list = await newestPlays(s.page, 450);
  assert.deepEqual(list.entries.map((e) => e.id), Array.from({ length: 450 }, (_, i) => String(i)));
  assert.deepEqual(s.asked, [
    { limit: 200, offset: 0 },
    { limit: 200, offset: 200, as_of: 'now' },
    { limit: 50, offset: 400, as_of: 'now' },
  ]);
  assert.equal(list.total, 1000);
});

test('a history that has shrunk ends where it ends', async () => {
  const s = server(230);
  assert.equal((await newestPlays(s.page, 450)).entries.length, 230);
  assert.equal(s.asked.length, 2);
  assert.deepEqual(await newestPlays(server(0).page, 50), { entries: [], total: 0, asOf: 'now' });
});
