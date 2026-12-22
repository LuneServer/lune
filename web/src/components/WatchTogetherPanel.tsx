import { useState } from 'react';
import { Check, Clock, Copy, Crown, LogOut, UserMinus } from 'lucide-react';
import type { TogetherMember, TogetherRoom } from '../lib/api';
import { copyText } from '../lib/clipboard';
import { formatServerError } from '../lib/errorMessage';
import {
  formatTogetherCode,
  togetherJoinUrl,
  useTogetherRoom,
  type WatchTogetherSession,
} from '../lib/watchTogether';
import { ProfileAvatar } from './ProfileAvatar';
import { Switch } from './Switch';
import { WatchTogetherInvite } from './WatchTogetherInvite';

const HEADING = 'px-3 pt-5 pb-1.5 text-[13px] font-semibold text-white/70';

/**
 * Body of the player's Watch Together side panel: see who's here, share the room, invite people
 * and, as host, set who controls playback. Over the lobby, which already shows the people, the
 * code and Leave, inviting comes first and those are left out.
 */
export function WatchTogetherPanel({
  session,
  publicUrl,
  onLeave,
}: {
  session: WatchTogetherSession;
  /** Server's configured public URL (`SystemInfo.public_url`), used for invite links. */
  publicUrl?: string;
  onLeave: () => void;
}) {
  const room = useTogetherRoom(session);
  if (!room) return null;
  return <RoomDetails session={session} room={room} publicUrl={publicUrl} onLeave={onLeave} />;
}

function RoomDetails({
  session,
  room,
  publicUrl,
  onLeave,
}: {
  session: WatchTogetherSession;
  room: TogetherRoom;
  publicUrl?: string;
  onLeave: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [err, setErr] = useState('');
  const isHost = session.isHost;
  const lobby = room.state === 'lobby';
  const canInvite = !room.locked || isHost;

  const run = async (fn: () => Promise<void>) => {
    setErr('');
    try {
      await fn();
    } catch (e) {
      setErr(formatServerError(e, 'Something went wrong. Try again.'));
    }
  };

  const people = (
    <>
      <div className={HEADING}>
        Watching · {room.members.length} of {room.max_participants}
      </div>
      <ul>
        {room.members.map((m) => (
          <MemberRow
            key={m.id}
            member={m}
            lobby={lobby}
            isMe={m.id === session.memberId}
            canRemove={isHost && m.id !== session.memberId}
            onRemove={() => run(() => session.removeMember(m.id))}
          />
        ))}
        {/* Listed under People with an "Invited" tick, unless this viewer can't invite and sees no such list. */}
        {!canInvite && room.invited.map((inv) => (
          <li key={inv.user_id} className="flex items-center gap-3 min-h-12 px-3 py-1.5 rounded-xl">
            <span className="opacity-65 shrink-0">
              <ProfileAvatar
                size="sm"
                displayName={inv.display_name}
                avatarUrl={inv.avatar_url}
                avatarIcon={inv.avatar_icon}
                decorative
              />
            </span>
            <span className="flex flex-col gap-0.5 min-w-0 flex-1">
              <span className="text-sm font-medium text-white/90 truncate">{inv.display_name}</span>
              <span className="inline-flex items-center gap-1 text-xs text-white/70 truncate">
                <Clock className="w-3 h-3 shrink-0" aria-hidden="true" />
                Invited by {inv.invited_by}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </>
  );

  const roomCode = (
    <div className="mx-2.5 mt-4 rounded-2xl bg-white/[0.06] px-4 py-4">
      <div className="text-[13px] font-semibold text-white/70">Room code</div>
      <div className="mt-1 flex items-center justify-between gap-3">
        <span className="whitespace-nowrap text-[28px] short:text-[22px] font-semibold tracking-[0.12em] tabular-nums select-all">
          {formatTogetherCode(room.code)}
        </span>
        <button
          type="button"
          onClick={async () => {
            if (await copyText(togetherJoinUrl(room.code, publicUrl))) {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 2000);
            }
          }}
          className="shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 h-11 px-4 rounded-full bg-white/[0.12] hover:bg-white/[0.18] text-[13px] font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
        >
          {copied ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
          {copied ? 'Copied' : 'Copy link'}
        </button>
      </div>
      <p className="mt-2 text-xs leading-relaxed text-white/75">
        {room.locked
          ? 'The room is locked: only people the host invites can join.'
          : 'Anyone with an account on this server can join with the link, or by entering the code on the Watch Together page.'}
      </p>
    </div>
  );

  const invite = (
    <>
      {!lobby && <div className={HEADING}>Invite people</div>}
      <WatchTogetherInvite session={session} room={room} />
    </>
  );

  return (
    <div className="flex-1 overflow-y-auto px-2.5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-1">
      {lobby ? (
        <>
          {invite}
          {people}
        </>
      ) : (
        <>
          {people}
          {roomCode}
          {invite}
        </>
      )}

      {/* Host settings */}
      {isHost ? (
        <>
          <div className={HEADING}>Room settings</div>
          <SettingRow
            title="Everyone can control"
            detail="Off: only you can play, pause, seek or change episodes."
            checked={room.control_mode === 'everyone'}
            onChange={(v) => run(() => session.updateSettings({ control_mode: v ? 'everyone' : 'host' }))}
          />
          <SettingRow
            title="Wait for everyone"
            detail="Pause for anyone who’s buffering. Off: slow connections catch up on their own."
            checked={room.wait_for_all}
            onChange={(v) => run(() => session.updateSettings({ wait_for_all: v }))}
          />
          <SettingRow
            title="Lock room"
            detail="Only people you invite can join."
            checked={room.locked}
            onChange={(v) => run(() => session.updateSettings({ locked: v }))}
          />
        </>
      ) : (
        room.control_mode === 'host' && (
          <p className="px-3 pt-4 text-xs text-white/70">Only the host can control playback in this room.</p>
        )
      )}

      {err && <p className="px-3 pt-3 text-sm text-danger">{err}</p>}

      {!lobby && (
        <div className="px-2.5 pt-5">
          <button
            type="button"
            onClick={onLeave}
            className="w-full inline-flex items-center justify-center gap-2 h-11 rounded-full bg-white/[0.1] hover:bg-white/[0.16] text-sm font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          >
            <LogOut className="w-4 h-4" aria-hidden="true" />
            Leave room
          </button>
        </div>
      )}
    </div>
  );
}

function statusLabel(m: TogetherMember, lobby: boolean): string {
  if (!m.can_watch) return 'Can’t watch this title';
  if (m.playback_failed && m.status !== 'away') return 'The video won’t play for them';
  if (lobby && m.status !== 'away') return m.start_ready ? 'Ready' : 'Not ready yet';
  switch (m.status) {
    case 'ready':
      return 'Ready';
    case 'buffering':
      return 'Buffering…';
    case 'away':
      return 'Away';
    default:
      return 'Loading…';
  }
}

function MemberRow({
  member,
  lobby,
  isMe,
  canRemove,
  onRemove,
}: {
  member: TogetherMember;
  lobby: boolean;
  isMe: boolean;
  canRemove: boolean;
  onRemove: () => void;
}) {
  const dot =
    !member.can_watch || member.status === 'away' || member.playback_failed
      ? 'bg-white/30'
      : (lobby ? member.start_ready : member.status === 'ready')
        ? 'bg-healthy'
        : 'bg-warning';
  return (
    <li className="flex items-center gap-3 min-h-12 px-3 py-1.5 rounded-xl">
      <span className="relative shrink-0">
        <ProfileAvatar
          size="sm"
          displayName={member.display_name}
          avatarUrl={member.avatar_url}
          avatarIcon={member.avatar_icon}
          decorative
        />
        <span className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full ring-2 ring-[#141417] ${dot}`} aria-hidden="true" />
      </span>
      <span className="flex flex-col gap-0.5 min-w-0 flex-1">
        <span className="flex items-center gap-1.5 text-sm font-medium text-white truncate">
          {member.display_name}
          {isMe && <span className="text-white/70 font-normal">(you)</span>}
          {member.is_host && <Crown className="w-3.5 h-3.5 text-white/75 shrink-0" aria-label="Host" />}
        </span>
        <span className="text-xs text-white/70 truncate">{statusLabel(member, lobby)}</span>
      </span>
      {canRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${member.display_name}`}
          title="Remove from room"
          className="w-11 h-11 shrink-0 rounded-full grid place-items-center text-white/75 hover:text-white hover:bg-white/12 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
        >
          <UserMinus className="w-4 h-4" aria-hidden="true" />
        </button>
      )}
    </li>
  );
}

function SettingRow({
  title,
  detail,
  checked,
  onChange,
}: {
  title: string;
  detail: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4 px-3 py-2.5">
      <div className="min-w-0">
        <div className="text-sm font-medium text-white">{title}</div>
        <div className="text-xs leading-relaxed text-white/70">{detail}</div>
      </div>
      <Switch checked={checked} onChange={onChange} label={title} size="sm" />
    </div>
  );
}
