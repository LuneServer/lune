import { useEffect, useState } from 'react';
import { Loader2, Users, X } from 'lucide-react';
import { api, type MediaItemSummary, type TogetherInvite } from '../lib/api';
import { formatServerError } from '../lib/errorMessage';
import { formatEpisodeCode } from '../lib/episodeFormat';
import { ProfileAvatar } from './ProfileAvatar';

/** "Series S1 E4" for episodes, "Title (Year)" for films. */
export function togetherItemLabel(item: MediaItemSummary | undefined): string {
  if (!item) return 'something';
  const code = item.series_title ? formatEpisodeCode(item) : '';
  if (item.series_title && code) {
    return `${item.series_title} ${code}`;
  }
  return item.year ? `${item.title} (${item.year})` : item.title;
}

/** Looks up the titles invites point at (they carry only the item ID). */
export function useInviteItems(invites: TogetherInvite[]): Record<string, MediaItemSummary> {
  const [items, setItems] = useState<Record<string, MediaItemSummary>>({});
  const ids = [...new Set(invites.map((i) => i.item_id))].filter((id) => !(id in items));
  const key = ids.join(',');
  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    for (const id of key.split(',')) {
      api
        .getItem(id)
        .then((it) => {
          if (!cancelled) setItems((cur) => ({ ...cur, [id]: it }));
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [key]);
  return items;
}

/**
 * Pops up anywhere in the app when someone invites you to Watch Together. Join takes you
 * straight into the room (even a locked one); Not now declines it on the server; X just hides it
 * here, leaving it on the Watch Together page.
 */
export function WatchTogetherInviteToasts({
  invites,
  onAccept,
  onDecline,
}: {
  invites: TogetherInvite[];
  onAccept: (invite: TogetherInvite) => Promise<void>;
  onDecline: (invite: TogetherInvite) => Promise<void>;
}) {
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<{ roomId: string; message: string } | null>(null);
  const items = useInviteItems(invites);
  const visible = invites.filter((i) => !hidden.has(`${i.room_id}:${i.invited_at}`)).slice(0, 3);
  if (visible.length === 0) return null;

  const act = async (inv: TogetherInvite, kind: 'accept' | 'decline') => {
    setBusy(`${inv.room_id}:${kind}`);
    setErr(null);
    try {
      await (kind === 'accept' ? onAccept(inv) : onDecline(inv));
    } catch (e) {
      setErr({
        roomId: inv.room_id,
        message: formatServerError(e, kind === 'accept' ? 'Couldn’t join. Try again.' : 'Couldn’t decline that. Try again.'),
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      aria-live="polite"
      className="fixed z-[60] right-3 left-3 sm:left-auto bottom-[calc(5.5rem+env(safe-area-inset-bottom))] md:bottom-5 sm:right-5 flex flex-col gap-2.5 sm:w-[380px]"
    >
      {visible.map((inv) => {
        const item = items[inv.item_id];
        return (
          <section
            key={inv.room_id}
            aria-label={`Watch Together invite from ${inv.from_display_name}`}
            className="lune-glass lune-popover rounded-[24px] text-ink p-4"
          >
            <div className="flex items-start gap-3">
              <ProfileAvatar
                size="sm"
                displayName={inv.from_display_name}
                avatarUrl={inv.from_avatar_url}
                avatarIcon={inv.from_avatar_icon}
                decorative
              />
              <div className="min-w-0 flex-1">
                <p className="text-sm leading-snug text-ink">
                  <span className="font-semibold">{inv.from_display_name}</span> invited you to watch{' '}
                  <span className="font-semibold">{togetherItemLabel(item)}</span>
                </p>
                <p className="mt-0.5 inline-flex items-center gap-1.5 text-xs text-ink-secondary tabular-nums">
                  <Users className="w-3.5 h-3.5 text-telemetry" aria-hidden="true" />
                  {inv.state === 'lobby' ? 'Waiting to start' : 'Already watching'}
                  {inv.member_count > 1 ? ` · ${inv.member_count} in the room` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setHidden((cur) => new Set(cur).add(`${inv.room_id}:${inv.invited_at}`))}
                aria-label="Hide invite"
                title="Hide (it stays on the Watch Together page)"
                className="-mt-2 -mr-2 w-11 h-11 shrink-0 rounded-full grid place-items-center text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            {err?.roomId === inv.room_id && <p className="mt-2 text-xs text-danger">{err.message}</p>}
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void act(inv, 'accept')}
                className="flex-1 inline-flex items-center justify-center gap-2 h-11 rounded-full bg-accent text-on-accent text-sm font-semibold hover:bg-accent-hover transition-colors disabled:opacity-60 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              >
                {busy === `${inv.room_id}:accept` && <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />}
                Join
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void act(inv, 'decline')}
                className="flex-1 inline-flex items-center justify-center h-11 rounded-full bg-tone/[0.09] hover:bg-tone/[0.15] text-ink text-sm font-semibold transition-colors disabled:opacity-60 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              >
                Not now
              </button>
            </div>
          </section>
        );
      })}
    </div>
  );
}
