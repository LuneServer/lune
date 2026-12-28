import type { ResumeSessionStatus } from './sessionAuth.ts';

export type ServerEventType =
  | 'library.updated'
  | 'library.created'
  | 'library.deleted'
  | 'user.state_changed'
  | 'together.invites'
  | 'user.notifications';

export interface ServerEvent {
  type: ServerEventType;
  library_id?: string;
  added?: number;
  updated?: number;
  removed?: number;
  reason?: string;
}

const EVENT_TYPES: readonly ServerEventType[] = [
  'library.updated',
  'library.created',
  'library.deleted',
  'user.state_changed',
  'together.invites',
  'user.notifications',
];

const DEFAULT_RETRY_BASE_MS = 5_000;
const DEFAULT_RETRY_MAX_MS = 15_000;

/**
 * Subscribes to the server's live SSE stream (`GET /api/v1/events`) while the
 * page is visible, pausing when hidden and notifying `onVisibilityResume` when
 * returning to a tab that was hidden for at least `resumeThresholdMs`.
 *
 * Returns a cleanup function that tears down the EventSource and listeners.
 */
export function subscribeServerEvents(opts: {
  onEvent: (event: ServerEvent) => void;
  onVisibilityResume?: () => void;
  /** Optional session check run before reconnecting SSE and firing onVisibilityResume after long hides. */
  verifySession?: () => Promise<ResumeSessionStatus>;
  resumeThresholdMs?: number;
  /** Base delay before retrying a transient ('retry') visibility-resume check. */
  retryDelayMs?: number;
}): () => void {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined') {
    return () => {};
  }

  const resumeThresholdMs = opts.resumeThresholdMs ?? 5_000;
  const retryBaseMs = opts.retryDelayMs ?? DEFAULT_RETRY_BASE_MS;
  const retryMaxMs = Math.max(retryBaseMs, DEFAULT_RETRY_MAX_MS);
  let es: EventSource | null = null;
  let hiddenAt: number | null = document.hidden ? Date.now() : null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryAttempt = 0;
  let onlineListening = false;
  let disposed = false;

  const handleMessage = (raw: MessageEvent<string>) => {
    if (disposed) return;
    try {
      const parsed = JSON.parse(raw.data) as ServerEvent;
      if (parsed && typeof parsed.type === 'string') {
        opts.onEvent(parsed);
      }
    } catch {
      // Ignore malformed payloads.
    }
  };

  const closeStream = () => {
    if (!es) return;
    for (const type of EVENT_TYPES) {
      es.removeEventListener(type, handleMessage as EventListener);
    }
    es.close();
    es = null;
  };

  const openStream = () => {
    if (disposed || es || document.hidden) return;
    const source = new EventSource('/api/v1/events', { withCredentials: true });
    for (const type of EVENT_TYPES) {
      source.addEventListener(type, handleMessage as EventListener);
    }
    source.onerror = () => {
      // If the browser permanently closed the stream (e.g. 401/404 on an older server),
      // drop our reference instead of retrying manually.
      if (source.readyState === EventSource.CLOSED) {
        closeStream();
      }
    };
    es = source;
  };

  const onOnline = () => {
    if (disposed || document.hidden) return;
    clearRetry();
    runResumeCheck();
  };

  const clearRetry = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (onlineListening) {
      window.removeEventListener('online', onOnline);
      onlineListening = false;
    }
  };

  const scheduleRetry = () => {
    if (disposed || document.hidden) return;
    clearRetry();
    const delay = Math.min(retryBaseMs * (retryAttempt + 1), retryMaxMs);
    retryAttempt += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (!disposed && !document.hidden) {
        runResumeCheck();
      }
    }, delay);
    window.addEventListener('online', onOnline);
    onlineListening = true;
  };

  const runResumeCheck = () => {
    if (!opts.verifySession || disposed || document.hidden) return;
    void opts.verifySession().then((status) => {
      if (disposed || document.hidden) return;
      if (status === 'ok') {
        clearRetry();
        retryAttempt = 0;
        openStream();
        opts.onVisibilityResume?.();
      } else if (status === 'retry') {
        scheduleRetry();
      }
      // On 'expired', global 401 sign-out tears down the subscription.
    });
  };

  const onVisibilityChange = () => {
    if (disposed) return;
    if (document.hidden) {
      hiddenAt = Date.now();
      clearRetry();
      retryAttempt = 0;
      closeStream();
    } else {
      const wasHiddenFor = hiddenAt !== null ? Date.now() - hiddenAt : 0;
      hiddenAt = null;
      if (wasHiddenFor >= resumeThresholdMs && opts.verifySession) {
        retryAttempt = 0;
        runResumeCheck();
        return;
      }
      openStream();
      if (wasHiddenFor >= resumeThresholdMs) {
        opts.onVisibilityResume?.();
      }
    }
  };

  document.addEventListener('visibilitychange', onVisibilityChange);
  openStream();

  return () => {
    disposed = true;
    clearRetry();
    document.removeEventListener('visibilitychange', onVisibilityChange);
    closeStream();
  };
}
