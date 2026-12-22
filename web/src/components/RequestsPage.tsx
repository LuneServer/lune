import { useCallback, useContext, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { api, ApiError, type DiscoverItem, type MediaRequest, type User } from '../lib/api';
import { viewCache } from '../lib/cache';
import { primaryRatingSource, RatingSourcesContext } from '../lib/ratingSources';
import {
  asDiscoverItem,
  countOnTheWay,
  mediaTypeLabel,
  moveCount,
  serviceName,
  type RequestCounts,
  type RequestPage,
} from '../lib/requestStatus';
import { HoverAmbient } from './HoverAmbient';
import { LoadError } from './library/GridPage';
import { RequestConfirmDialog } from './RequestConfirmDialog';
import { BrowseTitles } from './requests/BrowseTitles';
import { MyRequests, ShowMore } from './requests/MyRequests';
import { ListEmpty, RowsSkeleton, TEXT_BUTTON, TONAL_BUTTON } from './requests/parts';
import { RequestQueue } from './requests/RequestQueue';
import { useBrowse } from './requests/useBrowse';
import { requestErrorText, useFollowSending, useRequestActions, useRequestList } from './requests/useRequests';

interface Props {
  user: User;
  onSelectItem: (itemId: string) => void;
  onSelectSeries: (libraryId: string, title: string) => void;
  /** Opens the full list in the Console (admins). */
  onOpenConsole: () => void;
  /** The server refused: requests were turned off, or this person may no longer ask. */
  onAccessChanged: () => void;
}

type PageTab = 'browse' | 'mine' | 'approve';

const NOTICE_MS = 6000;

/** Requests: find something to add, see how what you asked for is getting on, and (admins) approve. */
export function RequestsPage({ user, onSelectItem, onSelectSeries, onOpenConsole, onAccessChanged }: Props) {
  const isAdmin = user.role === 'admin';
  const cached = useRef(viewCache.getRequestsState()).current;
  const tabBaseId = useId();
  const tabListRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const [tab, setTab] = useState<PageTab>(() =>
    cached?.activeTab && (cached.activeTab !== 'approve' || isAdmin) ? cached.activeTab : 'browse',
  );
  const [counts, setCounts] = useState<{ mine: RequestCounts; all: RequestCounts }>(cached?.counts ?? { mine: {}, all: {} });
  const lists = useRef<Map<string, RequestPage>>(cached?.lists ?? new Map()).current;
  useEffect(() => {
    viewCache.patchRequestsState({ activeTab: tab, counts, lists });
  }, [tab, counts, lists]);

  const { enabled, available } = useContext(RatingSourcesContext);
  const ratingSource = primaryRatingSource(enabled, available);
  const browse = useBrowse({ active: tab === 'browse', ratingSource, onRefused: onAccessChanged });

  // The tabs' numbers, whichever tab is open.
  useEffect(() => {
    const ctl = new AbortController();
    const read = (scope: 'mine' | 'all') =>
      api
        .listRequests({ scope, limit: 1 }, ctl.signal)
        .then((res) => setCounts((prev) => ({ ...prev, [scope]: res.counts ?? {} })))
        .catch(() => {});
    void read('mine');
    if (isAdmin) void read('all');
    return () => ctl.abort();
  }, [isAdmin]);

  const mine = { scope: 'mine' as const, enabled: tab === 'mine', store: lists };
  const onMine = (page: RequestPage) => setCounts((prev) => ({ ...prev, mine: page.counts }));
  const myOpen = useRequestList({ ...mine, group: 'open', step: 100, onLoaded: onMine });
  const myAdded = useRequestList({ ...mine, group: 'added', step: 10 });
  const myDeclined = useRequestList({ ...mine, group: 'declined', step: 10 });
  const queue = useRequestList({
    scope: 'all',
    group: 'open',
    step: 50,
    enabled: tab === 'approve',
    store: lists,
    onLoaded: (page) => setCounts((prev) => ({ ...prev, all: page.counts })),
  });

  const [notice, setNotice] = useState<{ text: ReactNode; showMine?: boolean } | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const actions = useRequestActions((before, after) => {
    [myOpen, myAdded, myDeclined, queue].forEach((l) => l.apply(before.id, after));
    setCounts((prev) => ({
      mine: before.user_id === user.id ? moveCount(prev.mine, before.status, after?.status) : prev.mine,
      all: moveCount(prev.all, before.status, after?.status),
    }));
    const open = after && after.status !== 'declined';
    browse.mark(before.media_type, before.tmdb_id, open ? after.status : '', open ? after.id : undefined);
    if (!after && tab === 'mine') {
      setNotice({ text: `Cancelled your request for ${before.title}` });
      // The row, and the button that was pressed, are gone.
      panelRef.current?.focus({ preventScroll: true });
    }
  }, () => [myOpen, myAdded, myDeclined].forEach((l) => tab === 'mine' && l.reload()));
  useFollowSending(myOpen, actions);
  useFollowSending(queue, actions);

  // A request answered under "To approve" keeps its place there, with its new status, until the
  // tab is opened again: the status it had when it was answered.
  const answered = useRef(new Map<string, string>());
  useEffect(() => {
    if (tab !== 'approve') answered.current.clear();
  }, [tab]);
  const approveActions = {
    ...actions,
    approve: (req: MediaRequest) => {
      if (!answered.current.has(req.id)) answered.current.set(req.id, req.status);
      return actions.approve(req);
    },
    decline: (req: MediaRequest, note: string) => {
      if (!answered.current.has(req.id)) answered.current.set(req.id, req.status);
      return actions.decline(req, note);
    },
  };
  const listed = queue.page?.requests ?? [];
  const was = (r: MediaRequest) => answered.current.get(r.id) ?? r.status;
  const waiting = listed.filter((r) => was(r) === 'pending');
  const needRetry = listed.filter((r) => was(r) === 'failed');
  // These come first in the list, so there can only be more of them if it ends with one.
  const last = listed.at(-1);
  const moreToAnswer = Boolean(last && ['pending', 'failed'].includes(was(last)));

  const [asking, setAsking] = useState<DiscoverItem | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [askError, setAskError] = useState('');

  const openAsk = useCallback((item: DiscoverItem) => {
    setAskError('');
    setAsking(item);
  }, []);

  async function submit() {
    if (!asking || submitting) return;
    setSubmitting(true);
    setAskError('');
    try {
      const created = await api.createRequest({
        media_type: asking.media_type,
        tmdb_id: asking.tmdb_id,
        is_anime: asking.is_anime,
      });
      browse.mark(asking.media_type, asking.tmdb_id, created.status, created.id);
      setCounts((prev) => ({ ...prev, mine: moveCount({ ...prev.mine, pending: (prev.mine.pending ?? 0) + 1 }, 'pending', created.status) }));
      if (tab === 'mine') {
        myOpen.reload();
        myDeclined.reload();
      }
      setAsking(null);
      // What was pressed to open the sheet goes away with the title's new state: carry on from the
      // title itself, or from the list.
      const from = `[data-title="${asking.media_type}:${asking.tmdb_id}"]`;
      window.setTimeout(() => {
        const active = document.activeElement;
        if (tab === 'mine') panelRef.current?.focus({ preventScroll: true });
        else if (!active || active === document.body) {
          (panelRef.current?.querySelector<HTMLElement>(from) ?? panelRef.current)?.focus({ preventScroll: true });
        }
      }, 50);
      setNotice({
        text:
          isAdmin && created.status === 'failed' ? (
            <>
              <b className="font-semibold">{created.title}</b> couldn’t be sent to {serviceName(created)}
            </>
          ) : (
            <>
              You’ve asked for <b className="font-semibold">{created.title}</b>
            </>
          ),
        showMine: tab !== 'mine',
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) onAccessChanged();
      setAskError(requestErrorText(err, 'Your request wasn’t sent. Check your connection and try again.'));
    } finally {
      setSubmitting(false);
    }
  }

  const openTitle = useCallback(
    (t: { media_type: 'movie' | 'tv'; library_id?: string; library_item_id?: string; library_series_title?: string }) => {
      if (t.media_type === 'tv' && t.library_id && t.library_series_title) onSelectSeries(t.library_id, t.library_series_title);
      else if (t.library_item_id) onSelectItem(t.library_item_id);
    },
    [onSelectItem, onSelectSeries],
  );

  const tabs: { id: PageTab; label: string; count: number }[] = [
    { id: 'browse', label: 'Browse', count: 0 },
    { id: 'mine', label: 'Yours', count: countOnTheWay(counts.mine) },
    ...(isAdmin ? [{ id: 'approve' as const, label: 'To approve', count: counts.all.pending ?? 0 }] : []),
  ];

  function onTabKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const at = tabs.findIndex((t) => t.id === tab);
    const next = { ArrowRight: (at + 1) % tabs.length, ArrowLeft: (at - 1 + tabs.length) % tabs.length, Home: 0, End: tabs.length - 1 }[
      e.key
    ];
    if (next === undefined) return;
    e.preventDefault();
    setTab(tabs[next].id);
    tabListRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  }

  const wash = tab === 'browse' ? browse.items[0]?.poster_url || browse.items[0]?.backdrop_url : undefined;

  return (
    <div className="relative">
      {tab === 'browse' && <HoverAmbient fallback={wash} resetKey={browse.key} />}

      <header className="relative flex flex-wrap items-end justify-between gap-x-6 gap-y-3.5">
        <div className="min-w-0 max-sm:basis-full">
          <h1 className="text-[34px] sm:text-[44px] font-bold tracking-[-0.04em] leading-[1.02] text-ink">Requests</h1>
          <p className="hidden sm:block mt-1.5 text-[15px] text-ink-secondary">Find something you’d like added.</p>
        </div>

        <div
          ref={tabListRef}
          role="tablist"
          aria-label="Requests"
          onKeyDown={onTabKeyDown}
          className="lune-glass inline-flex p-1 rounded-full max-w-full overflow-x-auto no-scrollbar"
        >
          {tabs.map((t) => {
            const selected = tab === t.id;
            // Requests waiting for this admin stand out until they look.
            const badge = t.id === 'approve' && !selected;
            return (
              <button
                key={t.id}
                id={`${tabBaseId}-tab-${t.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`${tabBaseId}-panel`}
                tabIndex={selected ? 0 : -1}
                onClick={() => setTab(t.id)}
                className={`inline-flex items-center gap-[7px] h-8 px-3.5 shrink-0 rounded-full text-sm whitespace-nowrap transition-colors cursor-pointer lune-hit focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                  selected ? 'bg-ink text-canvas font-semibold' : 'text-ink-secondary font-medium hover:text-ink'
                }`}
              >
                {t.label}
                {t.count > 0 && (
                  <span
                    className={
                      badge
                        ? 'px-[7px] py-px rounded-full bg-[#f5c451] text-[#0c0d12] text-xs font-semibold tabular-nums'
                        : 'font-semibold tabular-nums opacity-70'
                    }
                  >
                    {t.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </header>

      <div
        ref={panelRef}
        id={`${tabBaseId}-panel`}
        role="tabpanel"
        aria-labelledby={`${tabBaseId}-tab-${tab}`}
        tabIndex={-1}
        className={`relative focus:outline-none ${tab === 'browse' ? 'mt-3.5 sm:mt-[26px]' : 'mt-[22px] sm:mt-7'}`}
      >
        {tab === 'browse' && (
          <BrowseTitles browse={browse} isAdmin={isAdmin} ratingSource={ratingSource} onOpen={openTitle} onRequest={openAsk} />
        )}

        {tab === 'mine' && (
          <MyRequests
            open={myOpen}
            added={myAdded}
            declined={myDeclined}
            actions={actions}
            isAdmin={isAdmin}
            skipsApproval={isAdmin || user.auto_approve_requests === true}
            onOpen={openTitle}
            onAskAgain={(req) => openAsk(asDiscoverItem(req))}
            onBrowse={() => setTab('browse')}
          />
        )}

        {tab === 'approve' &&
          (!queue.page ? (
            queue.failed ? (
              <LoadError title="Requests couldn’t be loaded" onRetry={queue.reload} />
            ) : (
              <RowsSkeleton />
            )
          ) : (
            <div className="max-w-[956px]">
              {waiting.length + needRetry.length === 0 && <ListEmpty>Nothing is waiting for you.</ListEmpty>}
              {waiting.length > 0 && (
                <RequestQueue label="To approve" surface="page" requests={waiting} actions={approveActions} onOpen={openTitle} />
              )}
              {needRetry.length > 0 && (
                <section className={waiting.length > 0 ? 'mt-7' : ''}>
                  <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink mb-0.5">Need another try</h2>
                  <RequestQueue
                    label="Need another try"
                    surface="page"
                    requests={needRetry}
                    actions={approveActions}
                    onOpen={openTitle}
                  />
                </section>
              )}
              {(queue.failed || moreToAnswer) && <ShowMore list={queue} />}
              <p className="mt-6 text-sm text-ink-secondary">
                <button type="button" onClick={onOpenConsole} className={TEXT_BUTTON}>
                  See every request in the Console
                </button>
              </p>
            </div>
          ))}
      </div>

      {asking && (
        <RequestConfirmDialog
          item={asking}
          typeLabel={mediaTypeLabel(asking.media_type, asking.is_anime)}
          needsApproval={!isAdmin && !user.auto_approve_requests}
          submitting={submitting}
          error={askError}
          onClose={() => {
            if (!submitting) setAsking(null);
          }}
          onSubmit={() => void submit()}
        />
      )}

      <div role="status" className="contents">
        {notice && (
          <div className="lune-glass lune-popover fixed z-50 left-1/2 -translate-x-1/2 bottom-[calc(5.75rem+env(safe-area-inset-bottom))] md:bottom-6 flex items-center gap-3 min-h-12 py-1.5 pl-5 pr-1.5 rounded-[24px] w-max max-w-[calc(100vw-2rem)]">
            <span className={`text-sm text-ink ${notice.showMine && tab !== 'mine' ? '' : 'pr-3.5'}`}>{notice.text}</span>
            {notice.showMine && tab !== 'mine' && (
              <button
                type="button"
                onClick={() => {
                  setNotice(null);
                  setTab('mine');
                }}
                className={`${TONAL_BUTTON} !h-9`}
              >
                See yours
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
