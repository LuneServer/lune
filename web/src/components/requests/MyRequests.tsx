import type { ReactNode } from 'react';
import { Loader2, RotateCcw } from 'lucide-react';
import type { MediaRequest } from '../../lib/api';
import { adminStatus, isBeingSent, mediaTypeLabel, mineSection, requesterStatus, withoutReplaced } from '../../lib/requestStatus';
import { LoadError } from '../library/GridPage';
import { canOpenRequest } from './RequestQueue';
import { ListEmpty, PRIMARY_BUTTON, RequestPoster, RequestTitle, RowsSkeleton, StatusLine, TONAL_BUTTON } from './parts';
import type { RequestActions, RequestList } from './useRequests';

/** "Yours": what this person has asked for, grouped by what it means for them. */
export function MyRequests({
  open,
  added,
  declined,
  actions,
  isAdmin,
  skipsApproval,
  onOpen,
  onAskAgain,
  onBrowse,
}: {
  open: RequestList;
  added: RequestList;
  declined: RequestList;
  actions: RequestActions;
  isAdmin: boolean;
  /** Their requests skip approval, so a failed one is theirs to try again. */
  skipsApproval: boolean;
  onOpen: (req: MediaRequest) => void;
  onAskAgain: (req: MediaRequest) => void;
  onBrowse: () => void;
}) {
  const lists = [open, added, declined];
  const retry = () => lists.forEach((l) => l.failed && l.reload());
  if (lists.some((l) => l.failed && !l.page)) {
    return <LoadError title="Your requests couldn’t be loaded" onRetry={retry} />;
  }
  if (lists.some((l) => !l.page)) return <RowsSkeleton />;

  const opened = open.page?.requests ?? [];
  const ready = added.page?.requests ?? [];
  const onTheWay = opened.filter((r) => mineSection(r.status) === 'on_the_way');
  const failed = opened.filter((r) => r.status === 'failed');
  const turnedDown = withoutReplaced(declined.page?.requests ?? [], [...opened, ...ready]);
  const notAdded = [...failed, ...turnedDown];

  if (onTheWay.length + ready.length + notAdded.length === 0) {
    return (
      <ListEmpty
        action={
          <button type="button" onClick={onBrowse} className={TONAL_BUTTON}>
            Browse titles
          </button>
        }
      >
        Nothing here yet. What you ask for shows up here, and you can see how it’s getting on.
      </ListEmpty>
    );
  }

  const row = (req: MediaRequest) => (
    <MyRequestRow key={req.id} req={req} actions={actions} isAdmin={isAdmin} skipsApproval={skipsApproval} onOpen={onOpen} onAskAgain={onAskAgain} />
  );
  return (
    <div className="max-w-[956px] space-y-6 sm:space-y-7">
      <Section title="On the way" list={open}>
        {onTheWay.map(row)}
      </Section>
      <Section title="Ready to watch" list={added}>
        {ready.map(row)}
      </Section>
      <Section title="Not added" list={declined}>
        {notAdded.map(row)}
      </Section>
    </div>
  );
}

function Section({ title, list, children }: { title: string; list: RequestList; children: ReactNode[] }) {
  if (children.length === 0 && !list.page?.hasMore) return null;
  return (
    <section aria-label={title}>
      <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink mb-0.5 sm:mb-1.5">{title}</h2>
      <ul className="divide-y divide-tone/[0.08]">{children}</ul>
      <ShowMore list={list} />
    </section>
  );
}

export function ShowMore({ list }: { list: RequestList }) {
  if (list.failed) {
    return (
      <p role="alert" className="py-3 flex flex-wrap items-center gap-3 text-sm text-ink-secondary">
        This list couldn’t be refreshed.
        <button type="button" onClick={list.reload} className={TONAL_BUTTON}>
          Try again
        </button>
      </p>
    );
  }
  if (!list.page?.hasMore) return null;
  return (
    <button
      type="button"
      aria-disabled={list.loading || undefined}
      onClick={list.loading ? undefined : list.showMore}
      className={`${TONAL_BUTTON} mt-3`}
    >
      {list.loading && <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />}
      Show more
    </button>
  );
}

function MyRequestRow({
  req,
  actions,
  isAdmin,
  skipsApproval,
  onOpen,
  onAskAgain,
}: {
  req: MediaRequest;
  actions: RequestActions;
  isAdmin: boolean;
  skipsApproval: boolean;
  onOpen: (req: MediaRequest) => void;
  onAskAgain: (req: MediaRequest) => void;
}) {
  const busy = actions.busy[req.id];
  const sending = isBeingSent(req);
  const canRetry = skipsApproval && req.status === 'failed' && !sending;
  const status = !canRetry
    ? requesterStatus(req)
    : isAdmin
      ? { ...adminStatus(req), detail: 'Try again here, or see the details in the Console.' }
      : { ...requesterStatus(req), detail: 'The admin has been told. You can also try again yourself.' };

  let button = null;
  if (sending) {
    // Nothing to press until it's known how that ends.
  } else if (req.status === 'pending') {
    button = (
      <button
        type="button"
        aria-disabled={busy ? true : undefined}
        onClick={busy ? undefined : () => void actions.remove(req)}
        className={`${TONAL_BUTTON} !text-ink-secondary hover:!text-ink`}
      >
        {busy && <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />}
        {busy ? 'Cancelling…' : 'Cancel request'}
        <span className="sr-only"> for {req.title}</span>
      </button>
    );
  } else if (canOpenRequest(req)) {
    button = (
      <button type="button" onClick={() => onOpen(req)} className={PRIMARY_BUTTON}>
        Open<span className="sr-only"> {req.title}</span>
      </button>
    );
  } else if (req.status === 'declined') {
    button = (
      <button type="button" onClick={() => onAskAgain(req)} className={TONAL_BUTTON}>
        Ask again<span className="sr-only"> for {req.title}</span>
      </button>
    );
  } else if (canRetry) {
    button = (
      <button
        type="button"
        aria-disabled={busy ? true : undefined}
        onClick={busy ? undefined : () => void (isAdmin ? actions.approve(req) : actions.retry(req))}
        className={TONAL_BUTTON}
      >
        {busy ? (
          <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />
        ) : (
          <RotateCcw className="w-4 h-4" aria-hidden="true" />
        )}
        {busy ? 'Trying…' : 'Try again'}
        <span className="sr-only"> {req.title}</span>
      </button>
    );
  }

  return (
    <li data-request={req.id} className="flex items-start sm:items-center gap-3.5 py-3.5">
      <RequestPoster req={req} className="w-[52px] rounded-[9px]" />
      <div className="min-w-0 flex-1 flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-6">
        <div className="min-w-0 sm:flex-1">
          <RequestTitle
            title={req.title}
            meta={[req.year, mediaTypeLabel(req.media_type, req.is_anime)].filter(Boolean).join(' · ')}
          />
          <StatusLine status={status} className="mt-1" />
          {status.detail && <p className="mt-1 text-[13px] text-ink-secondary break-words">{status.detail}</p>}
          {actions.errors[req.id] && (
            <p role="alert" className="mt-2 text-sm text-danger">
              {actions.errors[req.id]}
            </p>
          )}
        </div>
        {button && <div className="shrink-0">{button}</div>}
      </div>
    </li>
  );
}
