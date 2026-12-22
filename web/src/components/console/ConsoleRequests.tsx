import { useEffect, useRef, useState } from 'react';
import type { MediaRequest } from '../../lib/api';
import { countGroup, moveCount, type RequestCounts, type RequestGroup, type RequestPage } from '../../lib/requestStatus';
import { LoadError } from '../library/GridPage';
import { ShowMore } from '../requests/MyRequests';
import { ListEmpty, RowsSkeleton, TEXT_BUTTON } from '../requests/parts';
import { RequestQueue } from '../requests/RequestQueue';
import { useRequestActions, useRequestList } from '../requests/useRequests';
import { RequestSettings } from './RequestSettings';
import { PANEL } from './ui';

interface Props {
  /** Show the settings instead of the list. */
  settings: boolean;
  /** Whether requests are turned on. */
  enabled: boolean;
  /** Goes up when Refresh is pressed. */
  refreshCount: number;
  /** The way back from the settings was pressed: go, or ask about unsaved changes first. */
  leaving: boolean;
  onStay: () => void;
  onLeave: () => void;
  onOpen: (req: MediaRequest) => void;
  onOpenSettings: () => void;
  onOpenUsers: () => void;
  onRequestsConfigChange?: (enabled: boolean) => void;
  onPendingCountChange?: (count: number) => void;
}

type Filter = RequestGroup | 'all';

const FILTERS: { id: Filter; label: string; empty: string }[] = [
  { id: 'open', label: 'Open', empty: 'Nothing is waiting. New requests show up here.' },
  { id: 'added', label: 'Added', empty: 'Nothing anyone asked for has been added yet.' },
  { id: 'declined', label: 'Declined', empty: 'No requests have been declined.' },
  { id: 'all', label: 'All', empty: 'Nobody has asked for anything yet.' },
];

/** Console, Requests: everyone's requests, problems first, and (its own page) where they are sent. */
export function ConsoleRequests(props: Props) {
  if (props.settings) {
    return (
      <RequestSettings
        leaving={props.leaving}
        onStay={props.onStay}
        onLeave={props.onLeave}
        onOpenUsers={props.onOpenUsers}
        onEnabledChange={props.onRequestsConfigChange}
      />
    );
  }
  return <RequestsList {...props} />;
}

function RequestsList({ enabled, refreshCount, onOpen, onOpenSettings, onPendingCountChange }: Props) {
  const [filter, setFilter] = useState<Filter>('open');
  const [counts, setCounts] = useState<RequestCounts>();
  const store = useRef(new Map<string, RequestPage>()).current;
  const list = useRequestList({
    scope: 'all',
    group: filter === 'all' ? undefined : filter,
    step: 50,
    store,
    onLoaded: (page) => {
      setCounts(page.counts);
      onPendingCountChange?.(page.counts.pending ?? 0);
    },
  });
  const actions = useRequestActions((before, after) => {
    list.apply(before.id, after);
    const next = moveCount(counts ?? {}, before.status, after?.status);
    setCounts(next);
    onPendingCountChange?.(next.pending ?? 0);
  });

  const { reload } = list;
  const seenRefresh = useRef(refreshCount);
  useEffect(() => {
    if (seenRefresh.current === refreshCount) return;
    seenRefresh.current = refreshCount;
    reload();
  }, [refreshCount, reload]);

  const requests = list.page?.requests;
  return (
    <div>
      {!enabled && (
        <p className="mb-4 text-sm text-ink-secondary">
          Requests are turned off, so nobody can ask for anything new.{' '}
          <button type="button" onClick={onOpenSettings} className={TEXT_BUTTON}>
            Open settings
          </button>
        </p>
      )}

      <div role="group" aria-label="Show" className="-mx-4 px-4 sm:mx-0 sm:px-0 py-0.5 flex gap-2 overflow-x-auto no-scrollbar">
        {FILTERS.map((f) => {
          const on = filter === f.id;
          return (
            <button
              key={f.id}
              type="button"
              aria-pressed={on}
              onClick={() => setFilter(f.id)}
              className={`h-10 px-4 shrink-0 inline-flex items-center gap-1.5 rounded-full text-sm whitespace-nowrap transition-colors cursor-pointer lune-hit focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                on ? 'bg-ink text-canvas font-semibold' : 'bg-tone/[0.08] hover:bg-tone/[0.14] text-ink/85 font-medium'
              }`}
            >
              {f.label}
              {f.id !== 'all' && counts && <span className="tabular-nums">{countGroup(counts, f.id)}</span>}
            </button>
          );
        })}
      </div>

      <section aria-label={`${FILTERS.find((f) => f.id === filter)?.label} requests`} className={`${PANEL} mt-3.5 sm:mt-4 px-[18px] py-1 sm:px-6 sm:py-2`}>
        {!requests ? (
          list.failed ? (
            <LoadError title="Requests couldn’t be loaded" onRetry={list.reload} />
          ) : (
            <RowsSkeleton count={6} />
          )
        ) : (
          <>
            {requests.length === 0 ? (
              <ListEmpty>{FILTERS.find((f) => f.id === filter)?.empty}</ListEmpty>
            ) : (
              <RequestQueue label="Requests" surface="console" requests={requests} actions={actions} onOpen={onOpen} />
            )}
            {(list.failed || list.page?.hasMore) && (
              <div className="pb-4">
                <ShowMore list={list} />
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
