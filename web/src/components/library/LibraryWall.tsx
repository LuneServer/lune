import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react';
import { flushSync } from 'react-dom';
import { visibleRows } from '../../lib/libraryWall';

/** Under a poster: a gap, two lines of title and the caption. Every row is this tall, so rows can be placed without drawing them. */
const CAPTION_HEIGHT = 68;
/** A `MediaListRow`: its poster and padding. */
const LIST_ROW_HEIGHT = 92;
/** Rows are drawn this far beyond the visible edge. */
const OVERSCAN = 600;
/** A jump stops this far short of the title, clear of the wall's faded edge. */
const JUMP_INSET = 22;

export interface LibraryWallHandle {
  /** Puts a title's row at the top of the view, or in its middle. */
  scrollTo: (index: number, block?: 'start' | 'center') => void;
  focus: (index: number) => boolean;
}

interface Layout {
  columns: number;
  stride: number;
  gap: number;
}

/**
 * A library's titles as rows of posters, or as list rows. The wall is always its full height but only
 * draws the rows near the screen, so thousands of titles scroll smoothly and any of them can be jumped
 * to. Scrolls inside `scroller`, or with the page when that is null.
 */
export function LibraryWall({
  ref,
  count,
  mode,
  scroller,
  topInset,
  renderEntry,
  onVisible,
  className = '',
}: {
  ref?: Ref<LibraryWallHandle>;
  count: number;
  mode: 'poster' | 'list';
  scroller: HTMLElement | null;
  /** Height of whatever covers the top of the page (the phone's title bar). */
  topInset: number;
  renderEntry: (index: number) => ReactNode;
  /** Titles on screen: the row at the top, then everything drawn. */
  onVisible: (top: { from: number; to: number }, drawn: { from: number; to: number }) => void;
  className?: string;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const probeRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<Layout>({ columns: 0, stride: 0, gap: 0 });
  const [rows, setRows] = useState({ from: 0, to: 0, top: 0 });
  /** The row holding keyboard focus stays drawn when scrolled away, or focus would be lost. */
  const [focusRow, setFocusRow] = useState<number | null>(null);

  const { columns, stride, gap } = layout;
  const rowCount = columns > 0 ? Math.ceil(count / columns) : 0;
  const height = Math.max(0, rowCount * stride - gap);

  const live = useRef({ layout, rowCount, scroller, rows, topInset });
  live.current = { layout, rowCount, scroller, rows, topInset };

  const measure = useCallback((): Layout => {
    const probe = probeRef.current;
    const root = rootRef.current;
    if (!probe || !root || root.clientWidth === 0) return live.current.layout;
    if (mode === 'list') return { columns: 1, stride: LIST_ROW_HEIGHT, gap: 0 };
    // The columns are the stylesheet's decision; read back what it chose.
    const css = getComputedStyle(probe);
    const tracks = css.gridTemplateColumns.split(' ').map(parseFloat);
    const rowGap = parseFloat(css.rowGap) || 0;
    return { columns: tracks.length, stride: tracks[0] * 1.5 + CAPTION_HEIGHT + rowGap, gap: rowGap };
  }, [mode]);

  /** The visible part of the wall, in pixels from its top. */
  const viewport = useCallback(() => {
    const root = rootRef.current;
    if (!root) return { top: 0, bottom: 0 };
    const box = root.getBoundingClientRect();
    const s = live.current.scroller;
    const frame = s ? s.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
    return { top: frame.top - box.top, bottom: frame.bottom - box.top };
  }, []);

  const update = useCallback(
    (sync: boolean) => {
      const { layout: l, rowCount: n, rows: cur, scroller: s, topInset: inset } = live.current;
      if (l.stride === 0) return;
      const v = viewport();
      const drawn = visibleRows(v.top - OVERSCAN, v.bottom + OVERSCAN, l.stride, n);
      // The first row showing at least half its poster.
      const poster = l.stride - l.gap - (l.columns > 1 ? CAPTION_HEIGHT : 0);
      const top = Math.min(Math.max(0, n - 1), Math.max(0, Math.ceil((v.top + (s ? 0 : inset) - poster / 2) / l.stride)));
      if (drawn.from === cur.from && drawn.to === cur.to && top === cur.top) return;
      const next = { ...drawn, top };
      // A jump or a fast fling can outrun the drawn rows: draw before the browser paints the gap.
      const onScreen = visibleRows(v.top, v.bottom, l.stride, n);
      if (sync && (onScreen.from < cur.from || onScreen.to > cur.to)) flushSync(() => setRows(next));
      else setRows(next);
    },
    [viewport],
  );

  // The height is set by hand, before anything else runs, so that a scroll position can be put back on
  // the very first frame after Back.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const apply = () => {
      const next = measure();
      const prev = live.current.layout;
      const n = next.columns > 0 ? Math.ceil(count / next.columns) : 0;
      root.style.height = `${Math.max(0, n * next.stride - next.gap)}px`;
      if (next.columns !== prev.columns || next.stride !== prev.stride || next.gap !== prev.gap) {
        // Turning a phone or resizing keeps the same titles in view.
        const keep = prev.stride > 0 && viewport().top > prev.stride ? live.current.rows.top * prev.columns : null;
        live.current = { ...live.current, layout: next, rowCount: n };
        setLayout(next);
        if (keep !== null) scrollToRef.current(keep, 'start');
      }
      live.current = { ...live.current, rowCount: n };
      update(false);
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(root);
    window.addEventListener('resize', apply);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', apply);
    };
  }, [count, measure, update, viewport]);

  useEffect(() => {
    const target: HTMLElement | Window = scroller ?? window;
    const onScroll = () => update(true);
    target.addEventListener('scroll', onScroll, { passive: true });
    update(false);
    return () => target.removeEventListener('scroll', onScroll);
  }, [scroller, update]);

  const scrollTo = useCallback(
    (index: number, block: 'start' | 'center' = 'start') => {
      const { layout: l, scroller: s, topInset: inset } = live.current;
      if (l.stride === 0) return;
      const y = Math.floor(index / l.columns) * l.stride;
      const v = viewport();
      const space = v.bottom - v.top;
      const before =
        block === 'center' ? Math.max(0, (space - (l.stride - l.gap)) / 2) : (s ? 0 : inset) + JUMP_INSET;
      const by = y - before - v.top;
      if (s) s.scrollTop += by;
      else window.scrollTo(0, window.scrollY + by);
      update(true);
    },
    [update, viewport],
  );
  const scrollToRef = useRef(scrollTo);
  scrollToRef.current = scrollTo;

  useImperativeHandle(
    ref,
    () => ({
      scrollTo,
      focus: (index) => {
        const link = rootRef.current?.querySelector<HTMLElement>(`[data-index="${index}"] a`);
        link?.focus({ preventScroll: true });
        return Boolean(link);
      },
    }),
    [scrollTo],
  );

  useEffect(() => {
    if (columns === 0) return;
    onVisible(
      { from: rows.top * columns, to: Math.min(count, (rows.top + 1) * columns) },
      { from: rows.from * columns, to: Math.min(count, rows.to * columns) },
    );
  }, [rows, columns, count, onVisible]);

  const draw: number[] = [];
  for (let r = rows.from; r < Math.min(rows.to, rowCount); r++) draw.push(r);
  if (focusRow !== null && focusRow < rowCount) {
    if (focusRow < rows.from) draw.unshift(focusRow);
    else if (focusRow >= rows.to) draw.push(focusRow);
  }

  return (
    <div
      ref={rootRef}
      role="list"
      style={{ height }}
      className={`relative [overflow-anchor:none] ${className}`}
      onFocus={(e) => {
        const row = (e.target as HTMLElement).closest<HTMLElement>('[data-row]')?.dataset.row;
        if (row !== undefined) setFocusRow(Number(row));
      }}
      onBlur={() => setFocusRow(null)}
    >
      <div ref={probeRef} aria-hidden="true" className="lune-wall absolute inset-x-0 top-0 h-0 invisible" />
      {draw.map((r) => (
        <div
          key={r}
          data-row={r}
          className={`absolute inset-x-0 ${mode === 'poster' ? 'lune-wall' : ''}`}
          style={{ top: r * stride, height: stride - gap }}
        >
          {Array.from({ length: Math.min(columns, count - r * columns) }, (_, c) => {
            const i = r * columns + c;
            return (
              <div key={i} role="listitem" aria-setsize={count} aria-posinset={i + 1} data-index={i} className="min-w-0">
                {renderEntry(i)}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
