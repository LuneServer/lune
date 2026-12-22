import type { MediaItemSummary, TitleLetter } from './api';

/*
 * A library's titles by position. The whole list's length is known from the first page, so the wall
 * can be its full height at once and any page can be fetched on its own: a jump to T loads T, not
 * everything before it.
 */

/** Titles fetched per request (the server's maximum is 200). */
export const LIBRARY_PAGE_SIZE = 120;

export interface TitleSlots {
  /** One entry per title in the list; null until its page has loaded. */
  items: (MediaItemSummary | null)[];
  /** Pages fetched since the last refresh. Titles from before it stay on show until theirs is. */
  pages: number[];
}

/**
 * Puts one fetched page in place. `total` is the list's length as of this page: a scan can change it
 * between requests. A title that has moved shows only in its newest place, and the page it left is
 * fetched again.
 */
export function placePage(
  prev: TitleSlots | undefined,
  page: number,
  fetched: MediaItemSummary[],
  total: number,
  pageSize = LIBRARY_PAGE_SIZE,
): TitleSlots {
  const start = page * pageSize;
  const ids = new Set(fetched.map((m) => m.id));
  const left = new Set<number>();
  const items = Array.from({ length: total }, (_, i) => {
    if (i >= start && i < start + pageSize) return fetched[i - start] ?? null;
    const kept = prev?.items[i] ?? null;
    if (!kept || !ids.has(kept.id)) return kept;
    left.add(Math.floor(i / pageSize));
    return null;
  });
  const pages = [...(prev?.pages.filter((p) => p !== page && !left.has(p)) ?? []), page].sort((a, b) => a - b);
  return { items, pages };
}

/** The first page of a fresh load: earlier titles stay until their own page is fetched again. */
export function refreshSlots(
  prev: TitleSlots | undefined,
  fetched: MediaItemSummary[],
  total: number,
  pageSize = LIBRARY_PAGE_SIZE,
): TitleSlots {
  return placePage(prev && { items: prev.items, pages: [] }, 0, fetched, total, pageSize);
}

/** Pages still to fetch for the titles from `from` up to (not including) `to`. */
export function pagesToLoad(slots: TitleSlots, from: number, to: number, pageSize = LIBRARY_PAGE_SIZE): number[] {
  const end = Math.min(to, slots.items.length);
  const out: number[] = [];
  for (let p = Math.floor(Math.max(0, from) / pageSize); p * pageSize < end; p++) {
    if (!slots.pages.includes(p)) out.push(p);
  }
  return out;
}

/** Titles on the wall that share a first letter. */
export interface LetterRun {
  letter: string;
  start: number;
  count: number;
}

/** The letters of a wall that lists series first and then films, each sorted by name. */
export function letterRuns(
  series: TitleLetter[] | undefined,
  items: TitleLetter[] | undefined,
  seriesCount: number,
): LetterRun[] {
  return [
    ...(series ?? []).map((l) => ({ letter: l.letter, start: l.offset, count: l.count })),
    ...(items ?? []).map((l) => ({ letter: l.letter, start: seriesCount + l.offset, count: l.count })),
  ];
}

/** Digits and symbols, then the alphabet; accented and other scripts last, where Lune sorts them. */
export function stripLetters(runs: LetterRun[]): string[] {
  const letters = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
  return runs.some((r) => r.letter === 'other') ? [...letters, 'other'] : letters;
}

/** Where a letter starts on the wall. With series and films both listed, its first series wins. */
export function letterStart(runs: LetterRun[], letter: string): number | undefined {
  return runs.find((r) => r.letter === letter)?.start;
}

/**
 * The letter to mark for the row of titles at the top of the wall: one that starts in that row, so
 * jumping to T marks T even when the row opens with the last of S; otherwise the one running through it.
 */
export function letterInView(runs: LetterRun[], rowStart: number, rowEnd: number): string | undefined {
  return (
    runs.find((r) => r.start >= rowStart && r.start < rowEnd) ??
    runs.find((r) => r.start <= rowStart && rowStart < r.start + r.count)
  )?.letter;
}

/** Scrubbing lands between or on empty letters: the nearest one with titles, later ones first. */
export function nearestLetter(letters: string[], has: (letter: string) => boolean, index: number): string | undefined {
  for (let d = 0; d < letters.length; d++) {
    if (letters[index + d] !== undefined && has(letters[index + d])) return letters[index + d];
    if (letters[index - d] !== undefined && has(letters[index - d])) return letters[index - d];
  }
  return undefined;
}

/** The rows to draw for the visible part of the wall, in pixels from its top. */
export function visibleRows(top: number, bottom: number, stride: number, rowCount: number): { from: number; to: number } {
  if (stride <= 0 || rowCount <= 0) return { from: 0, to: 0 };
  const from = Math.min(rowCount - 1, Math.max(0, Math.floor(top / stride)));
  return { from, to: Math.max(from + 1, Math.min(rowCount, Math.ceil(bottom / stride))) };
}

/**
 * The sort after Back or Forward. One choice serves every list, so only a page that shows a list
 * brings back the one it had; the others leave a newer choice alone.
 */
export function sortOnReturn<T>(page: string, saved: T, current: T): T {
  return page === 'library' || page === 'discover' ? saved : current;
}
