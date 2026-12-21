import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useDialogFocus } from '../../lib/useDialogFocus';
import { ConfirmDialog } from '../ConfirmDialog';

export interface FormDialogProps {
  open: boolean;
  title: string;
  description?: string;
  /** True when the user has typed or changed unsaved input; guards accidental close. */
  dirty?: boolean;
  /** Disable close while a submission is in flight. */
  busy?: boolean;
  initialFocusRef?: RefObject<HTMLElement | null>;
  returnFocusRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
  /** Called if the user confirms discarding unsaved edits (falls back to `onClose`). */
  onDiscard?: () => void;
  /** Width class override (default `max-w-xl`). */
  maxWidthClass?: string;
  /** Optional overrides for the unsaved-changes / close-confirmation dialog. */
  discardTitle?: string;
  discardDescription?: string;
  discardConfirmLabel?: string;
  discardCancelLabel?: string;
  children: ReactNode | ((controls: { requestClose: () => void }) => ReactNode);
}

/**
 * Shared modal dialog for Console "Add ..." forms.
 * - Traps keyboard focus and restores it to the Add button on close via `useDialogFocus`.
 * - Prompts before discarding when `dirty` is true so typed input is never silently lost.
 * - Renders as a bottom sheet on phones and a centred panel on sm+.
 */
export function FormDialog({
  open,
  title,
  description,
  dirty = false,
  busy = false,
  initialFocusRef,
  returnFocusRef,
  onClose,
  onDiscard,
  maxWidthClass = 'max-w-xl',
  discardTitle = 'Discard your changes?',
  discardDescription = 'You have unsaved entries in this form. Closing it now will clear what you typed.',
  discardConfirmLabel = 'Discard',
  discardCancelLabel = 'Keep editing',
  children,
}: FormDialogProps) {
  const titleId = useId();
  const descId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  useEffect(() => {
    if (!open) setConfirmDiscard(false);
  }, [open]);

  function requestClose() {
    if (busy) return;
    if (dirty) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  }

  useDialogFocus(panelRef, {
    open,
    onClose: requestClose,
    initialFocusRef,
    returnFocusRef,
    closeOnEscape: !busy && !confirmDiscard,
  });

  if (!open) return null;

  return (
    <>
      {createPortal(
        <div
          data-console
          className="fixed inset-0 z-[60] bg-scrim/70 backdrop-blur-md flex items-end sm:items-center justify-center sm:p-4"
          onClick={requestClose}
        >
          <div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            aria-describedby={description ? descId : undefined}
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
            className={`w-full ${maxWidthClass} max-h-[90dvh] flex flex-col rounded-t-[28px] sm:rounded-[28px] bg-surface border border-tone/12 shadow-2xl overflow-hidden focus:outline-none`}
          >
            <div className="flex items-start justify-between gap-4 px-5 sm:px-6 pt-5 pb-4 border-b border-tone/[0.08] shrink-0">
              <div className="min-w-0">
                <h2 id={titleId} className="text-[18px] font-semibold tracking-[-0.02em] text-ink">
                  {title}
                </h2>
                {description && (
                  <p id={descId} className="text-sm text-ink-secondary mt-1 leading-relaxed">
                    {description}
                  </p>
                )}
              </div>
              <button
                type="button"
                disabled={busy}
                aria-label={`Close ${title.toLowerCase()}`}
                onClick={requestClose}
                className="inline-flex items-center justify-center w-11 h-11 -mr-2 -mt-1.5 rounded-full text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 shrink-0"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <div className="overflow-y-auto px-5 sm:px-6 py-5">
              {typeof children === 'function' ? children({ requestClose }) : children}
            </div>
          </div>
        </div>,
        document.body,
      )}

      <ConfirmDialog
        open={confirmDiscard}
        title={discardTitle}
        description={discardDescription}
        tone="danger"
        confirmLabel={discardConfirmLabel}
        cancelLabel={discardCancelLabel}
        onConfirm={() => {
          setConfirmDiscard(false);
          if (onDiscard) onDiscard();
          else onClose();
        }}
        onClose={() => setConfirmDiscard(false)}
      />
    </>
  );
}
