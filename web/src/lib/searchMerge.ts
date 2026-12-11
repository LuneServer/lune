/** A series or an item in one combined, relevance-ordered search result list. */
export type SearchEntry<S, I> = { kind: 'series'; series: S } | { kind: 'item'; item: I };

/**
 * Interleaves series and item search results by `search_score`. Both lists arrive best
 * first from the server, so this is a stable merge; on ties (or from a server without
 * scores) series come first.
 */
export function mergeByScore<S extends { search_score?: number }, I extends { search_score?: number }>(
  series: S[],
  items: I[],
): SearchEntry<S, I>[] {
  const out: SearchEntry<S, I>[] = [];
  let i = 0;
  let j = 0;
  while (i < series.length || j < items.length) {
    const s = series[i];
    const it = items[j];
    if (s !== undefined && (it === undefined || (s.search_score ?? 0) >= (it.search_score ?? 0))) {
      out.push({ kind: 'series', series: s });
      i++;
    } else {
      out.push({ kind: 'item', item: it as I });
      j++;
    }
  }
  return out;
}
