import type { MediaRequest, MediaRequestsResponse } from './api';
import type { RequestPage } from './requestStatus';

/** The most the server gives in one answer. */
const MAX_PAGE = 200;
const TRIES = 3;

/**
 * Reads the first `target` requests, in as many answers as that takes. Requests that are answered,
 * added or deleted between two of them shift the rest, so each answer starts with the last row of the
 * one before: if it doesn't, the read starts again. After a few tries it settles for no repeats.
 */
export async function readRequests(
  read: (page: { limit: number; offset: number }) => Promise<MediaRequestsResponse>,
  target: number,
): Promise<RequestPage> {
  for (let attempt = 1; ; attempt++) {
    const rows = new Map<string, MediaRequest>();
    const page: RequestPage = { requests: [], hasMore: true, counts: {} };
    let last: string | undefined;
    let shifted = false;
    while (page.hasMore && rows.size < target && !shifted) {
      const overlap = last === undefined ? 0 : 1;
      const res = await read({ limit: Math.min(MAX_PAGE, target - rows.size + overlap), offset: rows.size - overlap });
      shifted = overlap === 1 && res.requests[0]?.id !== last && attempt < TRIES;
      const before = rows.size;
      for (const r of res.requests) rows.set(r.id, r);
      last = res.requests.at(-1)?.id;
      page.counts = res.counts ?? {};
      page.hasMore = res.has_more === true && rows.size > before;
    }
    if (shifted) continue;
    page.requests = [...rows.values()];
    return page;
  }
}
