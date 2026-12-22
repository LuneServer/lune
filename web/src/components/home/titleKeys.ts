import type { MediaItemSummary, RecentlyAddedEntry, SeriesSummary } from '../../lib/api';

/**
 * Identity keys for "is this title already on Home?". An item is keyed by its id, and an episode also by
 * its series, so a show whose episode sits in the carousel doesn't turn up again as a series card in a row.
 */
export function seriesTitleKey(libraryId: string, title: string): string {
  return `series:${libraryId}::${title.toLowerCase()}`;
}

export function itemTitleKeys(item: MediaItemSummary): string[] {
  const keys = [`item:${item.id}`];
  if (item.kind === 'episode' && item.series_title) keys.push(seriesTitleKey(item.library_id, item.series_title));
  return keys;
}

export function seriesTitleKeys(series: SeriesSummary): string[] {
  return [seriesTitleKey(series.library_id, series.title)];
}

export function recentTitleKeys(entry: RecentlyAddedEntry): string[] {
  return entry.type === 'series' ? seriesTitleKeys(entry.series) : itemTitleKeys(entry.item);
}

/** True when any of `keys` is already in `seen`. */
export function seenAny(seen: Set<string>, keys: string[]): boolean {
  return keys.some((k) => seen.has(k));
}

/** Adds `keys` to `seen` (mutates) and returns it, for building up what the rows above have shown. */
export function markSeen(seen: Set<string>, keys: string[]): Set<string> {
  for (const k of keys) seen.add(k);
  return seen;
}

/** Which of `cards` (each a title's keys) is the title `keys` names: the same item, else another episode of its series. */
export function indexOfTitle(cards: string[][], keys: string[]): number {
  const same = cards.findIndex((card) => card[0] === keys[0]);
  return same >= 0 ? same : cards.findIndex((card) => card.some((k) => keys.includes(k)));
}
