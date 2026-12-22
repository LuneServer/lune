import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import type { AuditEvent } from '../../lib/api';
import { groupByDay } from '../../lib/dayGroups';
import { CompactRowsSkeleton } from '../LoadingSkeleton';
import { LoadError } from '../library/GridPage';
import { ActivityRow } from './ActivityRow';
import { TEXT_LINK } from './ui';
import { ACTIVITY_FILTERS, inFilter, matchesSearch, type ActivityFilter } from './auditUtils';

interface Props {
  events: AuditEvent[];
  loading?: boolean;
  /** The log couldn't be read just now; `events` may still hold what was read earlier. */
  failed?: boolean;
  onRetry: () => void;
}

export function ConsoleActivity({ events, loading = false, failed = false, onRetry }: Props) {
  const [filter, setFilter] = useState<ActivityFilter>('all');
  const [query, setQuery] = useState('');

  const alertCount = useMemo(() => events.filter((ev) => inFilter(ev, 'look')).length, [events]);
  const days = useMemo(
    () =>
      groupByDay(
        events.filter((ev) => inFilter(ev, filter) && matchesSearch(ev, query)),
        (ev) => ev.created_at,
      ),
    [events, filter, query],
  );

  if (failed && events.length === 0) return <LoadError title="Couldn’t load the activity" onRetry={onRetry} />;

  return (
    <div className="max-w-[1040px]">
      <div className="flex flex-col-reverse lg:flex-row lg:items-center gap-4">
        <div
          role="group"
          aria-label="Show"
          className="flex gap-2 md:gap-0 -mx-4 px-4 py-1 md:mx-0 md:p-1 overflow-x-auto no-scrollbar md:self-start md:rounded-full md:border md:border-tone/[0.14] md:bg-surface/40"
        >
          {ACTIVITY_FILTERS.map(({ id, label }) => {
            const on = filter === id;
            return (
              <button
                key={id}
                type="button"
                aria-pressed={on}
                onClick={() => setFilter(id)}
                className={`inline-flex items-center gap-2 h-10 md:h-9 px-4 shrink-0 rounded-full text-sm whitespace-nowrap transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                  on
                    ? 'bg-ink text-canvas font-semibold'
                    : 'bg-tone/[0.08] md:bg-transparent text-ink-secondary hover:text-ink font-medium'
                }`}
              >
                {label}
                {id === 'look' && alertCount > 0 && (
                  <span
                    className={`px-1.5 rounded-full text-xs font-semibold leading-5 tabular-nums ${
                      on ? 'bg-canvas/15' : 'bg-warning/15 text-warning'
                    }`}
                  >
                    {alertCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="relative lg:ml-auto lg:w-60">
          <Search
            className="w-4 h-4 text-ink-secondary absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            aria-label="Search activity"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Name or address"
            className="w-full rounded-full bg-tone/[0.06] border border-tone/12 h-11 pl-10 pr-4 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
          />
        </div>
      </div>

      {failed && (
        <p role="alert" className="mt-5 text-[13px] text-ink-secondary">
          Couldn’t load the latest activity, so this may be out of date.{' '}
          <button type="button" onClick={onRetry} className={TEXT_LINK}>
            Try again
          </button>
        </p>
      )}

      {loading && events.length === 0 ? (
        <div className="mt-6">
          <CompactRowsSkeleton count={6} />
        </div>
      ) : days.length === 0 ? (
        <p role="status" className="mt-10 text-[15px] text-ink-secondary">
          {events.length === 0
            ? 'Nothing has happened yet. Sign-ins and changes will be listed here.'
            : query.trim()
              ? `Nothing here matches “${query.trim()}”.`
              : filter === 'look'
                ? 'Nothing needs a look.'
                : 'Nothing of this kind yet.'}
        </p>
      ) : (
        days.map((day, i) => (
          // A day comes up twice if the server's clock went back, so its turn is part of the key.
          <section key={`${day.key}:${days.slice(0, i).filter((d) => d.key === day.key).length}`} aria-label={day.label}>
            <h2 className="mt-7 mb-1 text-lg font-semibold tracking-[-0.02em] text-ink">{day.label}</h2>
            <ul className="divide-y divide-tone/[0.08]">
              {day.items.map((ev) => (
                <ActivityRow key={ev.id} ev={ev} />
              ))}
            </ul>
          </section>
        ))
      )}

      {events.length >= 100 && (
        <p className="mt-6 text-[13px] text-ink-secondary">
          Showing and searching the latest {events.length} entries in the log.
        </p>
      )}
    </div>
  );
}
