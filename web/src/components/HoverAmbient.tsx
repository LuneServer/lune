import { useLayoutEffect, useSyncExternalStore } from 'react';
import { Ambient } from './detail/Ambient';

/*
 * The page tint follows the card under the pointer (or keyboard focus) on grid and list views that
 * don't keep a selection of their own (search, Recently added, genre/studio/cast).
 * The hovered art lives outside React state so a hover re-renders only the tint, never the grid.
 */

let hovered: string | undefined;
let timer: number | undefined;
let pendingSrc: string | undefined;
let lastScrollAt = 0;
let scrollListening = false;
const listeners = new Set<() => void>();

const HOVER_DELAY_MS = 110;
const SCROLL_SETTLE_MS = 140;

function onWindowScroll() {
  lastScrollAt = performance.now();
  if (timer !== undefined && pendingSrc !== undefined) {
    window.clearTimeout(timer);
    timer = window.setTimeout(flushPending, SCROLL_SETTLE_MS);
  }
}

function flushPending() {
  timer = undefined;
  const next = pendingSrc;
  pendingSrc = undefined;
  if (next !== undefined) set(next);
}

function set(next: string | undefined) {
  if (next === hovered) return;
  hovered = next;
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  if (!scrollListening && typeof window !== 'undefined') {
    window.addEventListener('scroll', onWindowScroll, { passive: true });
    scrollListening = true;
  }
  return () => {
    listeners.delete(l);
    if (listeners.size === 0 && scrollListening && typeof window !== 'undefined') {
      window.removeEventListener('scroll', onWindowScroll);
      scrollListening = false;
    }
  };
}

/** Tint the page from this title's art after a short pause, so sweeping or scrolling across a grid doesn't strobe. */
export function tintFrom(title: { poster_url?: string; backdrop_url?: string }) {
  window.clearTimeout(timer);
  timer = undefined;
  const src = title.poster_url || title.backdrop_url;
  if (!src) {
    pendingSrc = undefined;
    return;
  }
  pendingSrc = src;
  const sinceScroll = performance.now() - lastScrollAt;
  const delay = sinceScroll < SCROLL_SETTLE_MS ? SCROLL_SETTLE_MS : HOVER_DELAY_MS;
  timer = window.setTimeout(flushPending, delay);
}

/** Hand the tint back to the page's fallback, e.g. when the pointer returns to a stage that owns it. */
export function clearTint() {
  window.clearTimeout(timer);
  timer = undefined;
  pendingSrc = undefined;
  set(undefined);
}

/**
 * The page's ambient wash: the last title passed to `tintFrom` (it stays after the pointer moves
 * off, like the library wall's preview), else `fallback`. Changing `resetKey`
 * (a new query, another genre) drops the hovered art back to the fallback, as does leaving the page.
 */
export function HoverAmbient({ fallback, resetKey }: { fallback?: string | string[]; resetKey?: string }) {
  const src = useSyncExternalStore(subscribe, () => hovered);
  useLayoutEffect(() => {
    clearTint();
    return clearTint;
  }, [resetKey]);
  return <Ambient src={src ?? fallback} />;
}
