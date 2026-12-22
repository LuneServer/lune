import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';

export interface DetailTab {
  id: string;
  label: string;
  /** Shorter label for phones, where the tabs share one line ("Similar"). */
  shortLabel?: string;
  /** Optional count after the label ("Chapters 12"). */
  count?: number;
}

/**
 * The glass segment switch under a title's picture, with an optional control on its right (a
 * season picker, "All seasons"). Arrow keys move between tabs; the panel follows the selection.
 */
export function DetailTabs({
  tabs,
  active,
  onChange,
  right,
  children,
}: {
  tabs: DetailTab[];
  active: string;
  onChange: (id: string) => void;
  right?: ReactNode;
  children: ReactNode;
}) {
  const base = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const current = tabs.find((t) => t.id === active) ?? tabs[0];

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const idx = tabs.findIndex((t) => t.id === current?.id);
    let next = -1;
    if (e.key === 'ArrowRight') next = (idx + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    if (next < 0) return;
    e.preventDefault();
    onChange(tabs[next].id);
    const btn = listRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next];
    btn?.focus();
    btn?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  if (!current) return null;

  return (
    <section>
      <div className="flex flex-wrap items-center justify-between gap-3.5 sm:gap-3">
        <div
          ref={listRef}
          role="tablist"
          aria-label="Sections"
          onKeyDown={onKeyDown}
          className="lune-tabs lune-glass flex items-center gap-0.5 p-1 rounded-full max-w-full max-sm:w-full overflow-x-auto no-scrollbar"
        >
          {tabs.map((t) => {
            const selected = t.id === current.id;
            return (
              <button
                key={t.id}
                id={`${base}-tab-${t.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`${base}-panel`}
                tabIndex={selected ? 0 : -1}
                onClick={() => onChange(t.id)}
                className={`lune-hit h-9 px-2 max-sm:flex-1 sm:px-[18px] rounded-full text-sm whitespace-nowrap shrink-0 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50 ${
                  selected ? 'font-semibold' : 'font-medium text-ink-secondary hover:text-ink'
                }`}
              >
                {t.shortLabel ? (
                  <>
                    <span className="sm:hidden">{t.shortLabel}</span>
                    <span className="max-sm:hidden">{t.label}</span>
                  </>
                ) : (
                  t.label
                )}
                {t.count !== undefined && <span className="max-sm:hidden ml-1.5 tabular-nums opacity-60">{t.count}</span>}
              </button>
            );
          })}
        </div>
        {right && <div className="flex items-center gap-2 flex-wrap max-sm:w-full">{right}</div>}
      </div>
      <div
        id={`${base}-panel`}
        role="tabpanel"
        aria-labelledby={`${base}-tab-${current.id}`}
        tabIndex={0}
        className="mt-5 sm:mt-7 min-h-[18rem] focus-visible:outline-none"
      >
        {children}
      </div>
    </section>
  );
}

/** Glass pill for the tab bar's right side (season picker, "All seasons"). Theme-aware: it sits below the art. */
export const BAR_PILL =
  'lune-glass lune-hit inline-flex items-center gap-2 h-10 px-4 rounded-full text-sm font-semibold text-ink hover:bg-tone/10 disabled:opacity-50 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50';

/** Back, at the top of a page inside another one. Phone title pages have theirs in the top bar. */
export const BACK_PILL = `${BAR_PILL} !h-9 !px-3.5 !font-medium`;
