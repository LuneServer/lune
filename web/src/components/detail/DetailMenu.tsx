import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { MoreHorizontal } from 'lucide-react';
import { computePopoverPosition } from '../../lib/popoverPosition';
import { registerMenuTrigger, useDialogFocus } from '../../lib/useDialogFocus';
import { GLASS_ROUND } from './DetailHero';

const PHONE_QUERY = '(max-width: 639.98px)';

function useIsPhone(): boolean {
  const [phone, setPhone] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia(PHONE_QUERY).matches : false,
  );
  useEffect(() => {
    const mq = window.matchMedia(PHONE_QUERY);
    const update = () => setPhone(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  return phone;
}

/**
 * The "…" menu on a title page and the Sort / Filters sheets on library views. Portaled to
 * `document.body` above the shell navigation so phone sheets are never covered by the tab bar,
 * and measured against the viewport on wider screens so menus never clip off the left, right,
 * top, or bottom edge. Closes on outside click and Escape (returning focus to the trigger).
 */
export function DetailMenu({
  open,
  onOpenChange,
  busy = false,
  label = 'More',
  icon = <MoreHorizontal className="w-5 h-5" aria-hidden="true" />,
  popup = 'menu',
  className = '',
  trigger,
  triggerClassName = '',
  align = 'start',
  panelClassName = 'sm:w-64',
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Marks the button busy while an admin action runs. */
  busy?: boolean;
  /** Accessible name and tooltip of the round button. */
  label?: string;
  icon?: ReactNode;
  /** `menu` for a list of actions, `dialog` for a small form (audio & subtitles, filters). */
  popup?: 'menu' | 'dialog';
  /** Classes for the wrapper (order / placement in the action row). */
  className?: string;
  /** Visible button content for a labelled trigger (Sort, Filters); the round icon button otherwise. */
  trigger?: ReactNode;
  /** Button classes for a labelled trigger. */
  triggerClassName?: string;
  /** Preferred edge of the button to align with on wider screens (flips if it wouldn't fit). */
  align?: 'start' | 'end';
  /** Popover width on wider screens. */
  panelClassName?: string;
  children: ReactNode;
}) {
  const backdropRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const isPhone = useIsPhone();
  const [popoverStyle, setPopoverStyle] = useState<CSSProperties | null>(null);

  // On phones, the bottom sheet behaves as a modal dialog over a backdrop (traps Tab & locks scroll).
  useDialogFocus(menuRef, {
    open: open && isPhone,
    onClose: () => onOpenChangeRef.current(false),
    returnFocusRef: buttonRef,
  });

  useLayoutEffect(() => {
    if (!open || !menuRef.current) return;
    registerMenuTrigger(menuRef.current, buttonRef.current);
    if (isPhone) {
      setPopoverStyle(null);
      return;
    }

    const update = () => {
      if (!buttonRef.current || !menuRef.current) return;
      const r = buttonRef.current.getBoundingClientRect();
      const w = menuRef.current.offsetWidth || 256;
      const h = menuRef.current.scrollHeight || 240;
      const pos = computePopoverPosition({
        anchor: { top: r.top, bottom: r.bottom, left: r.left, right: r.right },
        panelWidth: w,
        panelHeight: h,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        align,
      });
      setPopoverStyle({
        position: 'fixed',
        left: pos.left,
        ...(pos.top !== undefined ? { top: pos.top } : {}),
        ...(pos.bottom !== undefined ? { bottom: pos.bottom } : {}),
        maxHeight: pos.maxHeight,
        maxWidth: pos.maxWidth,
      });
    };

    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    ro?.observe(menuRef.current);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
      ro?.disconnect();
    };
  }, [open, isPhone, align]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      // Let the mobile backdrop dismiss on click so the tap is absorbed and never clicks through.
      if (backdropRef.current?.contains(target)) return;
      if (buttonRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      onOpenChangeRef.current(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isPhone && e.key === 'Escape') {
        e.preventDefault();
        onOpenChangeRef.current(false);
        buttonRef.current?.focus();
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, isPhone]);

  return (
    <div className={`relative ${className}`}>
      <button
        ref={buttonRef}
        type="button"
        aria-label={trigger ? undefined : label}
        title={trigger ? undefined : label}
        aria-haspopup={popup}
        aria-expanded={open}
        aria-busy={busy || undefined}
        onClick={() => onOpenChange(!open)}
        className={trigger ? triggerClassName : `${GLASS_ROUND} ${open ? 'bg-white/20' : ''}`}
      >
        {trigger ?? icon}
      </button>
      {open &&
        createPortal(
          <>
            {isPhone && (
              <div
                ref={backdropRef}
                aria-hidden="true"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenChange(false);
                }}
                className="fixed inset-0 z-[60] bg-black/45"
              />
            )}
            <div
              ref={menuRef}
              role={isPhone ? 'dialog' : popup}
              aria-modal={isPhone ? 'true' : undefined}
              aria-label={isPhone || popup === 'dialog' ? label : undefined}
              style={isPhone ? undefined : (popoverStyle ?? { position: 'fixed', visibility: 'hidden' })}
              className={`lune-glass lune-popover z-[60] rounded-[22px] p-1.5 overflow-y-auto overscroll-contain focus:outline-none ${
                isPhone
                  ? 'fixed inset-x-3 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] max-h-[min(78dvh,calc(100dvh-4.5rem))]'
                  : panelClassName
              }`}
            >
              {children}
            </div>
          </>,
          document.body,
        )}
    </div>
  );
}

export function MenuItem({
  icon,
  children,
  onSelect,
  disabled,
  trailing,
  tone = 'default',
}: {
  icon: ReactNode;
  children: ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  trailing?: ReactNode;
  tone?: 'default' | 'quiet';
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onSelect}
      className={`w-full flex items-center gap-3 h-11 sm:h-9 px-3 rounded-[14px] text-[15px] sm:text-sm font-medium text-left hover:bg-tone/10 focus-visible:bg-tone/10 focus-visible:outline-none disabled:opacity-50 transition-colors cursor-pointer ${
        tone === 'quiet' ? 'text-ink-secondary hover:text-ink' : 'text-ink'
      }`}
    >
      {icon != null && (
        <span className="w-4 h-4 grid place-items-center shrink-0 text-ink-secondary [&>svg]:w-4 [&>svg]:h-4" aria-hidden="true">
          {icon}
        </span>
      )}
      <span className="flex-1 min-w-0 truncate">{children}</span>
      {trailing && <span className="text-xs tabular-nums text-ink-muted">{trailing}</span>}
    </button>
  );
}

export function MenuGroup({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="py-0.5 first:pt-0 last:pb-0 border-t border-tone/10 first:border-t-0">
      {label && (
        <div className="px-3 pt-1.5 pb-0.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-muted">{label}</div>
      )}
      {children}
    </div>
  );
}
