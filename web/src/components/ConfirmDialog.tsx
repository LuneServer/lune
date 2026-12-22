import { useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, X } from 'lucide-react';
import { useDialogFocus } from '../lib/useDialogFocus';

interface Props {
  open: boolean;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary';
  busy?: boolean;
  busyLabel?: string;
  error?: string;
  onConfirm: () => void;
  onClose: () => void;
  /** The cancel button, when it does something other than close (Escape and a click outside still close). */
  onCancel?: () => void;
}

/**
 * Reusable accessible confirmation dialog. Portaled above all page layers with trapped keyboard
 * focus, Escape dismissal, and focus restoration. Destructive actions focus Cancel by default so
 * pressing Enter never triggers an accidental deletion. While busy the buttons are only marked
 * disabled, so focus stays on the one pressed and is still there if the action fails.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  tone = 'primary',
  busy = false,
  busyLabel,
  error,
  onConfirm,
  onClose,
  onCancel = onClose,
}: Props) {
  const titleId = useId();
  const descId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  useDialogFocus(panelRef, {
    open,
    onClose,
    closeOnEscape: !busy,
    initialFocusRef: tone === 'danger' ? cancelRef : confirmRef,
  });

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[70] bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-6 overscroll-contain"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        onClick={(e) => e.stopPropagation()}
        className="relative w-full sm:max-w-md rounded-t-[24px] sm:rounded-[24px] bg-surface border-t sm:border border-tone/12 shadow-[0_28px_60px_-18px_rgba(0,0,0,0.6)] p-5 sm:p-6 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pb-6 space-y-4 focus:outline-none"
      >
        <div className="flex items-start justify-between gap-3">
          <h2 id={titleId} className="text-lg font-semibold tracking-[-0.02em] text-ink pr-2">
            {title}
          </h2>
          <button
            type="button"
            aria-disabled={busy || undefined}
            onClick={busy ? undefined : onClose}
            aria-label="Close"
            className="w-11 h-11 -mr-2 -mt-2 shrink-0 rounded-full grid place-items-center text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer aria-disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div id={descId} className="text-sm text-ink-secondary leading-relaxed space-y-2">
          {description}
        </div>

        {error && (
          <div role="alert" className="rounded-xl bg-danger/10 border border-danger/25 px-3.5 py-2.5 text-sm text-danger">
            {error}
          </div>
        )}

        <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2 pt-1">
          <button
            ref={cancelRef}
            type="button"
            aria-disabled={busy || undefined}
            onClick={busy ? undefined : onCancel}
            className="h-11 rounded-full px-5 text-sm font-medium text-ink-secondary hover:text-ink hover:bg-tone/10 transition-colors cursor-pointer aria-disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
          >
            {cancelLabel}
          </button>
          <button
            ref={confirmRef}
            type="button"
            aria-disabled={busy || undefined}
            onClick={busy ? undefined : onConfirm}
            className={`inline-flex items-center justify-center gap-2 h-11 rounded-full px-5 text-sm font-semibold transition-colors cursor-pointer aria-disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
              tone === 'danger'
                ? 'bg-danger hover:bg-danger/90 text-on-danger'
                : 'bg-accent hover:bg-accent-hover text-on-accent'
            }`}
          >
            {busy && <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />}
            {busy && busyLabel ? busyLabel : confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
