import { useEffect } from 'react';

let lockCount = 0;
let previousHtmlOverflow = '';
let previousBodyOverflow = '';
let previousPaddingRight = '';

/**
 * Locks page scrolling while `active` is true.
 * Reference-counted so nested or overlapping overlays release cleanly.
 *
 * Both <html> and <body> are locked: index.css gives <html> `overflow-x: clip`, which stops
 * <body>'s overflow from propagating to the viewport, so locking <body> alone leaves the page
 * behind an overlay scrollable.
 */
export function useBodyScrollLock(active = true) {
  useEffect(() => {
    if (!active) return;

    if (lockCount === 0) {
      const html = document.documentElement;
      previousHtmlOverflow = html.style.overflow;
      previousBodyOverflow = document.body.style.overflow;
      previousPaddingRight = document.body.style.paddingRight;
      const scrollbarWidth = window.innerWidth - html.clientWidth;
      html.style.overflow = 'hidden';
      document.body.style.overflow = 'hidden';
      if (scrollbarWidth > 0) {
        document.body.style.paddingRight = `${scrollbarWidth}px`;
      }
    }
    lockCount += 1;

    return () => {
      lockCount = Math.max(0, lockCount - 1);
      if (lockCount === 0) {
        document.documentElement.style.overflow = previousHtmlOverflow;
        document.body.style.overflow = previousBodyOverflow;
        document.body.style.paddingRight = previousPaddingRight;
      }
    };
  }, [active]);
}
