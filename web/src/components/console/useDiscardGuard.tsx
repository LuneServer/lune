import { useState, type ReactNode } from 'react';
import { ConfirmDialog } from '../ConfirmDialog';

/**
 * For forms that open in place: `guard(action)` runs the action at once, or, while `dirty`, only
 * after asking. Render `dialog` anywhere in the page.
 */
export function useDiscardGuard(dirty: boolean): { guard: (action: () => void) => void; dialog: ReactNode } {
  const [pending, setPending] = useState<{ action: () => void } | null>(null);

  return {
    guard: (action) => {
      if (dirty) setPending({ action });
      else action();
    },
    dialog: (
      <ConfirmDialog
        open={pending !== null}
        title="Discard your changes?"
        description="You have changes that aren’t saved. Going on will clear them."
        tone="danger"
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        onConfirm={() => {
          setPending(null);
          pending?.action();
        }}
        onClose={() => setPending(null)}
      />
    ),
  };
}
