import { useState, type ReactNode } from 'react';
import { CalendarDays, SlidersHorizontal, X } from 'lucide-react';
import type { HistoryOptions, HistoryStatus } from '../../lib/api';
import { DetailMenu } from '../detail/DetailMenu';
import { BAR_PILL } from '../detail/DetailTabs';

/*
 * The time range, date and filter controls of Console › Insights and the personal History page.
 */

export const RANGES = [
  { id: '7', label: '7d', days: 7, prior: 'prior 7 days' },
  { id: '30', label: '30d', days: 30, prior: 'prior 30 days' },
  { id: '365', label: '1y', days: 365, prior: 'prior year' },
  { id: 'all', label: 'All', days: 0, prior: '' },
  { id: 'custom', label: 'Custom', days: 0, prior: 'prior period' },
] as const;
export type RangeId = (typeof RANGES)[number]['id'];

/** Outcome labels: the API's status values, worded for people rather than analytics. */
export const STATUS_LABEL: Record<HistoryStatus, string> = {
  watched: 'Finished',
  engaged: 'In progress',
  abandoned: 'Stopped early',
};
/** Non-glass pill for controls on opaque panels or flat canvas (Console, empty state, inside Sessions). */
export const CANVAS_PILL =
  'relative inline-flex items-center gap-2 h-10 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] border border-tone/[0.1] text-sm font-semibold text-ink disabled:opacity-50 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50';
const FILTER_CHIP =
  'lune-hit inline-flex items-center gap-1.5 h-8 px-3.5 shrink-0 rounded-full border text-sm whitespace-nowrap transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50';
const FILTER_CHIP_OFF = 'bg-tone/[0.07] border-tone/[0.08] text-ink/80 font-medium hover:bg-tone/[0.13] hover:text-ink';
const FILTER_CHIP_ON = 'bg-ink border-transparent text-canvas font-semibold';

export function filterChip(on: boolean) {
  return `${FILTER_CHIP} ${on ? FILTER_CHIP_ON : FILTER_CHIP_OFF}`;
}

/** `glass` is for pages whose controls float over an artwork wash. */
export function RangeSwitch({ range, onChange, glass }: { range: RangeId; onChange: (r: RangeId) => void; glass: boolean }) {
  return (
    <div
      className={`${glass ? 'lune-glass' : 'bg-tone/[0.07] border border-tone/[0.08]'} inline-flex items-center gap-0.5 p-1 rounded-full`}
      role="group"
      aria-label="Time range"
    >
      {RANGES.map((r) => (
        <button
          key={r.id}
          type="button"
          onClick={() => onChange(r.id)}
          aria-pressed={range === r.id}
          className={`lune-hit h-8 px-3.5 text-sm rounded-full transition-colors cursor-pointer inline-flex items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50 ${
            range === r.id ? 'bg-ink text-canvas font-semibold' : 'text-ink-secondary font-medium hover:text-ink'
          }`}
        >
          {r.id === 'custom' && <CalendarDays className="w-3.5 h-3.5" aria-hidden="true" />}
          {r.label}
        </button>
      ))}
    </div>
  );
}

export function CustomDates({
  from,
  to,
  onFrom,
  onTo,
}: {
  from: string;
  to: string;
  onFrom: (day: string) => void;
  onTo: (day: string) => void;
}) {
  return (
    <div className="inline-flex items-center gap-2 text-sm text-ink-secondary">
      <input
        type="date"
        value={from}
        max={to || undefined}
        onChange={(e) => onFrom(e.target.value)}
        aria-label="From date"
        className="date-field h-10 rounded-full bg-tone/[0.07] border border-tone/[0.12] px-3.5 text-sm text-ink focus:outline-none focus:border-tone/40"
      />
      <span aria-hidden="true">–</span>
      <input
        type="date"
        value={to}
        min={from || undefined}
        onChange={(e) => onTo(e.target.value)}
        aria-label="To date"
        className="date-field h-10 rounded-full bg-tone/[0.07] border border-tone/[0.12] px-3.5 text-sm text-ink focus:outline-none focus:border-tone/40"
      />
    </div>
  );
}

export interface FilterState {
  user_id: string;
  mode: string;
  kind: string;
  status: string;
  client: string;
}
export const NO_FILTERS: FilterState = { user_id: '', mode: '', kind: '', status: '', client: '' };

export function FilterGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label}>
      <div className="px-1 pb-2 text-[13px] font-medium text-ink-secondary">{label}</div>
      <div className="flex flex-wrap gap-1.5">{children}</div>
    </div>
  );
}

export function FiltersMenu({
  value,
  onChange,
  options,
  showUser,
  showKind,
  glass,
  iconOnPhones = false,
  extra,
}: {
  value: FilterState;
  onChange: (v: FilterState) => void;
  options: HistoryOptions | null;
  showUser: boolean;
  showKind: boolean;
  glass: boolean;
  /** Drops the word "Filters" where the header is narrow. */
  iconOnPhones?: boolean;
  /** A further group, after the shared ones. */
  extra?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const active = Object.values(value).filter(Boolean).length;
  const set = (patch: Partial<FilterState>) => onChange({ ...value, ...patch });

  return (
    <DetailMenu
      open={open}
      onOpenChange={setOpen}
      popup="dialog"
      label="History filters"
      align="end"
      panelClassName="sm:w-[340px]"
      trigger={
        <>
          <SlidersHorizontal className="w-4 h-4" aria-hidden="true" />
          <span className={iconOnPhones ? 'sr-only sm:not-sr-only' : ''}>Filters</span>
          {active > 0 && (
            <span className="min-w-5 h-5 px-1.5 -mr-1 rounded-full bg-ink text-canvas text-[11px] font-bold tabular-nums grid place-items-center">
              {active}
            </span>
          )}
        </>
      }
      triggerClassName={`${glass ? BAR_PILL : CANVAS_PILL} ${iconOnPhones && active === 0 ? 'max-sm:!w-10 max-sm:!px-0 max-sm:justify-center' : ''} ${
        open ? 'bg-tone/12' : ''
      }`}
    >
      <div className="p-2.5 flex flex-col gap-4">
        {showUser && options?.users && options.users.length > 0 && (
          <FilterGroup label="User">
            <button
              type="button"
              aria-pressed={!value.user_id}
              onClick={() => set({ user_id: '' })}
              className={filterChip(!value.user_id)}
            >
              All
            </button>
            {options.users.map((u) => {
              const name = u.display_name || u.username || 'Deleted user';
              return (
                <button
                  key={u.user_id}
                  type="button"
                  aria-pressed={value.user_id === u.user_id}
                  onClick={() => set({ user_id: value.user_id === u.user_id ? '' : u.user_id })}
                  className={filterChip(value.user_id === u.user_id)}
                >
                  {name}
                </button>
              );
            })}
          </FilterGroup>
        )}

        {showKind && (
          <FilterGroup label="Content">
            {([
              ['', 'Anything'],
              ['movie', 'Movies'],
              ['episode', 'Episodes'],
            ] as const).map(([v, label]) => (
              <button
                key={label}
                type="button"
                aria-pressed={value.kind === v}
                onClick={() => set({ kind: v })}
                className={filterChip(value.kind === v)}
              >
                {label}
              </button>
            ))}
          </FilterGroup>
        )}

        <FilterGroup label="Outcome">
          {([
            ['', 'Any'],
            ['watched', STATUS_LABEL.watched],
            ['engaged', STATUS_LABEL.engaged],
            ['abandoned', STATUS_LABEL.abandoned],
          ] as const).map(([v, label]) => (
            <button
              key={label}
              type="button"
              aria-pressed={value.status === v}
              onClick={() => set({ status: v })}
              className={filterChip(value.status === v)}
            >
              {label}
            </button>
          ))}
        </FilterGroup>

        <FilterGroup label="Playback">
          {([
            ['', 'Any'],
            ['direct', 'Direct Play'],
            ['remux', 'Direct Stream'],
            ['transcode', 'Transcode'],
          ] as const).map(([v, label]) => (
            <button
              key={label}
              type="button"
              aria-pressed={value.mode === v}
              onClick={() => set({ mode: v })}
              className={filterChip(value.mode === v)}
            >
              {label}
            </button>
          ))}
        </FilterGroup>

        {options && options.clients.length > 0 && (
          <FilterGroup label="Device">
            <button
              type="button"
              aria-pressed={!value.client}
              onClick={() => set({ client: '' })}
              className={filterChip(!value.client)}
            >
              Any
            </button>
            {options.clients.map((c) => (
              <button
                key={c}
                type="button"
                aria-pressed={value.client === c}
                onClick={() => set({ client: value.client === c ? '' : c })}
                className={filterChip(value.client === c)}
              >
                {c}
              </button>
            ))}
          </FilterGroup>
        )}

        {extra}

        {active > 0 && (
          <button
            type="button"
            onClick={() => onChange(NO_FILTERS)}
            className="lune-hit self-start inline-flex items-center gap-1.5 h-8 px-3 -ml-1 rounded-full text-sm font-medium text-ink-secondary hover:text-ink hover:bg-tone/10 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
            Clear all filters
          </button>
        )}
      </div>
    </DetailMenu>
  );
}
