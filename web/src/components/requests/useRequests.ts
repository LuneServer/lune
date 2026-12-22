import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, type MediaRequest } from '../../lib/api';
import { formatServerError } from '../../lib/errorMessage';
import { readRequests } from '../../lib/requestPages';
import { serviceName, type RequestGroup, type RequestPage } from '../../lib/requestStatus';

/** The server's words when it answered, ours when it couldn't be reached. */
export function requestErrorText(err: unknown, fallback: string): string {
  return err instanceof ApiError ? formatServerError(err, fallback) : fallback;
}

export interface RequestList {
  /** null until the first answer; earlier rows stay while a reload runs. */
  page: RequestPage | null;
  loading: boolean;
  failed: boolean;
  reload: () => void;
  showMore: () => void;
  /** Swaps in a request an action changed, or takes it out (null). */
  apply: (id: string, next: MediaRequest | null) => void;
}

/**
 * One list of requests, loaded `step` at a time. "Show more" reads from the top again rather than the
 * next page: approving or deleting shifts the rows, and a page counted from the old position would
 * skip some. Each group's rows are kept, so going back to a
 * filter shows them at once while it reloads.
 */
export function useRequestList({
  scope,
  group,
  step,
  enabled = true,
  store,
  onLoaded,
}: {
  scope: 'mine' | 'all';
  group?: RequestGroup;
  step: number;
  enabled?: boolean;
  /** Where loaded rows are kept: pass a longer-lived map to keep them when the page is left. */
  store: Map<string, RequestPage>;
  onLoaded?: (page: RequestPage) => void;
}): RequestList {
  const key = `${scope}:${group ?? 'all'}`;
  const [, redraw] = useState(0);
  const [status, setStatus] = useState<{ key: string; loading: boolean; failed: boolean }>({ key, loading: enabled, failed: false });
  const controller = useRef<AbortController | null>(null);
  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;

  const load = useCallback(
    async (target: number) => {
      controller.current?.abort();
      const ctl = new AbortController();
      controller.current = ctl;
      setStatus({ key, loading: true, failed: false });
      try {
        const page = await readRequests((at) => api.listRequests({ scope, group, ...at }, ctl.signal), target);
        if (ctl.signal.aborted) return;
        store.set(key, page);
        onLoadedRef.current?.(page);
        setStatus({ key, loading: false, failed: false });
      } catch {
        if (!ctl.signal.aborted) setStatus({ key, loading: false, failed: true });
      } finally {
        if (controller.current === ctl) controller.current = null;
      }
    },
    [key, scope, group, store],
  );

  const shown = useCallback(() => Math.max(step, store.get(key)?.requests.length ?? 0), [key, step, store]);
  const reload = useCallback(() => void load(shown()), [load, shown]);

  useEffect(() => {
    if (!enabled) return;
    void load(shown());
    return () => controller.current?.abort();
  }, [enabled, load, shown]);

  const apply = useCallback(
    (id: string, next: MediaRequest | null) => {
      const page = store.get(key);
      if (page) {
        store.set(key, {
          ...page,
          requests: next ? page.requests.map((r) => (r.id === id ? next : r)) : page.requests.filter((r) => r.id !== id),
        });
        redraw((n) => n + 1);
      }
      // An answer already on its way was read before this change.
      if (controller.current) void load(shown());
    },
    [key, load, shown, store],
  );

  return {
    page: store.get(key) ?? null,
    loading: status.key === key ? status.loading : true,
    failed: status.key === key && status.failed,
    reload,
    showMore: useCallback(() => void load(shown() + step), [load, shown, step]),
    apply,
  };
}

const SENDING_POLL_MS = 3000;

/**
 * Reads a list again while something in it is being sent, so the row says how that ended. Not during
 * this page's own actions: their answer belongs in the row, which a reload could take away first.
 */
export function useFollowSending(list: RequestList, actions: RequestActions): void {
  const sending = list.page?.requests.some((r) => r.sending) === true;
  const wait = !sending || list.loading || list.failed || Object.keys(actions.busy).length > 0;
  const { reload } = list;
  useEffect(() => {
    if (wait) return;
    const timer = window.setTimeout(reload, SENDING_POLL_MS);
    return () => window.clearTimeout(timer);
  }, [wait, reload]);
}

export type RequestAction = 'approve' | 'retry' | 'decline' | 'delete';

export interface RequestActions {
  busy: Record<string, RequestAction>;
  errors: Record<string, string>;
  /** Approves a request, or sends an approved or failed one (again). */
  approve: (req: MediaRequest) => Promise<boolean>;
  /** Tries the person's own failed request again, when their requests skip approval. */
  retry: (req: MediaRequest) => Promise<boolean>;
  decline: (req: MediaRequest, note: string) => Promise<boolean>;
  remove: (req: MediaRequest) => Promise<boolean>;
}

/**
 * Approve, decline and delete, with progress and errors kept per request. `onBehind` runs when a
 * request turns out to have been answered elsewhere, so the lists can catch up.
 */
export function useRequestActions(
  onChanged: (before: MediaRequest, after: MediaRequest | null) => void,
  onBehind: () => void,
): RequestActions {
  const [busy, setBusy] = useState<Record<string, RequestAction>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const running = useRef(new Set<string>());
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const onBehindRef = useRef(onBehind);
  onBehindRef.current = onBehind;

  const run = useCallback(
    async (
      req: MediaRequest,
      action: RequestAction,
      call: () => Promise<MediaRequest | null>,
      fallback: string,
    ): Promise<boolean> => {
      if (running.current.has(req.id)) return false;
      running.current.add(req.id);
      setBusy((prev) => ({ ...prev, [req.id]: action }));
      setErrors(({ [req.id]: _, ...rest }) => rest);
      try {
        const after = await call();
        onChangedRef.current(req, after);
        if (action === 'approve' && after?.status === 'approved' && req.status === 'approved' && !after.external_id) {
          setErrors((prev) => ({
            ...prev,
            [req.id]: `${serviceName(req)} isn’t connected, so nothing was sent. You can connect it in Request settings.`,
          }));
        }
        if (action === 'retry' && after?.status === 'failed' && !after.sending) {
          setErrors((prev) => ({ ...prev, [req.id]: 'It still couldn’t be sent. You can try again later.' }));
        }
        return true;
      } catch (err) {
        const behind = action === 'delete' && err instanceof ApiError && [403, 404].includes(err.status);
        const text =
          behind && err.status === 403 ? 'This has just been answered, so it can’t be cancelled any more.' : requestErrorText(err, fallback);
        setErrors((prev) => ({ ...prev, [req.id]: text }));
        if (behind) onBehindRef.current();
        return false;
      } finally {
        running.current.delete(req.id);
        setBusy(({ [req.id]: _, ...rest }) => rest);
      }
    },
    [],
  );

  return {
    busy,
    errors,
    approve: useCallback(
      (req) => run(req, 'approve', () => api.adminApproveRequest(req.id), 'That didn’t work. Check your connection and try again.'),
      [run],
    ),
    retry: useCallback(
      (req) =>
        run(
          req,
          'retry',
          () => api.createRequest({ media_type: req.media_type, tmdb_id: req.tmdb_id }),
          'That didn’t work. Check your connection and try again.',
        ),
      [run],
    ),
    decline: useCallback(
      (req, note) =>
        run(
          req,
          'decline',
          () => api.adminDeclineRequest(req.id, note.trim() || undefined),
          'That didn’t work. Check your connection and try again.',
        ),
      [run],
    ),
    remove: useCallback(
      (req) =>
        run(
          req,
          'delete',
          async () => {
            await api.deleteRequest(req.id);
            return null;
          },
          'That didn’t work. Check your connection and try again.',
        ),
      [run],
    ),
  };
}
