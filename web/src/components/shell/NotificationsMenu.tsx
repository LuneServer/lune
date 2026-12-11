import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCheck,
  CheckCircle2,
  Inbox,
  ShieldAlert,
  Users,
  X,
} from 'lucide-react';
import type { TogetherInvite, UserNotification } from '../../lib/api';
import { ProfileAvatar } from '../ProfileAvatar';
import type { ShellNotificationsProps } from './nav';

interface Props {
  /** `rail`: sidebar footer button opening upwards. `topbar`: phone top-bar icon button opening downwards. */
  variant: 'rail' | 'topbar';
  notifications: ShellNotificationsProps;
}

function formatRelativeTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  if (diffSec < 604800) return `${Math.floor(diffSec / 86400)}d ago`;
  return d.toLocaleDateString();
}

function NotificationIcon({ item }: { item: UserNotification }) {
  if (item.kind === 'security.ip_banned') {
    return <ShieldAlert className="w-4 h-4 text-warning shrink-0" aria-hidden="true" />;
  }
  if (item.kind.startsWith('request.')) {
    if (item.severity === 'success') {
      return <CheckCircle2 className="w-4 h-4 text-success shrink-0" aria-hidden="true" />;
    }
    if (item.severity === 'warning') {
      return <AlertTriangle className="w-4 h-4 text-warning shrink-0" aria-hidden="true" />;
    }
    return <Inbox className="w-4 h-4 text-telemetry shrink-0" aria-hidden="true" />;
  }
  if (item.severity === 'error') {
    return <AlertTriangle className="w-4 h-4 text-danger shrink-0" aria-hidden="true" />;
  }
  if (item.severity === 'warning') {
    return <AlertTriangle className="w-4 h-4 text-warning shrink-0" aria-hidden="true" />;
  }
  if (item.severity === 'success') {
    return <CheckCircle2 className="w-4 h-4 text-success shrink-0" aria-hidden="true" />;
  }
  return <Bell className="w-4 h-4 text-telemetry shrink-0" aria-hidden="true" />;
}

/**
 * In-app Notifications popover accessible from the desktop sidebar (`rail`) and mobile top bar (`topbar`).
 * Merges live Watch Together invites with persistent per-user inbox notifications.
 */
export function NotificationsMenu({ variant, notifications }: Props) {
  const {
    items,
    unreadCount,
    togetherInvites,
    onMarkRead,
    onMarkAllRead,
    onDismiss,
    onClearAll,
    onNavigatePath,
    onAcceptTogetherInvite,
    onDeclineTogetherInvite,
  } = notifications;

  const [open, setOpen] = useState(false);
  const [busyRoomId, setBusyRoomId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const totalBadge = unreadCount + togetherInvites.length;
  const hasAny = items.length > 0 || togetherInvites.length > 0;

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

  async function handleAcceptInvite(invite: TogetherInvite) {
    if (busyRoomId) return;
    setBusyRoomId(invite.room_id);
    try {
      setOpen(false);
      await onAcceptTogetherInvite(invite);
    } finally {
      setBusyRoomId(null);
    }
  }

  async function handleDeclineInvite(invite: TogetherInvite) {
    if (busyRoomId) return;
    setBusyRoomId(invite.room_id);
    try {
      await onDeclineTogetherInvite(invite);
    } finally {
      setBusyRoomId(null);
    }
  }

  function handleSelectNotification(item: UserNotification) {
    if (!item.read) {
      onMarkRead(item.id);
    }
    if (item.action_path) {
      setOpen(false);
      onNavigatePath(item.action_path);
    }
  }

  return (
    <div ref={rootRef} className="relative">
      {variant === 'rail' ? (
        <button
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={totalBadge > 0 ? `Notifications (${totalBadge} unread)` : 'Notifications'}
          title="Notifications"
          onClick={() => setOpen((v) => !v)}
          className={`w-full flex items-center justify-center lg:justify-start gap-3 h-10 px-0 lg:px-3 rounded-[10px] text-sm transition-colors cursor-pointer ${
            open ? 'bg-tone/[0.09] text-ink font-semibold' : 'text-ink-secondary hover:text-ink hover:bg-tone/[0.06]'
          }`}
        >
          <span className="relative shrink-0">
            <Bell className="w-[18px] h-[18px]" aria-hidden="true" />
            {totalBadge > 0 && (
              <span
                className="lg:hidden absolute -top-0.5 -right-1 w-2 h-2 rounded-full bg-telemetry"
                aria-hidden="true"
              />
            )}
          </span>
          <span className="sr-only lg:not-sr-only lg:truncate">Notifications</span>
          {totalBadge > 0 && (
            <span className="hidden lg:inline-flex ml-auto shrink-0 items-center justify-center min-w-5 h-5 px-1.5 rounded-full bg-telemetry/18 text-telemetry text-[11px] font-semibold tabular-nums">
              {totalBadge > 99 ? '99+' : totalBadge}
            </span>
          )}
        </button>
      ) : (
        <button
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={totalBadge > 0 ? `Notifications (${totalBadge} unread)` : 'Notifications'}
          onClick={() => setOpen((v) => !v)}
          className="relative grid place-items-center w-10 h-10 rounded-full text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer"
        >
          <Bell className="w-5 h-5" aria-hidden="true" />
          {totalBadge > 0 && (
            <span
              className="absolute top-2 right-2 w-2 h-2 rounded-full bg-telemetry ring-2 ring-canvas"
              aria-hidden="true"
            />
          )}
        </button>
      )}

      {open && (
        <div
          role="dialog"
          aria-label="Notifications"
          className={`absolute z-[60] w-[360px] max-w-[calc(100vw-1.5rem)] rounded-2xl bg-surface/95 backdrop-blur-xl backdrop-saturate-150 border border-tone/12 shadow-2xl overflow-hidden ${
            variant === 'rail' ? 'bottom-full mb-2 left-0' : 'top-full mt-2 -right-10'
          }`}
        >
          {/* Header */}
          <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-tone/[0.08]">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-sm font-semibold text-ink">Notifications</span>
              {totalBadge > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-telemetry/15 text-telemetry text-[11px] font-semibold tabular-nums">
                  {totalBadge}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={onMarkAllRead}
                  className="inline-flex items-center gap-1 text-xs font-medium text-ink-secondary hover:text-ink transition-colors cursor-pointer"
                  title="Mark all as read"
                >
                  <CheckCheck className="w-3.5 h-3.5" aria-hidden="true" />
                  Mark read
                </button>
              )}
              {items.length > 0 && (
                <button
                  type="button"
                  onClick={onClearAll}
                  className="text-xs font-medium text-ink-muted hover:text-ink transition-colors cursor-pointer"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          {/* Body */}
          <div className="max-h-[min(440px,62dvh)] overflow-y-auto divide-y divide-tone/[0.06]">
            {!hasAny ? (
              <div className="px-6 py-10 text-center space-y-2">
                <div className="w-10 h-10 rounded-full bg-tone/[0.06] grid place-items-center mx-auto">
                  <Bell className="w-4 h-4 text-ink-muted" aria-hidden="true" />
                </div>
                <div className="text-sm font-medium text-ink">You&apos;re all caught up</div>
                <p className="text-xs text-ink-muted">
                  Watch Together invites, request updates, and alerts will show up here.
                </p>
              </div>
            ) : (
              <>
                {/* Live Watch Together Invites */}
                {togetherInvites.map((inv) => {
                  const busy = busyRoomId === inv.room_id;
                  return (
                    <div
                      key={`together:${inv.room_id}`}
                      className="px-4 py-3 bg-telemetry/[0.05] space-y-2.5"
                    >
                      <div className="flex items-start gap-2.5">
                        <ProfileAvatar
                          displayName={inv.from_display_name}
                          username={inv.from_display_name}
                          avatarUrl={inv.from_avatar_url}
                          avatarIcon={inv.from_avatar_icon}
                          size="sm"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1 text-xs font-semibold text-telemetry">
                              <Users className="w-3.5 h-3.5" aria-hidden="true" />
                              Watch Together Invite
                            </span>
                            <span className="text-[11px] text-ink-muted shrink-0">
                              {formatRelativeTime(inv.invited_at)}
                            </span>
                          </div>
                          <p className="text-xs text-ink mt-0.5">
                            <span className="font-medium">{inv.from_display_name}</span> invited you to
                            watch together ({inv.member_count}{' '}
                            {inv.member_count === 1 ? 'person' : 'people'} in room).
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 pl-10">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleAcceptInvite(inv)}
                          className="rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-60 text-on-accent font-semibold text-xs h-7 px-3 transition-colors cursor-pointer"
                        >
                          Join
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDeclineInvite(inv)}
                          className="rounded-lg bg-tone/[0.08] hover:bg-tone/[0.14] text-ink-secondary hover:text-ink font-medium text-xs h-7 px-2.5 transition-colors cursor-pointer"
                        >
                          Decline
                        </button>
                      </div>
                    </div>
                  );
                })}

                {/* Persistent Inbox Items */}
                {items.map((item) => (
                  <div
                    key={item.id}
                    className={`group relative flex items-start gap-3 px-4 py-3 transition-colors ${
                      item.read ? 'hover:bg-tone/[0.04]' : 'bg-tone/[0.04] hover:bg-tone/[0.07]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleSelectNotification(item)}
                      className="flex items-start gap-3 min-w-0 flex-1 text-left cursor-pointer"
                    >
                      <div className="mt-0.5">
                        <NotificationIcon item={item} />
                      </div>
                      <div className="min-w-0 flex-1 pr-5">
                        <div className="flex items-center gap-1.5">
                          {!item.read && (
                            <span
                              className="w-1.5 h-1.5 rounded-full bg-telemetry shrink-0"
                              aria-label="Unread"
                            />
                          )}
                          <span
                            className={`text-xs leading-snug truncate ${
                              item.read ? 'font-medium text-ink-secondary' : 'font-semibold text-ink'
                            }`}
                          >
                            {item.title}
                          </span>
                        </div>
                        {item.body && (
                          <p className="text-xs text-ink-muted mt-0.5 line-clamp-2">{item.body}</p>
                        )}
                        <div className="text-[11px] text-ink-muted/80 mt-1">
                          {formatRelativeTime(item.created_at)}
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDismiss(item.id);
                      }}
                      aria-label={`Dismiss ${item.title}`}
                      className="opacity-60 group-hover:opacity-100 p-1 rounded-md text-ink-muted hover:text-ink hover:bg-tone/[0.08] transition-all cursor-pointer shrink-0"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
