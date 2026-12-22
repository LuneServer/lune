import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { closeOnBack } from '../../lib/leaveGuard';
import { useDialogFocus } from '../../lib/useDialogFocus';
import { useEdgeFade } from '../../lib/useEdgeFade';
import { AppLink } from '../AppLink';

/** Phone sheet (below md) that lists places to go: Browse, and the Console's pages. */
export function NavSheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLElement>(null);
  useDialogFocus(panelRef, { onClose });
  useEdgeFade(listRef, title);

  // Turning the phone can bring the sidebar in. The sheet hides then, and must not keep the page locked.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => closeOnBack(() => onCloseRef.current()), []);
  useEffect(() => {
    const wide = window.matchMedia('(min-width: 768px)');
    const close = () => {
      if (wide.matches) onCloseRef.current();
    };
    wide.addEventListener('change', close);
    return () => wide.removeEventListener('change', close);
  }, []);

  return createPortal(
    <div className="md:hidden fixed inset-0 z-[60]">
      <div className="absolute inset-0 bg-black/50" aria-hidden="true" onClick={onClose} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="absolute inset-x-0 bottom-0 max-h-[85dvh] flex flex-col rounded-t-3xl bg-surface border-t border-tone/12 shadow-2xl px-3 pt-3 focus:outline-none"
      >
        <div className="shrink-0 flex items-center justify-between px-3 pb-1">
          <h2 className="text-[17px] font-semibold text-ink">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-11 h-11 -mr-2 grid place-items-center rounded-full text-ink-secondary hover:text-ink cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>
        <nav
          ref={listRef}
          aria-label={title}
          className="lune-edge-fade min-h-0 overflow-y-auto overscroll-contain no-scrollbar -mx-1 px-1"
        >
          <div className="pt-1 pb-[calc(1rem+env(safe-area-inset-bottom))]">{children}</div>
        </nav>
      </div>
    </div>,
    document.body,
  );
}

export function NavSheetRow({
  href,
  onNavigate,
  active,
  icon,
  label,
  trailing,
  compact = false,
}: {
  href: string;
  /** Closes the sheet and goes there. */
  onNavigate: () => void;
  active: boolean;
  icon: ReactNode;
  label: string;
  trailing?: ReactNode;
  /** For the Console's longer list. */
  compact?: boolean;
}) {
  return (
    <AppLink
      href={href}
      onNavigate={onNavigate}
      aria-current={active ? 'page' : undefined}
      className={`flex items-center gap-3.5 ${compact ? 'min-h-11' : 'min-h-12'} px-3 py-1.5 rounded-xl text-[15px] leading-5 text-ink transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-tone/55 ${
        active ? 'bg-tone/[0.09] font-semibold' : 'hover:bg-tone/[0.06]'
      }`}
    >
      <span className={`shrink-0 ${active ? 'text-ink' : 'text-ink-secondary'}`}>{icon}</span>
      <span className="min-w-0 line-clamp-2 [overflow-wrap:anywhere]">{label}</span>
      {trailing && <span className="ml-auto shrink-0">{trailing}</span>}
    </AppLink>
  );
}
