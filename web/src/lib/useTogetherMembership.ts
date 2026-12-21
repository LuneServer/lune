import { startTransition, useCallback, useEffect, useRef, useState } from 'react';

/**
 * Which Watch Together room this client is in, and the rule that leaving the player leaves the room.
 *
 * Page changes are transitions, so the old page can still render and run effects after a navigation
 * has begun. Entering a room and opening the player therefore have to commit together: a session that
 * lands first is seen on the old page, which looks exactly like someone who has left the player. The
 * raw state setter is not exposed so that no way into a room can skip this.
 */
export function useTogetherMembership<S extends { leave(): Promise<void> }>(viewKind: string) {
  const [together, setTogether] = useState<S | null>(null);
  /** The current membership; null as soon as leaving starts, before the state has caught up. */
  const togetherRef = useRef(together);
  togetherRef.current = together;

  /** Enters a room. `openPlayer` is the navigation that goes with it, if the caller isn't there yet. */
  const enterTogether = useCallback((session: S, openPlayer?: () => void) => {
    startTransition(() => {
      setTogether(session);
      openPlayer?.();
    });
  }, []);

  /** Picks a membership up again after a reload, unless a room was entered in the meantime. */
  const resumeTogether = useCallback((session: S) => {
    setTogether((prev) => prev ?? session);
  }, []);

  /** Forgets a membership the server has already ended. */
  const clearTogether = useCallback(() => setTogether(null), []);

  const leaveTogether = useCallback(async () => {
    const cur = togetherRef.current;
    togetherRef.current = null;
    setTogether(null);
    if (cur) await cur.leave();
  }, []);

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

  return { together, togetherRef, enterTogether, resumeTogether, clearTogether, leaveTogether };
}
