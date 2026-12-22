import { useState, type ReactNode } from 'react';
import { ArrowLeft, Check, Copy, Loader2, Plus } from 'lucide-react';
import type { MediaItemSummary, TogetherRoom } from '../lib/api';
import { artworkSrcSet, artworkThumbUrl } from '../lib/artworkUrl';
import { copyText } from '../lib/clipboard';
import { formatServerError } from '../lib/errorMessage';
import { lobbyLine, lobbyMemberStatus, lobbyTitle } from '../lib/lobbyStatus';
import { formatTogetherCode, lobbyVotes, togetherJoinUrl, type WatchTogetherSession } from '../lib/watchTogether';
import { ProfileAvatar } from './ProfileAvatar';

const RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70';

/**
 * The room's lobby, in place of the player's controls while the video loads behind it. Everyone
 * presses "I'm ready"; the room begins once all have (the host can start without waiting).
 */
export function WatchTogetherLobby({
  session,
  room,
  item,
  publicUrl,
  inviteOpen,
  onInvite,
  onLeave,
}: {
  session: WatchTogetherSession;
  room: TogetherRoom;
  item: MediaItemSummary | null | undefined;
  /** Server's configured public URL, used for the invite link. */
  publicUrl?: string;
  inviteOpen: boolean;
  onInvite: () => void;
  onLeave: () => void;
}) {
  const [busy, setBusy] = useState<'vote' | 'start' | null>(null);
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState(false);
  const me = session.me;
  const votedMe = Boolean(me?.start_ready);
  const cantWatch = me?.can_watch === false;
  const { voted, total } = lobbyVotes(room);
  const { title, detail } = lobbyTitle(item);

  const run = async (kind: 'vote' | 'start', fn: () => Promise<void>) => {
    setBusy(kind);
    setErr('');
    try {
      await fn();
    } catch (e) {
      setErr(formatServerError(e, 'Something went wrong. Try again.'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="absolute z-[15] inset-0 bg-black/70 text-white">
      {item?.backdrop_url && (
        <img
          src={artworkThumbUrl(item.backdrop_url, 1280)}
          srcSet={artworkSrcSet(item.backdrop_url, [720, 1280, 1920, 2560])}
          sizes="100vw"
          alt=""
          className="absolute inset-0 w-full h-full object-cover brightness-[0.32]"
        />
      )}

      <div className="absolute inset-0 overflow-y-auto overscroll-contain">
        <div className="min-h-full flex items-end sm:items-center justify-center px-4 pt-20 pb-[max(1.5rem,env(safe-area-inset-bottom))] short:pt-16 short:pb-3">
          <section
            aria-label="Watch Together lobby"
            className="lune-glass lune-rail bg-surface/75! w-full max-w-[440px] rounded-[28px] p-6 sm:p-8 short:max-w-[720px] short:p-5 short:grid short:grid-cols-[minmax(0,1fr)_260px] short:gap-6 short:items-center"
          >
            <div className="min-w-0">
              <p className="text-[13px] text-[#a1a1a6]">Watching together</p>
              <h2 className="mt-1 text-[26px] sm:text-[30px] short:text-[24px] font-semibold tracking-[-0.03em] leading-[1.12] line-clamp-2">
                {title}
              </h2>
              {detail && <p className="mt-1 text-[15px] text-[#a1a1a6] tabular-nums">{detail}</p>}

              <ul
                className="mt-6 short:mt-4 -mx-2.5 flex flex-wrap items-start gap-x-1.5 gap-y-4 max-h-[272px] short:max-h-none overflow-y-auto"
                aria-label="People in the room"
              >
                {room.members.map((m) => {
                  const status = lobbyMemberStatus(m);
                  return (
                    <Person
                      key={m.id}
                      name={m.id === session.memberId ? 'You' : m.display_name}
                      status={status}
                      srStatus={status || 'Not ready yet'}
                      ready={m.can_watch && m.start_ready}
                      faded={!m.can_watch || m.status === 'away' || m.playback_failed}
                    >
                      <ProfileAvatar
                        size="md"
                        className="!w-[52px] !h-[52px]"
                        displayName={m.display_name}
                        avatarUrl={m.avatar_url}
                        avatarIcon={m.avatar_icon}
                        decorative
                      />
                    </Person>
                  );
                })}
                {room.invited.map((inv) => (
                  <Person key={inv.user_id} name={inv.display_name} status="Invited" faded>
                    <ProfileAvatar
                      size="md"
                      className="!w-[52px] !h-[52px]"
                      displayName={inv.display_name}
                      avatarUrl={inv.avatar_url}
                      avatarIcon={inv.avatar_icon}
                      decorative
                    />
                  </Person>
                ))}
                <li className="w-[76px]">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onInvite();
                    }}
                    aria-expanded={inviteOpen}
                    className={`group w-full pt-[3px] flex flex-col items-center rounded-2xl cursor-pointer ${RING}`}
                  >
                    <span className="w-[52px] h-[52px] rounded-full grid place-items-center bg-white/[0.08] group-hover:bg-white/[0.16] transition-colors">
                      <Plus className="w-5 h-5" aria-hidden="true" />
                    </span>
                    <span className="mt-2 text-[13px] leading-[18px] font-medium">Invite</span>
                  </button>
                </li>
              </ul>
            </div>

            <div className="mt-6 short:mt-0 min-w-0">
              <button
                type="button"
                autoFocus
                disabled={cantWatch}
                // Not `disabled` while sending: that would drop keyboard focus.
                aria-disabled={busy !== null || undefined}
                onClick={() => {
                  if (busy === null) void run('vote', () => session.setStartReady(!votedMe));
                }}
                className={`w-full inline-flex items-center justify-center gap-2 h-12 rounded-full text-[15px] font-semibold transition-colors disabled:opacity-60 aria-disabled:opacity-60 cursor-pointer disabled:cursor-default ${RING} ${
                  votedMe ? 'bg-white/[0.12] hover:bg-white/[0.18] text-white' : 'bg-white text-[#0c0d12] hover:bg-[#e5e5ea]'
                }`}
              >
                {busy === 'vote' && <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />}
                {votedMe ? 'Not ready yet' : 'I’m ready'}
              </button>
              <p role="status" className="mt-3 text-center text-sm leading-relaxed text-[#a1a1a6] text-pretty">
                {lobbyLine(room.members, room.invited.map((i) => i.display_name), session.memberId, session.isHost)}
                {me?.status !== 'ready' && !cantWatch && (
                  <span className="mt-1 flex items-center justify-center gap-1.5 text-[13px]">
                    <Loader2 className="w-3 h-3 motion-safe:animate-spin" aria-hidden="true" />
                    Loading the video…
                  </span>
                )}
              </p>
              {err && (
                <p role="alert" className="mt-2 text-center text-sm text-danger">
                  {err}
                </p>
              )}
              {session.isHost && room.members.length > 1 && voted < total && (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void run('start', () => session.startNow())}
                  className={`mt-2 -mb-2 short:mb-0 w-full inline-flex items-center justify-center gap-2 h-11 rounded-full text-sm font-semibold text-white/85 hover:text-white hover:bg-white/[0.1] transition-colors disabled:opacity-60 cursor-pointer ${RING}`}
                >
                  {busy === 'start' && <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />}
                  Start now for everyone
                </button>
              )}
            </div>
          </section>
        </div>
      </div>

      <button
        type="button"
        onClick={onLeave}
        className={`lune-glass absolute left-[max(1rem,env(safe-area-inset-left))] top-[max(1rem,env(safe-area-inset-top))] short:top-3 inline-flex items-center gap-2 h-11 pl-3.5 pr-[18px] rounded-full text-sm font-semibold hover:bg-white/20 transition-colors cursor-pointer ${RING}`}
      >
        <ArrowLeft className="w-4 h-4" aria-hidden="true" />
        Leave
      </button>
      <div className="lune-glass absolute right-[max(1rem,env(safe-area-inset-right))] top-[max(1rem,env(safe-area-inset-top))] short:top-3 inline-flex items-center gap-1 h-11 pl-4 rounded-full">
        <span className="sr-only">Room code</span>
        <span className="text-sm font-semibold tracking-[0.06em] tabular-nums select-text">{formatTogetherCode(room.code)}</span>
        <button
          type="button"
          onClick={async () => {
            if (await copyText(togetherJoinUrl(room.code, publicUrl))) {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 2000);
            }
          }}
          aria-label="Copy invite link"
          title="Copy invite link"
          className={`group w-11 h-11 rounded-full grid place-items-center cursor-pointer ${RING}`}
        >
          <span className="w-8 h-8 rounded-full grid place-items-center bg-white/[0.12] group-hover:bg-white/[0.2] transition-colors">
            {copied ? <Check className="w-[15px] h-[15px]" aria-hidden="true" /> : <Copy className="w-[15px] h-[15px]" aria-hidden="true" />}
          </span>
        </button>
        <span role="status" className="sr-only">
          {copied ? 'Invite link copied' : ''}
        </span>
      </div>
    </div>
  );
}

function Person({
  name,
  status,
  srStatus,
  ready = false,
  faded = false,
  children,
}: {
  name: string;
  status: string;
  /** Spoken instead of `status` when nothing is shown. */
  srStatus?: string;
  ready?: boolean;
  faded?: boolean;
  children: ReactNode;
}) {
  return (
    <li className="w-[76px] pt-[3px] flex flex-col items-center text-center">
      <span className="relative block">
        <span className={`grid ${faded ? 'opacity-50' : ''}`}>{children}</span>
        {ready && (
          <span className="absolute -bottom-[3px] -right-[3px] w-5 h-5 rounded-full grid place-items-center bg-healthy border-2 border-[#141417]">
            <Check className="w-[11px] h-[11px] text-[#0c0d12]" strokeWidth={3.4} aria-hidden="true" />
          </span>
        )}
      </span>
      <span className={`mt-2 w-full text-[13px] leading-[18px] font-medium truncate ${faded ? 'text-white/75' : ''}`}>{name}</span>
      <span className="w-full min-h-4 text-xs leading-4 text-[#a1a1a6] truncate">
        {status || <span className="sr-only">{srStatus}</span>}
      </span>
    </li>
  );
}
