import test from 'node:test';
import assert from 'node:assert/strict';
import type { MediaRequest } from '../src/lib/api.ts';
import { readRequests } from '../src/lib/requestPages.ts';

const ids = (n: number) => Array.from({ length: n }, (_, i) => `r${i}`);

/** A list that `change` alters after the given read. */
function server(list: string[], change: (list: string[], read: number) => void = () => {}) {
  const reads: { limit: number; offset: number }[] = [];
  return {
    reads,
    read: async ({ limit, offset }: { limit: number; offset: number }) => {
      reads.push({ limit, offset });
      const requests = list.slice(offset, offset + limit).map((id) => ({ id }) as MediaRequest);
      const has_more = list.length > offset + limit;
      const counts = { pending: list.length };
      change(list, reads.length);
      return { requests, has_more, counts, pending_count: 0 };
    },
  };
}
const got = (page: { requests: MediaRequest[] }) => page.requests.map((r) => r.id);

test('one answer is enough for a short list', async () => {
  const s = server(ids(120));
  const page = await readRequests(s.read, 50);
  assert.deepEqual(got(page), ids(50));
  assert.equal(page.hasMore, true);
  assert.deepEqual(page.counts, { pending: 120 });
  assert.deepEqual(s.reads, [{ limit: 50, offset: 0 }]);
});

test('a long list is read whole, and an empty one is fine', async () => {
  const page = await readRequests(server(ids(450)).read, 500);
  assert.deepEqual(got(page), ids(450));
  assert.equal(page.hasMore, false);
  assert.deepEqual(got(await readRequests(server([]).read, 50)), []);
});

test('a row removed or added between two answers neither skips nor repeats one', async () => {
  for (const change of [(l: string[]) => l.splice(3, 1), (l: string[]) => l.unshift('new')]) {
    const list = ids(450);
    const s = server(list, (l, read) => read === 1 && change(l));
    assert.deepEqual(got(await readRequests(s.read, 400)), list.slice(0, 400));
  }
});

test('a list that never stops changing still ends, without repeats', async () => {
  let n = 0;
  const s = server(ids(450), (l) => l.unshift(`new${n++}`));
  const rows = got(await readRequests(s.read, 450));
  assert.equal(new Set(rows).size, rows.length);
  assert.ok(s.reads.length < 15);
});
