import { useEffect, type RefObject } from 'react';

/** Keep in step with `.lune-edge-fade` in index.css. */
const FADE = 32;

/**
 * Fades the top or bottom edge of a scrolling list while there is more that way (`.lune-edge-fade`), and
 * brings the current page's row out from behind the edge when `current` changes. The list needs one child
 * that holds everything, so a change in its height is noticed.
 */
export function useEdgeFade(ref: RefObject<HTMLElement | null>, current?: string): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      el.toggleAttribute('data-fade-top', el.scrollTop > 1);
      el.toggleAttribute('data-fade-bottom', el.scrollHeight - el.clientHeight - el.scrollTop > 1);
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => {
      el.removeEventListener('scroll', update);
      ro.disconnect();
    };
  }, [ref]);

  useEffect(() => {
    const el = ref.current;
    const row = el?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!el || !row) return;
    // Not scrollIntoView, which would scroll the page as well.
    const box = el.getBoundingClientRect();
    const at = row.getBoundingClientRect();
    if (at.top < box.top + FADE) el.scrollTop -= box.top + FADE - at.top;
    else if (at.bottom > box.bottom - FADE) el.scrollTop += at.bottom - (box.bottom - FADE);
  }, [ref, current]);
}
