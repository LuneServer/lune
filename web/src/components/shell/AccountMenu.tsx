import { useEffect, useRef, useState } from 'react';
import { LogOut, Server, SlidersHorizontal, Smartphone, Users } from 'lucide-react';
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
 * The signed-in user's menu: settings, profile switching, theme, sign out. The phone variant also carries Pair and
 * Console, which the sidebar shows as rows of their own.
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
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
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
    'w-full flex items-center gap-3 px-3 h-10 rounded-xl text-sm text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer';

  return (
    <div ref={rootRef} className="relative">
      {variant === 'rail' ? (
        <button
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={`${user.display_name}: settings and profile`}
          title={user.display_name}
          onClick={() => setOpen((v) => !v)}
          className={`w-full flex items-center justify-center lg:justify-start gap-3 h-12 px-0 lg:px-2.5 rounded-[10px] text-left transition-colors cursor-pointer ${
            open ? 'bg-tone/[0.09]' : 'hover:bg-tone/[0.06]'
          }`}
        >
          {avatar}
          <span className="hidden lg:flex flex-col min-w-0 leading-tight">
            <span className="text-sm font-medium text-ink truncate">{user.display_name}</span>
            <span className="text-xs text-ink-muted truncate">Settings &amp; profile</span>
          </span>
        </button>
      ) : (
        <button
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label="Settings and profile"
          onClick={() => setOpen((v) => !v)}
          className="grid place-items-center w-11 h-11 rounded-full cursor-pointer"
        >
          {avatar}
        </button>
      )}

      {open && (
        <div
          role="menu"
          className={`absolute z-[60] w-72 max-w-[calc(100vw-2rem)] rounded-2xl bg-surface/95 backdrop-blur-xl backdrop-saturate-150 border border-tone/12 shadow-2xl p-2 space-y-1 ${
            variant === 'rail' ? 'bottom-full mb-2 left-0' : 'top-full mt-2 right-0'
          }`}
        >
          <div className="px-3 py-2 border-b border-tone/[0.08] mb-1">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-sm font-semibold text-ink truncate">{user.display_name}</span>
              {user.is_kids && (
                <span className="shrink-0 px-1.5 py-0.5 rounded-full bg-telemetry/15 text-[10px] font-semibold uppercase tracking-wide text-telemetry">
                  Kids
                </span>
              )}
            </div>
            <div className="text-xs text-ink-muted truncate">@{user.username}</div>
          </div>

          <button
            type="button"
            role="menuitem"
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
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onOpenPreferences();
            }}
            className={itemClass}
          >
            <SlidersHorizontal className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
            Settings
          </button>

          {variant === 'avatar' && (
            <>
              {watchTogetherEnabled && (
                <AppLink
                  role="menuitem"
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
                role="menuitem"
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
              {user.role === 'admin' && (
                <AppLink
                  role="menuitem"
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

          <div className="px-3 py-2.5 border-y border-tone/[0.08] my-1 space-y-2">
            <div className="text-xs font-medium text-ink-secondary">Theme</div>
            <ThemeSwitcher variant="labeled" fullWidth />
          </div>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onSignOut();
            }}
            className="w-full flex items-center gap-3 px-3 h-10 rounded-xl text-sm text-danger hover:bg-danger/10 transition-colors cursor-pointer"
          >
            <LogOut className="w-4 h-4" aria-hidden="true" />
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}
