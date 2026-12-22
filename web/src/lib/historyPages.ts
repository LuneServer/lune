import type { PlaybackHistoryEntry } from './api';

export interface HistoryList {
  entries: PlaybackHistoryEntry[];
  total: number;
  asOf?: string;
}

/** The most plays the server returns at once. */
const MAX_PAGE = 200;

type FetchPage = (page: { limit: number; offset: number; as_of?: string }) => Promise<{
  entries: PlaybackHistoryEntry[];
  total: number;
  as_of: string;
}>;

/** The newest `count` plays, or all of them when there are fewer, in as many requests as that takes. */
export async function newestPlays(fetchPage: FetchPage, count: number): Promise<HistoryList> {
  const first = await fetchPage({ limit: Math.min(MAX_PAGE, count), offset: 0 });
  const entries = [...first.entries];
  let { total } = first;
  while (entries.length < Math.min(count, total)) {
    const next = await fetchPage({
      limit: Math.min(MAX_PAGE, count - entries.length),
      offset: entries.length,
      as_of: first.as_of,
    });
    if (next.entries.length === 0) break;
    entries.push(...next.entries);
    total = next.total;
  }
  return { entries, total, asOf: first.as_of };
}
