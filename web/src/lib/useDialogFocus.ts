import { useEffect, useRef, type RefObject } from 'react';
import { useBodyScrollLock } from './useBodyScrollLock';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

/**
 * Active modal stack so nested dialogs (e.g. WatchStateImportModal opened from PreferencesModal)
 * only let the topmost dialog trap Tab and handle Escape.
 */
const activeDialogStack: symbol[] = [];

/**
 * Maps a popup menu container to the button that opened it. When a modal is launched from a menu
 * item that immediately unmounts, focus returns to the menu's trigger button instead of falling
 * back to `document.body`.
 */
const menuTriggerByContainer = new WeakMap<HTMLElement, HTMLElement>();

/**
 * When a modal opens from a dropdown menu item, React typically unmounts the menu in the same
 * commit that mounts the modal. By the time the modal's `useEffect` reads `document.activeElement`,
 * the browser has already reset it to `document.body` because the focused menuitem was detached.
 * Recording the enclosing menu's trigger during the interaction lets `resolveReturnFocus` hand
 * focus back to the menu button instead of losing it to `document.body`.
 */
let recentMenuTrigger: { trigger: HTMLElement; at: number } | null = null;
let menuInteractionTrackerInstalled = false;

function findMenuTrigger(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof HTMLElement)) return null;
  let cur: HTMLElement | null = target;
  while (cur && cur !== document.body) {
    const trigger = menuTriggerByContainer.get(cur);
    if (trigger) return trigger;
    cur = cur.parentElement;
  }
  return null;
}

function trackMenuInteraction(e: Event): void {
  const trigger = findMenuTrigger(e.target);
  if (trigger) {
    recentMenuTrigger = { trigger, at: Date.now() };
  } else if (e.type === 'pointerdown' || e.type === 'keydown') {
    // Only clear on fresh user input outside any registered menu (not on synthetic focus resets).
    recentMenuTrigger = null;
  }
}

function ensureMenuInteractionTracker(): void {
  if (menuInteractionTrackerInstalled || typeof document === 'undefined') return;
  menuInteractionTrackerInstalled = true;
  document.addEventListener('pointerdown', trackMenuInteraction, true);
  document.addEventListener('click', trackMenuInteraction, true);
  document.addEventListener('keydown', trackMenuInteraction, true);
  document.addEventListener('focusin', trackMenuInteraction, true);
}

export function registerMenuTrigger(menuEl: HTMLElement | null, triggerEl: HTMLElement | null): void {
  if (menuEl && triggerEl) {
    ensureMenuInteractionTracker();
    menuTriggerByContainer.set(menuEl, triggerEl);
  }
}

function resolveReturnFocus(el: HTMLElement | null): HTMLElement | null {
  const fromEl = findMenuTrigger(el);
  if (fromEl) {
    recentMenuTrigger = null;
    return fromEl;
  }
  if (
    (!el || el === document.body || el === document.documentElement || !el.isConnected) &&
    recentMenuTrigger &&
    Date.now() - recentMenuTrigger.at < 1500 &&
    document.contains(recentMenuTrigger.trigger)
  ) {
    const trigger = recentMenuTrigger.trigger;
    recentMenuTrigger = null;
    return trigger;
  }
  return el;
}

function isVisibleFocusable(el: HTMLElement): boolean {
  if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') return false;
  if (el.closest('[inert], [hidden], [aria-hidden="true"]')) return false;
  // Elements with `display: none` or `visibility: hidden` (or inside one) cannot receive focus.
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden') return false;
  if (el.getClientRects().length === 0) return false;
  return true;
}

export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isVisibleFocusable);
}

export interface UseDialogFocusOptions {
  /** Whether the dialog is open (default `true`, for modals that only mount while open). */
  open?: boolean;
  /** Called on Escape when `closeOnEscape` is true. */
  onClose?: () => void;
  /** Element to receive initial focus; defaults to the first focusable element inside the dialog, or the panel itself. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Element to restore focus to on close; defaults to the element focused before opening (or its enclosing menu trigger). */
  returnFocusRef?: RefObject<HTMLElement | null>;
  /** Allow Escape to call `onClose` (default `true`). Pass `false` while a destructive action is submitting. */
  closeOnEscape?: boolean;
  /** Lock document scroll while open (default `true`). */
  lockScroll?: boolean;
}

/**
 * Shared accessibility lifecycle for modal dialogs:
 * - Locks body scroll while open
 * - Captures the opening trigger (resolving enclosing menus) and restores focus on close
 * - Moves focus into the dialog on open
 * - Traps Tab / Shift+Tab and guards against focus escaping behind the dialog
 * - Handles Escape for the topmost open dialog only (supports nested modals)
 */
export function useDialogFocus(panelRef: RefObject<HTMLElement | null>, options: UseDialogFocusOptions = {}): void {
  const {
    open = true,
    onClose,
    initialFocusRef,
    returnFocusRef,
    closeOnEscape = true,
    lockScroll = true,
  } = options;

  useBodyScrollLock(open && lockScroll);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const closeOnEscapeRef = useRef(closeOnEscape);
  closeOnEscapeRef.current = closeOnEscape;
  const initialFocusRefHolder = useRef(initialFocusRef);
  initialFocusRefHolder.current = initialFocusRef;
  const returnFocusRefHolder = useRef(returnFocusRef);
  returnFocusRefHolder.current = returnFocusRef;

  // Read while rendering, so before an `autoFocus` field in the dialog takes focus on mount.
  const openedFromRef = useRef<Element | null>(null);
  const wasOpenRef = useRef(false);
  if (open && !wasOpenRef.current) openedFromRef.current = document.activeElement;
  wasOpenRef.current = open;

  useEffect(() => {
    if (!open) return;

    const token = Symbol('dialog');
    activeDialogStack.push(token);
    const isTopmost = () => activeDialogStack[activeDialogStack.length - 1] === token;

    const panel = panelRef.current;
    const focused = panel?.contains(document.activeElement) ? openedFromRef.current : document.activeElement;
    const previous =
      returnFocusRefHolder.current?.current ??
      resolveReturnFocus(focused instanceof HTMLElement ? focused : null);

    if (panel) {
      if (!panel.hasAttribute('tabindex')) {
        panel.setAttribute('tabindex', '-1');
      }
      const preferred = initialFocusRefHolder.current?.current;
      if (preferred && panel.contains(preferred) && isVisibleFocusable(preferred)) {
        preferred.focus({ preventScroll: true });
      } else if (!panel.contains(document.activeElement)) {
        const first = getFocusableElements(panel)[0];
        (first ?? panel).focus({ preventScroll: true });
      }
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (!isTopmost()) return;

      if (e.key === 'Escape') {
        if (closeOnEscapeRef.current && onCloseRef.current) {
          e.preventDefault();
          e.stopPropagation();
          onCloseRef.current();
        }
        return;
      }

      if (e.key !== 'Tab') return;
      const container = panelRef.current;
      if (!container) return;

      const focusable = getFocusableElements(container);
      if (focusable.length === 0) {
        e.preventDefault();
        container.focus({ preventScroll: true });
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;

      if (e.shiftKey) {
        if (active === first || active === container || !container.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last || !container.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    };

    const onFocusIn = (e: FocusEvent) => {
      if (!isTopmost()) return;
      const container = panelRef.current;
      if (!container) return;
      const target = e.target;
      if (target instanceof Node && container.contains(target)) return;
      const first = getFocusableElements(container)[0];
      (first ?? container).focus({ preventScroll: true });
    };

    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('focusin', onFocusIn, true);

    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('focusin', onFocusIn, true);
      const idx = activeDialogStack.lastIndexOf(token);
      if (idx !== -1) activeDialogStack.splice(idx, 1);

      const target = returnFocusRefHolder.current?.current ?? previous;
      if (target && document.contains(target)) {
        target.focus({ preventScroll: true });
      }
    };
  }, [open, panelRef]);
}
