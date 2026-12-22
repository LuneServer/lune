import { useEffect, useRef, useState, type ReactNode } from 'react';
import { guardLeave } from '../../lib/leaveGuard';
import { useWarnBeforeUnload } from '../../lib/useWarnBeforeUnload';
import { LeaveDialog } from '../LeaveDialog';

export interface DiscardGuardOptions {
  /** Clears the form once they choose to leave, before whatever comes next. */
  onDiscard?: () => void;
  /** While a save is under way, nothing leaves the page. */
  busy?: boolean;
  title?: string;
  description?: string;
  leaveLabel?: string;
  stayLabel?: string;
}

/**
 * Asks before unsaved changes are lost. `guard(action)` runs the action at once, or, while `dirty`,
 * only after asking; everything that leaves the page (the menu, search, the browser's Back button)
 * asks the same question. Render `dialog` anywhere in the page.
 */
export function useDiscardGuard(
  dirty: boolean,
  {
    onDiscard,
    busy = false,
    title,
    description,
    leaveLabel,
    stayLabel,
  }: DiscardGuardOptions = {},
): { guard: (action: () => void) => void; asking: boolean; dialog: ReactNode } {
  const [pending, setPending] = useState<{ action: () => void; stay?: () => void } | null>(null);
  const busyRef = useRef(busy);
  busyRef.current = busy;

  useWarnBeforeUnload(dirty);
  useEffect(() => {
    if (!dirty) return;
    const stop = guardLeave((leave, stay) => {
      if (busyRef.current) stay();
      else setPending({ action: leave, stay });
    });
    return () => {
      stop();
      // Saved or closed meanwhile: there is nothing left to ask about.
      setPending(null);
    };
  }, [dirty]);

  return {
    guard: (action) => {
      if (dirty) setPending({ action });
      else action();
    },
    asking: pending !== null,
    dialog: (
      <LeaveDialog
        open={pending !== null}
        title={title}
        description={description}
        leaveLabel={leaveLabel}
        stayLabel={stayLabel}
        onLeave={() => {
          setPending(null);
          onDiscard?.();
          pending?.action();
        }}
        onStay={() => {
          setPending(null);
          pending?.stay?.();
        }}
      />
    ),
  };
}
