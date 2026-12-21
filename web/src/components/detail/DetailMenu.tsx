import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { GLASS_ROUND } from './DetailHero';

/**
 * The "…" menu on a title page: everything that isn't Play, Watch Together or Watchlist. A glass
 * popover under the button on wider screens, a bottom sheet on phones. Closes on outside click and
 * Escape (which returns focus to the button).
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
  /** `menu` for a list of actions, `dialog` for a small form (audio & subtitles). */
  popup?: 'menu' | 'dialog';
  /** Classes for the wrapper (order / placement in the action row). */
  className?: string;
  /** Visible button content for a labelled trigger (Sort, Filters); the round icon button otherwise. */
  trigger?: ReactNode;
  /** Button classes for a labelled trigger. */
  triggerClassName?: string;
  /** Which edge of the button the popover lines up with on wider screens. */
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
  // Opens upwards when there isn't room below the button (it sits low in the hero).
  const [place, setPlace] = useState<{ up: boolean; max: number }>({ up: false, max: 480 });

  useLayoutEffect(() => {
    if (!open || !buttonRef.current || !menuRef.current) return;
    const r = buttonRef.current.getBoundingClientRect();
    const h = menuRef.current.scrollHeight;
    const below = window.innerHeight - r.bottom - 12;
    const above = r.top - 12;
    const up = h > below && above > below;
    setPlace({ up, max: Math.max(200, up ? above : below) });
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
      if (e.key === 'Escape') {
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
  }, [open]);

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
      {open && (
        <>
          <div
            ref={backdropRef}
            aria-hidden="true"
            onClick={(e) => {
              e.stopPropagation();
              onOpenChange(false);
            }}
            className="sm:hidden fixed inset-0 z-50 bg-black/40"
          />
          <div
            ref={menuRef}
            role={popup}
            aria-label={popup === 'dialog' ? label : undefined}
            style={{ ['--menu-max' as string]: `${place.max}px` }}
            className={`lune-glass lune-rail fixed inset-x-3 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] z-50 max-h-[70vh] sm:max-h-[var(--menu-max)] sm:absolute sm:inset-x-auto ${align === 'end' ? 'sm:right-0' : 'sm:left-0'} ${panelClassName} rounded-[22px] p-1.5 overflow-y-auto overscroll-contain ${
              place.up ? 'sm:bottom-[calc(100%+10px)]' : 'sm:bottom-auto sm:top-[calc(100%+10px)]'
            }`}
          >
            {children}
          </div>
        </>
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
      className={`w-full flex items-center gap-3 h-11 sm:h-9 px-3 rounded-[14px] text-[15px] sm:text-sm font-medium text-left hover:bg-white/10 focus-visible:bg-white/10 focus-visible:outline-none disabled:opacity-50 transition-colors cursor-pointer ${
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
    <div role="group" aria-label={label} className="py-0.5 first:pt-0 last:pb-0 border-t border-white/10 first:border-t-0">
      {label && (
        <div className="px-3 pt-1.5 pb-0.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-muted">{label}</div>
      )}
      {children}
    </div>
  );
}
