import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

interface Props {
  header: ReactNode;
  children: ReactNode;
  itemCount: number;
  /**
   * Touch stand-in for hover: called with the index of the card at the track's leading edge while
   * the shelf is scrolled on a touch screen (`(hover: none)`, or a touch pointer on a hybrid device),
   * once per change and at most once per frame. Mouse scrolling never calls it; hover does that job.
   */
  onLeadingItemChange?: (index: number) => void;
  /**
   * Index of the card to bring to the track's leading edge when the cards first render, e.g. the
   * episode being viewed in a season shelf. Applied once per mount, so later refetches or the
   * user's own scrolling are never overridden.
   */
  startIndex?: number;
}

export function MediaShelf({ header, children, itemCount, onLeadingItemChange, startIndex }: Props) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const updateScrollState = useCallback(() => {
    const el = trackRef.current;
    if (!el) return;
    const maxScroll = el.scrollWidth - el.clientWidth;
    setCanScrollLeft(el.scrollLeft > 4);
    setCanScrollRight(maxScroll - el.scrollLeft > 4);
  }, []);

  // Touch selection state: whether the last pointer on the track was a finger, the pending frame,
  // and the last index reported so a scroll only reports changes.
  const touchPointerRef = useRef(false);
  const leadingFrameRef = useRef<number | undefined>(undefined);
  const leadingIndexRef = useRef(0);
  const onLeadingRef = useRef(onLeadingItemChange);
  onLeadingRef.current = onLeadingItemChange;

  const reportLeadingItem = useCallback(() => {
    leadingFrameRef.current = undefined;
    const el = trackRef.current;
    const report = onLeadingRef.current;
    if (!el || !report || el.children.length === 0) return;
    const cards = el.children;
    let index: number;
    if (el.scrollWidth - el.clientWidth - el.scrollLeft <= 4 && el.scrollLeft > 4) {
      // Fully scrolled: the last cards can never reach the leading edge, so the end selects the last.
      index = cards.length - 1;
    } else {
      // Cards snap to their start, so the one whose left edge is nearest the snap line is the one
      // the swipe "landed" on (offsets are relative to the track via its scroll padding).
      const snapLine = el.scrollLeft + (parseFloat(getComputedStyle(el).scrollPaddingLeft) || 0);
      const trackLeft = el.getBoundingClientRect().left - el.scrollLeft;
      index = 0;
      let best = Infinity;
      for (let i = 0; i < cards.length; i++) {
        const left = (cards[i] as HTMLElement).getBoundingClientRect().left - trackLeft;
        const dist = Math.abs(left - snapLine);
        if (dist < best) {
          best = dist;
          index = i;
        }
      }
    }
    if (index === leadingIndexRef.current) return;
    leadingIndexRef.current = index;
    report(index);
  }, []);

  const handleScroll = () => {
    updateScrollState();
    if (!onLeadingRef.current || leadingFrameRef.current !== undefined) return;
    const touch = touchPointerRef.current || window.matchMedia('(hover: none)').matches;
    if (!touch) return;
    leadingFrameRef.current = window.requestAnimationFrame(reportLeadingItem);
  };

  useEffect(() => () => {
    if (leadingFrameRef.current !== undefined) window.cancelAnimationFrame(leadingFrameRef.current);
  }, []);

  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    updateScrollState();
    // The cards changed (one removed, or the shelf refilled): report the next swipe afresh.
    leadingIndexRef.current = -1;

    const ro = new ResizeObserver(updateScrollState);
    ro.observe(el);
    return () => ro.disconnect();
  }, [updateScrollState, itemCount]);

  // Jump (not smooth-scroll) to the start card the first time the track has cards to show.
  const didApplyStartRef = useRef(false);
  useEffect(() => {
    if (didApplyStartRef.current || startIndex == null || startIndex < 0) return;
    const el = trackRef.current;
    const card = el?.children[startIndex] as HTMLElement | undefined;
    if (!el || !card) return;
    didApplyStartRef.current = true;
    if (startIndex === 0) return;
    const snapPadding = parseFloat(getComputedStyle(el).scrollPaddingLeft) || 0;
    const left =
      card.getBoundingClientRect().left - el.getBoundingClientRect().left + el.scrollLeft - snapPadding;
    el.scrollTo({ left: Math.max(0, left), behavior: 'instant' });
    updateScrollState();
  }, [startIndex, itemCount, updateScrollState]);

  const scrollByPage = (direction: -1 | 1) => {
    const el = trackRef.current;
    if (!el) return;
    const distance = Math.max(el.clientWidth * 0.82, 240);
    el.scrollBy({ left: direction * distance, behavior: 'smooth' });
  };

  const hasOverflow = canScrollLeft || canScrollRight;

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">{header}</div>
        {hasOverflow && (
          // Touch screens swipe the shelf; the arrows only take room there.
          <div className="flex items-center gap-1.5 shrink-0 [@media(hover:none)]:hidden">
            <button
              type="button"
              aria-label="Scroll left"
              disabled={!canScrollLeft}
              onClick={() => scrollByPage(-1)}
              className="w-8 h-8 rounded-full bg-surface border border-tone/15 flex items-center justify-center text-ink-secondary hover:text-ink hover:border-tone/30 hover:bg-elevated disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              aria-label="Scroll right"
              disabled={!canScrollRight}
              onClick={() => scrollByPage(1)}
              className="w-8 h-8 rounded-full bg-surface border border-tone/15 flex items-center justify-center text-ink-secondary hover:text-ink hover:border-tone/30 hover:bg-elevated disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>

      {/* A horizontal scroller clips on every side, so the track extends into the page margin and
          the gaps above/below the shelf to leave room for card lift and hover shadows. */}
      <div className="relative group/shelf -mx-4 -mt-3 -mb-7">
        {/* The edges fade (a mask, see .lune-shelf-track) on the sides with more cards off-screen. */}
        <div
          ref={trackRef}
          onScroll={handleScroll}
          onPointerDown={(e) => {
            touchPointerRef.current = e.pointerType === 'touch';
          }}
          data-fade-start={canScrollLeft || undefined}
          data-fade-end={canScrollRight || undefined}
          className="lune-shelf-track flex gap-3 sm:gap-4 lg:gap-5 overflow-x-auto no-scrollbar scroll-smooth snap-x snap-proximity scroll-px-4 px-4 pt-3 pb-7"
        >
          {children}
        </div>
      </div>
    </section>
  );
}

export const SHELF_CARD_CLASS = 'w-[136px] sm:w-[164px] md:w-[180px] lg:w-[196px] shrink-0 snap-start';

/** Stands in for a shelf that couldn't be loaded, so it doesn't vanish without a word. */
export function ShelfFailed({ name, retrying, onRetry }: { name: string; retrying: boolean; onRetry: () => void }) {
  return (
    <section aria-label={name}>
      <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink">{name}</h2>
      <p role="status" className="mt-1 text-[15px] text-ink-secondary">
        Couldn’t load this.{' '}
        <button
          type="button"
          onClick={retrying ? undefined : onRetry}
          aria-disabled={retrying || undefined}
          className="lune-hit relative font-medium text-ink underline decoration-tone/30 underline-offset-4 hover:decoration-tone/70 transition-colors cursor-pointer aria-disabled:opacity-60 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
        >
          {retrying ? 'Trying again…' : 'Try again'}
        </button>
      </p>
    </section>
  );
}
