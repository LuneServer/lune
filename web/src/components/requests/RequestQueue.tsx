import { useEffect, useId, useRef, useState } from 'react';
import { Ban, Check, ExternalLink, FileText, Loader2, MoreHorizontal, RotateCcw, Send, Trash2 } from 'lucide-react';
import type { MediaRequest } from '../../lib/api';
import { adminStatus, isBeingSent, mediaTypeLabel, serviceName, timeAgo } from '../../lib/requestStatus';
import { ConfirmDialog } from '../ConfirmDialog';
import { DetailMenu, MenuGroup, MenuItem } from '../detail/DetailMenu';
import { PRIMARY_BUTTON, RequestPoster, RequestTitle, StatusLine, TEXT_BUTTON, TONAL_BUTTON } from './parts';
import type { RequestActions } from './useRequests';

/** Can this person open the title from here? */
export function canOpenRequest(req: MediaRequest): boolean {
  return req.media_type === 'tv' ? Boolean(req.library_id && req.library_series_title) : Boolean(req.library_item_id);
}

function personName(req: MediaRequest): string {
  return req.display_name || req.username;
}

interface QueueProps {
  requests: MediaRequest[];
  actions: RequestActions;
  /** `console` keeps the status in its own column; `page` ("To approve") leads with who asked. */
  surface: 'console' | 'page';
  onOpen: (req: MediaRequest) => void;
  label: string;
}

/**
 * Requests as an admin sees them, in the Console and under "To approve": what, who, where it is, one
 * main action, and the rest in the "…" menu. Lays itself out by its own width, not the window's.
 */
export function RequestQueue({ requests, actions, surface, onOpen, label }: QueueProps) {
  const listRef = useRef<HTMLUListElement>(null);
  const [deleting, setDeleting] = useState<MediaRequest | null>(null);

  // The pressed button often goes away with the row's old status, or the row itself does. Keep
  // keyboard focus in the list: on this row's menu, else the one that took its place.
  const keepFocus = (id: string, index: number) => {
    window.setTimeout(() => {
      const active = document.activeElement;
      if (active && active !== document.body) return;
      const rows = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-request]') ?? []);
      const row = rows.find((el) => el.dataset.request === id) ?? rows[Math.min(index, rows.length - 1)];
      (row?.querySelector<HTMLElement>('button[aria-haspopup]') ?? listRef.current)?.focus();
    }, 0);
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    const index = requests.findIndex((r) => r.id === deleting.id);
    if (await actions.remove(deleting)) {
      setDeleting(null);
      keepFocus(deleting.id, index);
    }
  };

  return (
    <>
      <ul ref={listRef} tabIndex={-1} aria-label={label} className="divide-y divide-tone/[0.08] focus:outline-none">
        {requests.map((req, i) => (
          <QueueRow
            key={req.id}
            req={req}
            surface={surface}
            actions={actions}
            onOpen={onOpen}
            onDelete={() => setDeleting(req)}
            onSettled={() => keepFocus(req.id, i)}
          />
        ))}
      </ul>
      <ConfirmDialog
        open={deleting !== null}
        tone="danger"
        title={`Delete the request for ${deleting?.title ?? ''}?`}
        description={
          deleting && ['approved', 'processing', 'declined'].includes(deleting.status) && deleting.external_id
            ? `${personName(deleting)} won’t see it any more. ${serviceName(deleting)} keeps looking for it.`
            : `${deleting ? personName(deleting) : ''} won’t see it any more, and won’t be told.`
        }
        confirmLabel="Delete request"
        busyLabel="Deleting…"
        busy={deleting !== null && actions.busy[deleting.id] === 'delete'}
        error={deleting ? actions.errors[deleting.id] : undefined}
        onConfirm={() => void confirmDelete()}
        onClose={() => setDeleting(null)}
      />
    </>
  );
}

function QueueRow({
  req,
  surface,
  actions,
  onOpen,
  onDelete,
  onSettled,
}: {
  req: MediaRequest;
  surface: QueueProps['surface'];
  actions: RequestActions;
  onOpen: (req: MediaRequest) => void;
  onDelete: () => void;
  onSettled: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [details, setDetails] = useState(false);
  const detailsId = useId();
  const declineButton = useRef<HTMLButtonElement>(null);

  const page = surface === 'page';
  const status = adminStatus(req);
  const busy = actions.busy[req.id];
  const service = serviceName(req);
  // Another admin's approval, or the person's own, is on its way: it can still be turned down.
  const sending = isBeingSent(req);
  const canSend = req.status === 'approved' && !req.external_id && !sending;
  const name = personName(req);
  const kind = mediaTypeLabel(req.media_type, req.is_anime);
  const meta = [req.year, kind].filter(Boolean).join(' · ');
  // "To approve" says who asked in place of a status every row there shares.
  const askedLine = page && req.status === 'pending' && !sending;

  const approve = async () => {
    await actions.approve(req);
    onSettled();
  };
  const closeDecline = () => {
    setDeclining(false);
    // A failed request is declined from its menu, so there is no button of its own to go back to.
    if (declineButton.current) window.setTimeout(() => declineButton.current?.focus(), 0);
    else onSettled();
  };

  const grow = 'flex-1 @xl:flex-none';
  let buttons = null;
  if (req.status === 'pending' || sending) {
    buttons = (
      <>
        {!sending && (
          <button
            type="button"
            aria-disabled={busy ? true : undefined}
            onClick={busy ? undefined : () => void approve()}
            className={`${PRIMARY_BUTTON} ${grow}`}
          >
            {busy === 'approve' ? (
              <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />
            ) : (
              page && <Check className="w-4 h-4" aria-hidden="true" />
            )}
            {busy === 'approve' ? 'Approving…' : 'Approve'}
            <span className="sr-only"> {req.title}</span>
          </button>
        )}
        <button
          ref={declineButton}
          type="button"
          aria-expanded={declining}
          aria-disabled={busy ? true : undefined}
          onClick={busy ? undefined : () => setDeclining((v) => !v)}
          className={`${TONAL_BUTTON} ${grow}`}
        >
          Decline<span className="sr-only"> {req.title}</span>
        </button>
      </>
    );
  } else if (req.status === 'failed') {
    buttons = (
      <button
        type="button"
        aria-disabled={busy ? true : undefined}
        onClick={busy ? undefined : () => void approve()}
        className={`${TONAL_BUTTON} ${grow}`}
      >
        {busy === 'approve' ? (
          <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />
        ) : (
          <RotateCcw className="w-4 h-4" aria-hidden="true" />
        )}
        {busy === 'approve' ? 'Trying…' : 'Try again'}
        <span className="sr-only"> {req.title}</span>
      </button>
    );
  }

  const menu = (
    <DetailMenu
      open={menuOpen}
      onOpenChange={setMenuOpen}
      label={`More for ${req.title}`}
      align="end"
      busy={Boolean(busy)}
      trigger={
        <>
          <MoreHorizontal className="w-5 h-5" aria-hidden="true" />
          <span className="sr-only">More for {req.title}</span>
        </>
      }
      triggerClassName={`grid place-items-center w-11 h-11 rounded-full text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${menuOpen ? 'bg-tone/[0.08] text-ink' : ''}`}
    >
      <MenuGroup>
        {canOpenRequest(req) && (
          <MenuItem icon={<ExternalLink />} onSelect={() => onOpen(req)}>
            Open {req.title}
          </MenuItem>
        )}
        {canSend && (
          <MenuItem
            icon={<Send />}
            onSelect={() => {
              setMenuOpen(false);
              void approve();
            }}
          >
            Send to {service}
          </MenuItem>
        )}
        <MenuItem
          icon={<FileText />}
          onSelect={() => {
            setDetails((v) => !v);
            setMenuOpen(false);
          }}
        >
          {details ? 'Hide details' : 'Show details'}
        </MenuItem>
        {req.status === 'failed' && !sending && (
          <MenuItem
            icon={<Ban />}
            onSelect={() => {
              setMenuOpen(false);
              setDeclining(true);
            }}
          >
            Decline
          </MenuItem>
        )}
      </MenuGroup>
      {!sending && (
        <MenuGroup>
          <MenuItem
            icon={<Trash2 />}
            onSelect={() => {
              setMenuOpen(false);
              onDelete();
            }}
          >
            Delete request
          </MenuItem>
        </MenuGroup>
      )}
    </DetailMenu>
  );

  // The Console's status column hangs its dot, so the words line up; "To approve" starts at the edge.
  const under = `${page ? '' : '@3xl:ml-4 '}mt-0.5 text-[13px] text-ink-secondary`;
  const statusBlock = (
    <>
      <StatusLine status={status} />
      {status.detail && <p className={`${under} break-words`}>{status.detail}</p>}
      {req.status === 'failed' && !sending && (
        <p className={under}>
          <button
            type="button"
            aria-expanded={details}
            aria-controls={details ? detailsId : undefined}
            onClick={() => setDetails((v) => !v)}
            className={TEXT_BUTTON}
          >
            {details ? 'Hide details' : 'Show details'}
          </button>
        </p>
      )}
    </>
  );

  return (
    <li data-request={req.id} className="@container py-4 @xl:py-3.5">
      {page ? (
        <div className="grid grid-cols-[64px_minmax(0,1fr)] @xl:grid-cols-[52px_minmax(0,1fr)_auto] gap-x-3.5 gap-y-3.5 @xl:items-center">
          <RequestPoster req={req} className="w-16 @xl:w-[52px] rounded-[10px]" />
          <div className="min-w-0 pt-0.5 @xl:pt-0">
            <RequestTitle title={req.title} meta={meta} />
            {askedLine ? (
              <p className="mt-2 @xl:mt-1.5 flex items-center gap-2 text-sm text-ink">
                <span
                  aria-hidden="true"
                  className="w-6 h-6 shrink-0 rounded-full bg-tone/[0.12] grid place-items-center text-[11px] font-semibold"
                >
                  {name.slice(0, 1).toUpperCase()}
                </span>
                <span className="min-w-0">
                  {name} asked {timeAgo(req.created_at, undefined, true)}
                </span>
              </p>
            ) : (
              <>
                <div className="mt-1">{statusBlock}</div>
                <p className={under}>
                  {name} asked {timeAgo(req.created_at, undefined, true)}
                </p>
              </>
            )}
          </div>
          <div className="col-span-2 @xl:col-span-1 flex items-center gap-2 @xl:justify-end">
            {buttons}
            <div className={buttons ? '' : 'ml-auto'}>{menu}</div>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-[52px_minmax(0,1fr)_44px] @xl:grid-cols-[52px_minmax(0,1fr)_auto_44px] @3xl:grid-cols-[44px_minmax(0,1fr)_minmax(0,270px)_236px_44px] gap-x-3.5 @3xl:items-center">
          <RequestPoster req={req} className="w-[52px] @3xl:w-11 rounded-[9px] row-span-2 @3xl:row-span-1 self-start @3xl:self-center" />
          <div className="min-w-0 col-start-2">
            <RequestTitle title={req.title} meta={meta} />
            <p className="mt-0.5 text-[13px] text-ink-secondary">
              {name}, {timeAgo(req.created_at)}
            </p>
          </div>
          <div className="min-w-0 col-start-2 row-start-2 mt-1.5 @3xl:mt-0 @3xl:col-start-3 @3xl:row-start-1">{statusBlock}</div>
          {buttons && (
            <div className="col-span-3 row-start-3 mt-3 flex items-center gap-2 @xl:mt-0 @xl:col-span-1 @xl:col-start-3 @xl:row-start-1 @xl:row-span-2 @xl:self-center @xl:justify-end @3xl:col-start-4 @3xl:row-span-1">
              {buttons}
            </div>
          )}
          <div className="col-start-3 row-start-1 -mt-1.5 -mr-2 @xl:m-0 @xl:col-start-4 @xl:row-span-2 @xl:self-center @3xl:col-start-5 @3xl:row-span-1">
            {menu}
          </div>
        </div>
      )}

      {actions.errors[req.id] && busy !== 'delete' && (
        <p role="alert" className="mt-3 rounded-xl bg-danger/10 border border-danger/25 px-3.5 py-2.5 text-sm text-ink">
          {actions.errors[req.id]}
        </p>
      )}

      {declining && (
        <DeclineForm
          name={name}
          busy={busy === 'decline'}
          onCancel={closeDecline}
          onDecline={async (note) => {
            if (await actions.decline(req, note)) {
              setDeclining(false);
              onSettled();
            }
          }}
        />
      )}

      {details && <RequestDetails id={detailsId} req={req} />}
    </li>
  );
}

function DeclineForm({
  name,
  busy,
  onCancel,
  onDecline,
}: {
  name: string;
  busy: boolean;
  onCancel: () => void;
  onDecline: (note: string) => void;
}) {
  const [note, setNote] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const id = useId();
  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
    // All of it, buttons included, and clear of the phone's tab bar (see the scroll margin).
    formRef.current?.scrollIntoView({ block: 'nearest' });
  }, []);

  return (
    <form
      ref={formRef}
      className="mt-3.5 scroll-mt-20 scroll-mb-[calc(6rem+env(safe-area-inset-bottom))] md:scroll-mb-6"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) onDecline(note);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy) {
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <label htmlFor={id} className="block text-[13px] text-ink-secondary mb-1.5">
        Tell {name} why, if you like
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={inputRef}
          id={id}
          type="text"
          value={note}
          maxLength={500}
          onChange={(e) => setNote(e.target.value)}
          className="basis-full @xl:basis-0 @xl:flex-1 min-w-0 h-11 rounded-xl bg-canvas border border-tone/[0.12] px-3.5 text-base sm:text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
        />
        <button
          type="submit"
          aria-disabled={busy || undefined}
          className={`${TONAL_BUTTON} flex-1 @xl:flex-none !bg-danger hover:!bg-danger/90 !text-on-danger`}
        >
          {busy && <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />}
          {busy ? 'Declining…' : 'Decline'}
        </button>
        <button type="button" onClick={busy ? undefined : onCancel} className={`${TONAL_BUTTON} flex-1 @xl:flex-none`}>
          Cancel
        </button>
      </div>
    </form>
  );
}

const SLOT_NAMES: Record<string, string> = {
  radarr: 'Radarr',
  sonarr: 'Sonarr',
  radarr_anime: 'Radarr for anime',
  sonarr_anime: 'Sonarr for anime',
};

/** Everything exact about a request, for tracing a problem: hidden until asked for. */
function RequestDetails({ id, req }: { id: string; req: MediaRequest }) {
  const when = (iso?: string) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');
  const reviewed = req.status === 'declined' ? 'Declined' : 'Approved';
  const rows: [string, string][] = [
    ['Asked for by', `${personName(req)} (@${req.username}), ${when(req.created_at)}`],
  ];
  if (req.reviewed_at) rows.push([reviewed, [req.reviewed_by_name, when(req.reviewed_at)].filter(Boolean).join(', ')]);
  if (req.external_service) {
    const slot = SLOT_NAMES[req.external_service] ?? req.external_service;
    rows.push([req.status === 'failed' ? 'Tried' : 'Sent to', req.external_id ? `${slot}, number ${req.external_id}` : slot]);
  }
  if (req.status === 'failed' && req.status_note) rows.push(['What it said', req.status_note]);

  return (
    <dl
      id={id}
      className="mt-3.5 rounded-xl bg-canvas border border-tone/[0.08] px-3.5 py-3 grid gap-x-4 gap-y-1 @xl:gap-y-1.5 @xl:grid-cols-[112px_minmax(0,1fr)] text-[13px]"
    >
      {rows.map(([term, value]) => (
        <div key={term} className="contents">
          <dt className="text-ink-secondary">{term}</dt>
          <dd className="text-ink break-words mb-1.5 last:mb-0 @xl:mb-0 select-text">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
