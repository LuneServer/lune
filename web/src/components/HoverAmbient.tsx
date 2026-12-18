import { useLayoutEffect, useSyncExternalStore } from 'react';
import { Ambient } from './detail/Ambient';

/*
 * The page tint follows the card under the pointer (or keyboard focus) on grid and list views that
 * don't keep a selection of their own (search, Recently added, genre/studio/cast, collections).
 * The hovered art lives outside React state so a hover re-renders only the tint, never the grid.
 */

let hovered: string | undefined;
let timer: number | undefined;
const listeners = new Set<() => void>();

function set(next: string | undefined) {
  if (next === hovered) return;
  hovered = next;
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Tint the page from this title's art after a short pause, so sweeping across a grid doesn't strobe. */
export function tintFrom(title: { poster_url?: string; backdrop_url?: string }) {
  window.clearTimeout(timer);
  const src = title.poster_url || title.backdrop_url;
  if (src) timer = window.setTimeout(() => set(src), 110);
}

/** Hand the tint back to the page's fallback, e.g. when the pointer returns to a stage that owns it. */
export function clearTint() {
  window.clearTimeout(timer);
  set(undefined);
}

/**
 * The page's ambient wash: the last title passed to `tintFrom` (it stays after the pointer moves
 * off, like the library wall's preview), else `fallback`. Changing `resetKey`
 * (a new query, another genre) drops the hovered art back to the fallback, as does leaving the page.
 */
export function HoverAmbient({ fallback, resetKey }: { fallback?: string; resetKey?: string }) {
  const src = useSyncExternalStore(subscribe, () => hovered);
  useLayoutEffect(() => {
    clearTint();
    return clearTint;
  }, [resetKey]);
  return <Ambient src={src ?? fallback} />;
}
