import { useEffect, useRef, useState, type ReactNode } from 'react';
import { guardLeave } from '../../lib/leaveGuard';
import { useWarnBeforeUnload } from '../../lib/useWarnBeforeUnload';
import { ConfirmDialog } from '../ConfirmDialog';

export interface DiscardGuardOptions {
  /** Clears the form once they choose to discard, before whatever comes next. */
  onDiscard?: () => void;
  /** While a save is under way, nothing leaves the page. */
  busy?: boolean;
  title?: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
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
    title = 'Discard your changes?',
    description = 'You have changes that aren’t saved. Going on will clear them.',
    confirmLabel = 'Discard',
    cancelLabel = 'Keep editing',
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
      <ConfirmDialog
        open={pending !== null}
        title={title}
        description={description}
        tone="danger"
        confirmLabel={confirmLabel}
        cancelLabel={cancelLabel}
        onConfirm={() => {
          setPending(null);
          onDiscard?.();
          pending?.action();
        }}
        onClose={() => {
          setPending(null);
          pending?.stay?.();
        }}
      />
    ),
  };
}
