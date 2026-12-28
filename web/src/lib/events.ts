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
  verifySession?: () => Promise<boolean>;
  resumeThresholdMs?: number;
}): () => void {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined') {
    return () => {};
  }

  const resumeThresholdMs = opts.resumeThresholdMs ?? 5_000;
  let es: EventSource | null = null;
  let hiddenAt: number | null = document.hidden ? Date.now() : null;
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

  const onVisibilityChange = () => {
    if (disposed) return;
    if (document.hidden) {
      hiddenAt = Date.now();
      closeStream();
    } else {
      const wasHiddenFor = hiddenAt !== null ? Date.now() - hiddenAt : 0;
      hiddenAt = null;
      if (wasHiddenFor >= resumeThresholdMs && opts.verifySession) {
        void opts.verifySession().then((ok) => {
          if (!ok || disposed || document.hidden) return;
          openStream();
          opts.onVisibilityResume?.();
        });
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
    document.removeEventListener('visibilitychange', onVisibilityChange);
    closeStream();
  };
}
