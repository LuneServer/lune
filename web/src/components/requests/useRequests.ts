import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, type MediaRequest } from '../../lib/api';
import { formatServerError } from '../../lib/errorMessage';
import { serviceName, type RequestGroup, type RequestPage } from '../../lib/requestStatus';

/** The server's words when it answered, ours when it couldn't be reached. */
export function requestErrorText(err: unknown, fallback: string): string {
  return err instanceof ApiError ? formatServerError(err, fallback) : fallback;
}

const MAX_PAGE = 200;

/**
 * Reads the first `target` requests. "Show more" asks for more from the top rather than for the
 * next page: approving or deleting shifts the rows, and a page counted from the old position would
 * skip some.
 */
async function fetchRequests(
  params: { scope: 'mine' | 'all'; group?: RequestGroup },
  target: number,
  signal: AbortSignal,
): Promise<RequestPage> {
  const page: RequestPage = { requests: [], hasMore: true, counts: {} };
  while (page.hasMore && page.requests.length < target) {
    const res = await api.listRequests(
      { ...params, limit: Math.min(MAX_PAGE, target - page.requests.length), offset: page.requests.length },
      signal,
    );
    page.requests.push(...res.requests);
    page.counts = res.counts ?? {};
    page.hasMore = res.has_more === true && res.requests.length > 0;
  }
  return page;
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
 * One list of requests, loaded `step` at a time. Each group's rows are kept, so going back to a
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
        const page = await fetchRequests({ scope, group }, target, ctl.signal);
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

export type RequestAction = 'approve' | 'decline' | 'delete';

export interface RequestActions {
  busy: Record<string, RequestAction>;
  errors: Record<string, string>;
  /** Approves a request, or sends an approved or failed one (again). */
  approve: (req: MediaRequest) => Promise<boolean>;
  decline: (req: MediaRequest, note: string) => Promise<boolean>;
  remove: (req: MediaRequest) => Promise<boolean>;
}

/** Approve, decline and delete, with progress and errors kept per request. */
export function useRequestActions(onChanged: (before: MediaRequest, after: MediaRequest | null) => void): RequestActions {
  const [busy, setBusy] = useState<Record<string, RequestAction>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const running = useRef(new Set<string>());
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;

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
        return true;
      } catch (err) {
        setErrors((prev) => ({ ...prev, [req.id]: requestErrorText(err, fallback) }));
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
