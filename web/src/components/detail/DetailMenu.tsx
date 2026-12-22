import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Check, MoreHorizontal } from 'lucide-react';
import { computePopoverPosition } from '../../lib/popoverPosition';
import { nextMenuIndex, typeaheadIndex } from '../../lib/menuKeys';
import { getFocusableElements, registerMenuTrigger, useDialogFocus } from '../../lib/useDialogFocus';
import { GLASS_ROUND } from './DetailHero';

const PHONE_QUERY = '(max-width: 639.98px)';

export function useIsPhone(): boolean {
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
 *
 * Because the panel sits at the end of `document.body`, focus is moved by hand: opening focuses the
 * first item (or the checked one), arrows / Home / End / letters move through a `menu`, and Tabbing
 * past either end closes the panel and carries on from the button. On phones the sheet is a modal
 * dialog, with the menu inside it.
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
  solid = false,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Marks the button busy while an admin action runs. */
  busy?: boolean;
  /** Accessible name of the panel, and the name and tooltip of the round button. */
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
  /** No see-through panel: for a longer form over posters, which would show between its controls. */
  solid?: boolean;
  children: ReactNode;
}) {
  const backdropRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const isPhone = useIsPhone();
  const [popoverStyle, setPopoverStyle] = useState<CSSProperties | null>(null);
  const focusInsideRef = useRef(false);
  const openAtEndRef = useRef(false);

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

  // The popover is hidden, and so can't take focus, until it has been measured.
  const placed = isPhone || popoverStyle !== null;
  useLayoutEffect(() => {
    const panel = menuRef.current;
    if (!open || !placed || !panel || focusInsideRef.current) return;
    const items = getFocusableElements(panel);
    const target =
      panel.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]') ??
      (openAtEndRef.current ? items[items.length - 1] : items[0]) ??
      panel;
    openAtEndRef.current = false;
    target.focus({ preventScroll: true });
  }, [open, placed]);

  // An item that removes itself ("Clear all filters") would drop focus to the page: keep it here.
  useLayoutEffect(() => {
    if (open && focusInsideRef.current && document.activeElement === document.body) {
      menuRef.current?.focus({ preventScroll: true });
    }
  });

  // Closing with focus still inside hands it back to the button, before any dialog the item opened
  // records where to return to.
  useLayoutEffect(() => {
    if (!open) return;
    const button = buttonRef.current;
    return () => {
      const hadFocus = focusInsideRef.current;
      focusInsideRef.current = false;
      if (hadFocus && (!document.activeElement || document.activeElement === document.body)) {
        button?.focus({ preventScroll: true });
      }
    };
  }, [open]);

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
    // Focus moving elsewhere (a dialog, a screen reader's own navigation) dismisses the popover.
    const onFocusIn = (e: FocusEvent) => {
      const target = e.target as Node | null;
      if (isPhone || buttonRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      onOpenChangeRef.current(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, isPhone]);

  const onButtonKeyDown = (e: ReactKeyboardEvent) => {
    if (open) {
      const panel = menuRef.current;
      const enters = e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey);
      if (!panel || !enters) return;
      e.preventDefault();
      (getFocusableElements(panel)[0] ?? panel).focus();
    } else if (popup === 'menu' && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      openAtEndRef.current = e.key === 'ArrowUp';
      onOpenChange(true);
    }
  };

  const onPanelKeyDown = (e: ReactKeyboardEvent) => {
    const panel = menuRef.current;
    if (!panel) return;
    if (e.key === 'Tab') {
      if (isPhone) return; // the sheet traps Tab itself
      const items = getFocusableElements(panel);
      const active = document.activeElement;
      const leaving =
        popup === 'menu' ||
        items.length === 0 ||
        (e.shiftKey ? active === items[0] || active === panel : active === items[items.length - 1]);
      if (!leaving) return;
      // Forwards, the browser's own Tab then continues from the button to whatever follows it.
      if (e.shiftKey) e.preventDefault();
      buttonRef.current?.focus();
      onOpenChange(false);
      return;
    }
    if (popup !== 'menu' || e.ctrlKey || e.metaKey || e.altKey) return;
    const items = Array.from(panel.querySelectorAll<HTMLElement>('[role^="menuitem"]'));
    const current = items.indexOf(document.activeElement as HTMLElement);
    const next =
      nextMenuIndex(e.key, current, items.length) ??
      (e.key.length === 1 ? typeaheadIndex(e.key, current, items.map((el) => el.textContent ?? '')) : null);
    if (next === null) return;
    e.preventDefault();
    items[next].focus();
  };

  const onPanelBlur = (e: ReactFocusEvent) => {
    if (e.relatedTarget && !menuRef.current?.contains(e.relatedTarget as Node)) focusInsideRef.current = false;
  };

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
        onKeyDown={onButtonKeyDown}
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
              aria-label={label}
              tabIndex={-1}
              onKeyDown={onPanelKeyDown}
              onFocus={() => {
                focusInsideRef.current = true;
              }}
              onBlur={onPanelBlur}
              style={isPhone ? undefined : (popoverStyle ?? { position: 'fixed', visibility: 'hidden' })}
              className={`lune-glass lune-popover z-[60] rounded-[22px] p-1.5 overflow-y-auto overscroll-contain focus:outline-none ${solid ? '!bg-surface' : ''} ${
                isPhone
                  ? 'fixed inset-x-3 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] max-h-[min(78dvh,calc(100dvh-4.5rem))]'
                  : panelClassName
              }`}
            >
              {isPhone && popup === 'menu' ? (
                <div role="menu" aria-label={label}>
                  {children}
                </div>
              ) : (
                children
              )}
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
  checked,
  tone = 'default',
}: {
  icon: ReactNode;
  children: ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  trailing?: ReactNode;
  /** Set on every item of a pick-one list (Sort); the current choice shows a tick. */
  checked?: boolean;
  tone?: 'default' | 'quiet';
}) {
  return (
    <button
      type="button"
      role={checked === undefined ? 'menuitem' : 'menuitemradio'}
      aria-checked={checked}
      // Not `disabled`: an item that goes busy when chosen must not lose keyboard focus.
      aria-disabled={disabled || undefined}
      onClick={disabled ? undefined : onSelect}
      className={`w-full flex items-center gap-3 h-11 sm:h-9 px-3 rounded-[14px] text-[15px] sm:text-sm font-medium text-left hover:bg-tone/10 focus-visible:bg-tone/10 focus-visible:outline-none aria-disabled:opacity-50 transition-colors cursor-pointer ${
        tone === 'quiet' ? 'text-ink-secondary hover:text-ink' : 'text-ink'
      }`}
    >
      {icon != null && (
        <span className="w-4 h-4 grid place-items-center shrink-0 text-ink-secondary [&>svg]:w-4 [&>svg]:h-4" aria-hidden="true">
          {icon}
        </span>
      )}
      <span className="flex-1 min-w-0 truncate">{children}</span>
      {checked && <Check className="w-4 h-4 shrink-0 text-ink" aria-hidden="true" />}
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
