import { useState } from 'react';
import { Check, Loader2, LogOut, Play, UserPlus } from 'lucide-react';
import { ApiError, type TogetherRoom } from '../lib/api';
import { formatTogetherCode, lobbyVotes, type WatchTogetherSession } from '../lib/watchTogether';
import { ProfileAvatar } from './ProfileAvatar';

function formatNames(names: string[]): string {
  if (names.length <= 2) return names.join(' and ');
  return `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
}

/**
 * The room's lobby, over the player while the video loads behind it. Everyone presses Start when
 * they're ready; the room begins once all have (the host can start without waiting).
 */
export function WatchTogetherLobby({
  session,
  room,
  title,
  onInvite,
  onLeave,
}: {
  session: WatchTogetherSession;
  room: TogetherRoom;
  title: string;
  onInvite: () => void;
  onLeave: () => void;
}) {
  const [busy, setBusy] = useState<'vote' | 'start' | null>(null);
  const [err, setErr] = useState('');
  const me = session.me;
  const isHost = session.isHost;
  const votedMe = Boolean(me?.start_ready);
  const { voted, total } = lobbyVotes(room);
  const pending = room.members
    .filter((m) => m.can_watch && m.status !== 'away' && !m.start_ready && m.id !== session.memberId)
    .map((m) => m.display_name);
  const loadingHere = me?.status !== 'ready';

  const run = async (kind: 'vote' | 'start', fn: () => Promise<void>) => {
    setBusy(kind);
    setErr('');
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(null);
    }
  };

  let summary: string;
  if (room.members.length === 1) summary = 'It’s just you so far. Invite people, then press Start.';
  else if (votedMe && pending.length > 0) summary = `Waiting for ${formatNames(pending)} to press Start…`;
  else if (votedMe) summary = 'Starting…';
  else summary = `${voted} of ${total} ready. Playback starts once everyone presses Start.`;

  return (
    <div
      className="absolute z-[15] inset-0 grid place-items-center bg-black/60 px-4"
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <section
        aria-label="Watch Together lobby"
        className="w-full max-w-[440px] rounded-[24px] bg-[rgba(20,20,23,0.88)] backdrop-blur-2xl backdrop-saturate-150 border border-white/12 shadow-2xl text-white px-6 py-6"
      >
        <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-white/55">
          Watch Together · {formatTogetherCode(room.code)}
        </div>
        <h2 className="mt-1 text-[20px] font-semibold leading-snug line-clamp-2">{title}</h2>

        <ul className="mt-5 flex flex-wrap gap-x-4 gap-y-3" aria-label="People in the room">
          {room.members.map((m) => (
            <li key={m.id} className="flex flex-col items-center gap-1.5 w-16">
              <span className="relative">
                <ProfileAvatar
                  size="md"
                  displayName={m.display_name}
                  avatarUrl={m.avatar_url}
                  avatarIcon={m.avatar_icon}
                  decorative
                />
                {m.start_ready && (
                  <span className="absolute -bottom-0.5 -right-0.5 w-5 h-5 rounded-full grid place-items-center bg-[#30D158] ring-2 ring-[#141417]">
                    <Check className="w-3 h-3 text-[#09090B]" strokeWidth={3} aria-hidden="true" />
                  </span>
                )}
              </span>
              <span className="w-full text-center text-xs text-white/80 truncate">
                {m.id === session.memberId ? 'You' : m.display_name}
                <span className="sr-only">
                  {!m.can_watch ? ', can’t watch this title' : m.start_ready ? ', ready' : ', not ready yet'}
                </span>
              </span>
            </li>
          ))}
          {room.invited.map((inv) => (
            <li key={inv.user_id} className="flex flex-col items-center gap-1.5 w-16 opacity-55">
              <ProfileAvatar
                size="md"
                displayName={inv.display_name}
                avatarUrl={inv.avatar_url}
                avatarIcon={inv.avatar_icon}
                decorative
              />
              <span className="w-full text-center text-xs text-white/80 truncate">
                {inv.display_name}
                <span className="sr-only">, invited</span>
              </span>
            </li>
          ))}
        </ul>

        <p role="status" className="mt-5 text-sm leading-relaxed text-white/75">
          {summary}
        </p>
        {loadingHere && me?.can_watch !== false && (
          <p className="mt-1 inline-flex items-center gap-1.5 text-xs text-white/55">
            <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
            Loading the video…
          </p>
        )}
        {me?.can_watch === false && (
          <p className="mt-1 text-xs text-[#FFD60A]">Your profile can’t watch this title.</p>
        )}
        {err && <p className="mt-2 text-sm text-[#FF6961]">{err}</p>}

        <div className="mt-5 flex flex-col gap-2.5">
          <button
            type="button"
            autoFocus
            disabled={busy !== null || me?.can_watch === false}
            onClick={() => void run('vote', () => session.setStartReady(!votedMe))}
            className={`w-full inline-flex items-center justify-center gap-2 h-12 rounded-full text-[15px] font-semibold disabled:opacity-60 cursor-pointer ${
              votedMe ? 'bg-white/[0.1] hover:bg-white/[0.16] text-white' : 'bg-white text-[#09090B] hover:bg-white/90'
            }`}
          >
            {busy === 'vote' ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : votedMe ? null : (
              <Play className="w-4 h-4 fill-current" aria-hidden="true" />
            )}
            {votedMe ? 'Not ready yet' : 'Start'}
          </button>
          {isHost && room.members.length > 1 && voted < total && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void run('start', () => session.startNow())}
              className="w-full inline-flex items-center justify-center gap-2 h-11 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-sm font-semibold disabled:opacity-60 cursor-pointer"
            >
              {busy === 'start' && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
              Start now for everyone
            </button>
          )}
          <div className="flex gap-2.5">
            <button
              type="button"
              onClick={onInvite}
              className="flex-1 inline-flex items-center justify-center gap-2 h-11 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-sm font-semibold cursor-pointer"
            >
              <UserPlus className="w-4 h-4" aria-hidden="true" />
              Invite people
            </button>
            <button
              type="button"
              onClick={onLeave}
              className="inline-flex items-center justify-center gap-2 h-11 px-4 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-sm font-semibold cursor-pointer"
            >
              <LogOut className="w-4 h-4" aria-hidden="true" />
              Leave
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
