import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { History, LogOut, Server, SlidersHorizontal, Smartphone, Users } from 'lucide-react';
import { registerMenuTrigger } from '../../lib/useDialogFocus';
import { AppLink } from '../AppLink';
import { ProfileAvatar } from '../ProfileAvatar';
import { ThemeSwitcher } from '../ThemeSwitcher';
import { type ShellNavProps } from './nav';

interface Props
  extends Pick<
    ShellNavProps,
    | 'user'
    | 'activeKey'
    | 'watchTogetherEnabled'
    | 'watchTogetherInviteCount'
    | 'hrefFor'
    | 'onNavigate'
    | 'onOpenPreferences'
    | 'onOpenProfileSwitcher'
    | 'onSignOut'
  > {
  /** `rail`: full-width sidebar row that opens upwards. `avatar`: round phone top-bar button that opens downwards. */
  variant: 'rail' | 'avatar';
}

/**
 * The signed-in user's menu: settings, pairing a device, profile switching, theme, sign out. The phone variant also
 * carries Watch Together, History and Console, which the sidebar shows as rows of their own.
 */
export function AccountMenu({
  variant,
  user,
  activeKey,
  watchTogetherEnabled,
  watchTogetherInviteCount,
  hrefFor,
  onNavigate,
  onOpenPreferences,
  onOpenProfileSwitcher,
  onSignOut,
}: Props) {
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({});
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = rootRef.current?.getBoundingClientRect();
      if (!rect) return;
      const gap = 8;
      if (variant === 'rail') {
        setMenuStyle({
          position: 'fixed',
          left: Math.max(12, Math.min(rect.left, window.innerWidth - 300)),
          bottom: window.innerHeight - rect.top + gap,
        });
      } else {
        setMenuStyle({
          position: 'fixed',
          right: Math.max(12, window.innerWidth - rect.right),
          top: rect.bottom + gap,
        });
      }
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, variant]);

  useEffect(() => {
    if (!open) return;
    registerMenuTrigger(menuRef.current, triggerRef.current);
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const avatar = (
    <ProfileAvatar
      displayName={user.display_name}
      username={user.username}
      avatarUrl={user.avatar_url}
      avatarIcon={user.avatar_icon}
      size="sm"
    />
  );

  const itemClass =
    'w-full flex items-center gap-3 px-3 h-11 rounded-xl text-sm text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55';

  return (
    <div ref={rootRef} className="relative">
      {variant === 'rail' ? (
        <button
          ref={triggerRef}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={`${user.display_name}: settings and profile`}
          title={`${user.display_name} — Settings & profile`}
          onClick={() => setOpen((v) => !v)}
          className={`w-full flex items-center justify-center lg:justify-start gap-2.5 h-11 px-0 lg:px-2.5 rounded-xl text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
            open ? 'bg-tone/[0.10] text-ink' : 'text-ink-secondary hover:text-ink hover:bg-tone/[0.06]'
          }`}
        >
          {avatar}
          <span className="hidden lg:inline min-w-0 text-sm font-medium text-ink truncate">
            {user.display_name}
          </span>
        </button>
      ) : (
        <button
          ref={triggerRef}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label="Settings and profile"
          onClick={() => setOpen((v) => !v)}
          className="grid place-items-center w-11 h-11 rounded-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
        >
          {avatar}
        </button>
      )}

      {open &&
        createPortal(
          <div
            ref={menuRef}
            role="dialog"
            aria-label="Account and settings"
            style={menuStyle}
            className="lune-glass lune-popover z-[60] w-72 max-w-[calc(100vw-1.5rem)] rounded-[24px] p-2 space-y-0.5"
          >
          <div className="px-3 py-2.5 border-b border-tone/[0.08] mb-1">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-sm font-semibold text-ink truncate">{user.display_name}</span>
              {user.is_kids && (
                <span className="shrink-0 px-2 py-0.5 rounded-full bg-tone/12 text-[11px] font-semibold text-ink">
                  Kids
                </span>
              )}
            </div>
            <div className="text-xs text-ink-secondary truncate">@{user.username}</div>
          </div>

          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onOpenProfileSwitcher();
            }}
            className={itemClass}
          >
            <Users className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
            Switch Profile
          </button>

          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onOpenPreferences();
            }}
            className={itemClass}
          >
            <SlidersHorizontal className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
            Settings
          </button>

          <AppLink
            href={hrefFor({ kind: 'pair' })}
            onNavigate={() => {
              setOpen(false);
              onNavigate({ kind: 'pair' });
            }}
            className={`${itemClass} ${activeKey === 'pair' ? 'bg-tone/[0.08]' : ''}`}
          >
            <Smartphone className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
            Pair a device
          </AppLink>

          {variant === 'avatar' && (
            <>
              {watchTogetherEnabled && (
                <AppLink
                  href={hrefFor({ kind: 'together' })}
                  onNavigate={() => {
                    setOpen(false);
                    onNavigate({ kind: 'together' });
                  }}
                  className={`${itemClass} ${activeKey === 'together' ? 'bg-tone/[0.08]' : ''}`}
                >
                  <Users className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
                  <span className="flex-1 truncate">Watch Together</span>
                  {watchTogetherInviteCount > 0 && (
                    <span className="inline-flex items-center justify-center min-w-5 h-5 px-1.5 rounded-full bg-telemetry/18 text-telemetry text-[11px] font-semibold tabular-nums">
                      {watchTogetherInviteCount}
                    </span>
                  )}
                </AppLink>
              )}
              <AppLink
                href={hrefFor({ kind: 'history' })}
                onNavigate={() => {
                  setOpen(false);
                  onNavigate({ kind: 'history' });
                }}
                className={`${itemClass} ${activeKey === 'history' ? 'bg-tone/[0.08]' : ''}`}
              >
                <History className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
                History
              </AppLink>
              {user.role === 'admin' && (
                <AppLink
                  href={hrefFor({ kind: 'console', section: 'overview' })}
                  onNavigate={() => {
                    setOpen(false);
                    onNavigate({ kind: 'console', section: 'overview' });
                  }}
                  className={`${itemClass} ${activeKey === 'console' ? 'bg-tone/[0.08]' : ''}`}
                >
                  <Server className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
                  Console
                </AppLink>
              )}
            </>
          )}

          <div className="px-2.5 py-2.5 border-y border-tone/[0.08] my-1 space-y-2">
            <div className="px-0.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-secondary">Theme</div>
            <ThemeSwitcher variant="labeled" fullWidth />
          </div>

          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onSignOut();
            }}
            className="w-full flex items-center gap-3 px-3 h-11 rounded-xl text-sm font-medium text-danger hover:bg-danger/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
          >
            <LogOut className="w-4 h-4" aria-hidden="true" />
            Sign out
          </button>
        </div>,
        document.body,
      )}
    </div>
  );
}
