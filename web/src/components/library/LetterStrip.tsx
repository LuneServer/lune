import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { nearestLetter } from '../../lib/libraryWall';

/** Below this many pixels a letter, only every other one is written; all of them can still be reached. */
const MIN_PITCH = 11.5;

function letterName(letter: string): string {
  if (letter === '#') return 'Numbers and symbols';
  if (letter === 'other') return 'Accented and other letters';
  return letter;
}

/**
 * The alphabet down the side of a library sorted by name. Press a letter, or slide a finger along the
 * strip, to jump to where it starts. Letters no title starts with are dimmed.
 */
export function LetterStrip({
  letters,
  counts,
  current,
  height,
  onJump,
  onLeave,
  className = '',
  style,
}: {
  letters: string[];
  /** Titles per letter; a letter that is missing has none. */
  counts: Map<string, number>;
  current: string | undefined;
  /** Pixels the strip may take. */
  height: number;
  onJump: (letter: string) => void;
  /** Tab from the strip: moves into the titles at the letter. False when it can't, and Tab goes on as usual. */
  onLeave: () => boolean;
  className?: string;
  style?: CSSProperties;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [scrub, setScrub] = useState<{ letter: string; y: number } | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [announced, setAnnounced] = useState('');
  const pitch = height / letters.length;
  const has = (l: string) => (counts.get(l) ?? 0) > 0;
  /** The one letter Tab stops at. */
  const stop = [focused, current].find((l) => l && letters.includes(l) && has(l)) ?? letters.find(has);

  // A finger on the strip slides along it instead of scrolling the page. React's own touch listeners
  // are passive, and iOS needs the move itself cancelled.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const hold = (e: TouchEvent) => e.preventDefault();
    el.addEventListener('touchmove', hold, { passive: false });
    return () => el.removeEventListener('touchmove', hold);
  }, []);

  function jump(letter: string) {
    onJump(letter);
    const n = counts.get(letter) ?? 0;
    setAnnounced(`${letterName(letter)}, ${n} ${n === 1 ? 'title' : 'titles'}`);
  }

  function scrubTo(e: PointerEvent) {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    const at = Math.floor(((e.clientY - box.top) / box.height) * letters.length);
    const index = Math.min(letters.length - 1, Math.max(0, at));
    const letter = nearestLetter(letters, has, index);
    if (!letter) return;
    setScrub({ letter, y: (letters.indexOf(letter) + 0.5) * pitch });
    if (letter !== scrub?.letter) jump(letter);
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'Tab' && !e.shiftKey) {
      if (onLeave()) e.preventDefault();
      return;
    }
    const usable = letters.filter(has);
    const at = usable.indexOf(focused ?? stop ?? '');
    const to =
      e.key === 'ArrowDown' || e.key === 'ArrowRight'
        ? at + 1
        : e.key === 'ArrowUp' || e.key === 'ArrowLeft'
          ? at - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? usable.length - 1
              : null;
    if (to === null) return;
    e.preventDefault();
    const next = usable[Math.min(usable.length - 1, Math.max(0, to))];
    ref.current?.querySelector<HTMLElement>(`[data-letter="${next}"]`)?.focus();
  }

  return (
    <div className={`relative select-none ${className}`} style={{ ...style, height }}>
      <div
        ref={ref}
        role="toolbar"
        aria-label="Jump to a letter"
        aria-orientation="vertical"
        onKeyDown={onKeyDown}
        onBlur={() => setFocused(null)}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          scrubTo(e);
        }}
        onPointerMove={(e) => scrub && scrubTo(e)}
        onPointerUp={() => setScrub(null)}
        onPointerCancel={() => setScrub(null)}
        className="h-full w-full flex flex-col touch-none cursor-pointer"
      >
        {letters.map((l, i) => {
          const on = l === current;
          return (
            <button
              key={l}
              type="button"
              data-letter={l}
              tabIndex={l === stop ? 0 : -1}
              aria-disabled={!has(l) || undefined}
              aria-current={on || undefined}
              aria-label={has(l) ? letterName(l) : `${letterName(l)}, no titles`}
              onFocus={() => setFocused(l)}
              // The pointer is handled by the strip; this is Enter, Space and screen readers.
              onClick={(e) => e.detail === 0 && has(l) && jump(l)}
              className="group/letter flex-1 min-h-0 w-full grid place-items-center cursor-pointer focus-visible:outline-none"
            >
              <span
                className={`grid place-items-center w-[22px] rounded-full text-[11px] xl:text-xs font-semibold leading-none transition-colors group-focus-visible/letter:ring-2 group-focus-visible/letter:ring-ink/60 ${
                  on
                    ? 'bg-ink text-canvas'
                    : has(l)
                      ? 'text-ink-secondary group-hover/letter:text-ink'
                      : 'text-ink-secondary opacity-35'
                }`}
                style={{ height: Math.min(20, Math.max(12, pitch - 1)) }}
              >
                {pitch >= MIN_PITCH || i % 2 === 0 || on ? (l === 'other' ? '…' : l) : ''}
              </span>
            </button>
          );
        })}
      </div>
      {scrub && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute right-[calc(100%+14px)] -translate-y-1/2 grid place-items-center w-14 h-14 rounded-full text-[26px] font-bold tracking-[-0.02em] bg-ink text-canvas shadow-[0_12px_28px_-10px_rgba(0,0,0,0.7)] xl:hidden"
          style={{ top: scrub.y }}
        >
          {scrub.letter === 'other' ? '…' : scrub.letter}
        </span>
      )}
      <span role="status" className="sr-only">
        {announced}
      </span>
    </div>
  );
}
