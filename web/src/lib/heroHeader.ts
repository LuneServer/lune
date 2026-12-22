import { useSyncExternalStore } from 'react';

/*
 * Below `md` a title page's picture runs up behind the top bar, which then goes clear. The picture and
 * the bar live in different parts of the tree, so each hero says here while its picture is under the bar.
 * Keyed by hero: a loading page and the one replacing it can overlap for a moment.
 */
const over = new Set<object>();
const listeners = new Set<() => void>();

const isOver = () => over.size > 0;

export function setPictureUnderHeader(hero: object, under: boolean): void {
  const before = isOver();
  if (under) over.add(hero);
  else over.delete(hero);
  if (isOver() !== before) for (const notify of listeners) notify();
}

/**
 * Whether the picture is still under the bar, from the observer's report on the mark at the top of the
 * copy. A mark touching the bar's lower edge counts as intersecting and is not reported again on the way
 * back up, so that has to count as under the bar.
 */
export function copyIsBelowBar(
  entry: { isIntersecting: boolean; boundingClientRect: { top: number } },
  barHeight: number,
): boolean {
  return entry.isIntersecting || entry.boundingClientRect.top > barHeight;
}

export function subscribePictureUnderHeader(notify: () => void): () => void {
  listeners.add(notify);
  return () => listeners.delete(notify);
}

export function isPictureUnderHeader(): boolean {
  return isOver();
}

/** True while a title page's picture is behind the phone top bar. */
export function usePictureUnderHeader(): boolean {
  return useSyncExternalStore(subscribePictureUnderHeader, isPictureUnderHeader, () => false);
}
