import { useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowUpDown, ChevronDown, LayoutGrid, List } from 'lucide-react';
import type { SortOption } from '../../lib/api';
import { DetailMenu, MenuGroup, MenuItem } from '../detail/DetailMenu';
import { BACK_PILL, BAR_PILL } from '../detail/DetailTabs';

/*
 * Shared pieces for the plain title grids (search results, Recently Added, Discover by genre /
 * studio / person): the same header, view switch, sort menu and empty state as the library page,
 * without its preview card.
 */

const SEG =
  'lune-hit w-8 h-8 rounded-full grid place-items-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50';

/** Posters / list switch: a glass pill, the current choice solid silver. */
export function ViewToggle({ mode, onChange }: { mode: 'poster' | 'list'; onChange: (next: 'poster' | 'list') => void }) {
  return (
    <div role="group" aria-label="View layout" className="lune-glass inline-flex items-center gap-1 p-1 rounded-full">
      <button
        type="button"
        aria-pressed={mode === 'poster'}
        aria-label="Poster grid"
        title="Poster grid"
        onClick={() => onChange('poster')}
        className={`${SEG} ${mode === 'poster' ? 'bg-ink text-canvas' : 'text-ink-secondary hover:text-ink'}`}
      >
        <LayoutGrid className="w-4 h-4" aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-pressed={mode === 'list'}
        aria-label="List view"
        title="List view"
        onClick={() => onChange('list')}
        className={`${SEG} ${mode === 'list' ? 'bg-ink text-canvas' : 'text-ink-secondary hover:text-ink'}`}
      >
        <List className="w-4 h-4" aria-hidden="true" />
      </button>
    </div>
  );
}

const SORTS: { value: SortOption; label: string; short: string }[] = [
  { value: 'title', label: 'Title (A–Z)', short: 'A–Z' },
  { value: 'recent', label: 'Recently added', short: 'Recently added' },
  { value: 'year', label: 'Release year', short: 'Release year' },
  { value: 'rating', label: 'Highest rated', short: 'Highest rated' },
];

/** Glass Sort pill with a menu, the same as the library page's. */
export function SortMenu({ sort, onChange }: { sort: SortOption; onChange: (next: SortOption) => void }) {
  const [open, setOpen] = useState(false);
  const info = SORTS.find((s) => s.value === sort) ?? SORTS[0];
  return (
    <DetailMenu
      open={open}
      onOpenChange={setOpen}
      label="Sort"
      align="end"
      trigger={
        <>
          <ArrowUpDown className="w-4 h-4" aria-hidden="true" />
          <span>
            <span className="sr-only">Sort: </span>
            {info.short}
          </span>
          <ChevronDown className="w-4 h-4 -mr-1 text-ink-secondary" aria-hidden="true" />
        </>
      }
      triggerClassName={`${BAR_PILL} ${open ? 'bg-tone/10' : ''}`}
    >
      <MenuGroup label="Sort by">
        {SORTS.map((s) => (
          <MenuItem
            key={s.value}
            icon={null}
            checked={sort === s.value}
            onSelect={() => {
              onChange(s.value);
              setOpen(false);
            }}
          >
            {s.label}
          </MenuItem>
        ))}
      </MenuGroup>
    </DetailMenu>
  );
}

/** Page header: optional Back chip, the title in display type, one line of context, tools on the right. */
export function GridHeader({
  back,
  title,
  subtitle,
  tools,
}: {
  back?: { label: string; onBack: () => void };
  title: ReactNode;
  subtitle?: ReactNode;
  tools?: ReactNode;
}) {
  return (
    <header className="relative">
      {back && (
        <button type="button" onClick={back.onBack} className={`${BACK_PILL} mb-5`}>
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          {back.label}
        </button>
      )}
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="min-w-0">
          <h1 className="text-[34px] sm:text-[44px] font-bold tracking-[-0.04em] leading-[1.02] text-ink [text-wrap:balance]">
            {title}
          </h1>
          {subtitle && <p className="mt-2 text-[15px] text-ink-secondary tabular-nums">{subtitle}</p>}
        </div>
        {tools && <div className="flex flex-wrap items-center gap-2">{tools}</div>}
      </div>
    </header>
  );
}

/** A list that couldn't be fetched, never to be confused with an empty one. */
export function LoadError({ title, retrying = false, onRetry }: { title: string; retrying?: boolean; onRetry: () => void }) {
  return (
    <div role="alert" className="relative mt-10 py-16 flex flex-col items-center gap-3 text-center">
      <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink">{title}</h2>
      <p className="text-[15px] text-ink-secondary max-w-md">Something went wrong. Check your connection and try again.</p>
      <button
        type="button"
        onClick={retrying ? undefined : onRetry}
        aria-disabled={retrying || undefined}
        className={`${BAR_PILL} mt-2 aria-disabled:opacity-60`}
      >
        {retrying ? 'Trying again…' : 'Try again'}
      </button>
    </div>
  );
}

/** Nothing to show: one sentence, and at most one way forward. */
export function GridEmpty({ message, action }: { message: string; action?: { label: string; onClick: () => void } }) {
  return (
    <div className="relative mt-10 py-16 flex flex-col items-center gap-4 text-center">
      <p className="text-[15px] text-ink-secondary max-w-md">{message}</p>
      {action && (
        <button type="button" onClick={action.onClick} className={BAR_PILL}>
          {action.label}
        </button>
      )}
    </div>
  );
}
