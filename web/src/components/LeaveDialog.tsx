import type { ReactNode } from 'react';
import { ConfirmDialog } from './ConfirmDialog';

/**
 * The question before unsaved work is lost. Staying is the main button and has the focus, so
 * Enter, Escape and a click outside all keep the work; leaving is the quieter choice.
 */
export function LeaveDialog({
  open,
  title = 'Leave without saving?',
  description = 'Your changes will be lost.',
  stayLabel = 'Keep editing',
  leaveLabel = 'Leave',
  onStay,
  onLeave,
}: {
  open: boolean;
  title?: string;
  description?: ReactNode;
  stayLabel?: string;
  leaveLabel?: string;
  onStay: () => void;
  onLeave: () => void;
}) {
  return (
    <ConfirmDialog
      open={open}
      title={title}
      description={description}
      confirmLabel={stayLabel}
      cancelLabel={leaveLabel}
      onConfirm={onStay}
      onClose={onStay}
      onCancel={onLeave}
    />
  );
}
