import { startTransition, useCallback, useEffect, useRef, useState } from 'react';

/** How long a join waits for the one before it before going ahead anyway. */
const EARLIER_JOIN_WAIT_MS = 5_000;

/** Resolves with `earlier`, or after a while without it. */
function settledOrLate(earlier: Promise<void>): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, EARLIER_JOIN_WAIT_MS);
    void earlier.then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/**
 * Which Watch Together room this client is in, and the rule that leaving the player leaves the room.
 *
 * Page changes are transitions, so the old page can still render and run effects after a navigation
 * has begun. Entering a room and opening the player therefore have to commit together: a session that
 * lands first is seen on the old page, which looks exactly like someone who has left the player. The
 * raw state setter is not exposed so that no way into a room can skip this.
 *
 * Joining takes a request, and the person can choose something else before it answers. The server
 * keeps each sign-in in one room, the last it handled, so joins are sent one at a time, and an answer
 * that is no longer wanted leaves its room instead of opening it.
 */
export function useTogetherMembership<S extends { leave(): Promise<void> }>(viewKind: string) {
  const [together, setTogether] = useState<S | null>(null);
  /** The current membership; null as soon as leaving starts, before the state has caught up. */
  const togetherRef = useRef(together);
  togetherRef.current = together;
  const viewKindRef = useRef(viewKind);
  viewKindRef.current = viewKind;

  /** Goes up with every choice of what to watch; an answer to an older choice is out of date. */
  const choiceRef = useRef(0);
  /** The latest choice whose join has been sent to the server. */
  const lastSentRef = useRef(0);
  const joinQueueRef = useRef<Promise<void>>(Promise.resolve());
  const enteringRef = useRef(false);

  /**
   * Joins (or opens) a room. `openPlayer` is the navigation that goes with it, if the caller isn't
   * there yet. False when the person chose something else before the answer came.
   */
  const joinTogether = useCallback(async (request: () => Promise<S>, openPlayer?: (session: S) => void) => {
    const choice = ++choiceRef.current;
    const earlier = joinQueueRef.current;
    let done = () => {};
    joinQueueRef.current = new Promise((resolve) => {
      done = resolve;
    });
    try {
      await settledOrLate(earlier);
      if (choiceRef.current !== choice) return false;
      lastSentRef.current = choice;
      const session = await request();
      if (choiceRef.current !== choice) {
        // A later join already sent has moved this sign-in out of the room.
        if (lastSentRef.current === choice) await session.leave();
        return false;
      }
      startTransition(() => {
        setTogether(session);
        enteringRef.current = true;
        try {
          openPlayer?.(session);
        } finally {
          enteringRef.current = false;
        }
      });
      return true;
    } finally {
      done();
    }
  }, []);

  /** The person started something on their own (or signed out): a join still on its way must not take over. */
  const dropPendingJoins = useCallback(() => {
    if (!enteringRef.current) choiceRef.current += 1;
  }, []);

  /**
   * Picks a membership up again after the player was reloaded. Ignored if a room was joined in the
   * meantime; if they left the player instead, that leaves the room as it always does.
   */
  const resumeTogether = useCallback(async (request: () => Promise<S | null>) => {
    const choice = choiceRef.current;
    const lastSent = lastSentRef.current;
    const session = await request();
    if (!session || lastSentRef.current !== lastSent) return;
    if (choiceRef.current !== choice || viewKindRef.current !== 'watch') {
      await session.leave();
      return;
    }
    setTogether((prev) => prev ?? session);
  }, []);

  /** Forgets a membership the server has already ended; one entered since then stays. */
  const clearTogether = useCallback((ended: S) => setTogether((prev) => (prev === ended ? null : prev)), []);

  const leaveTogether = useCallback(async () => {
    const cur = togetherRef.current;
    if (!cur) return;
    togetherRef.current = null;
    clearTogether(cur);
    await cur.leave();
  }, [clearTogether]);

  // Leaving the player leaves the room. The Watch Together page is where a join by code or link
  // starts, so it only counts as leaving when it is reached from the player (Back).
  const prevViewKindRef = useRef(viewKind);
  useEffect(() => {
    const prevViewKind = prevViewKindRef.current;
    prevViewKindRef.current = viewKind;
    if (!together || viewKind === 'watch') return;
    if (viewKind === 'together' && prevViewKind !== 'watch') return;
    void leaveTogether();
  }, [together, viewKind, leaveTogether]);

  return { together, togetherRef, joinTogether, dropPendingJoins, resumeTogether, clearTogether, leaveTogether };
}
