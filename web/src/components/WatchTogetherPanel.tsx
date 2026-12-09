import { useState } from 'react';
import { Check, Copy, Crown, Loader2, LogOut, QrCode, UserMinus, Users } from 'lucide-react';
import { ApiError, type TogetherMember, type TogetherRoom } from '../lib/api';
import { copyText } from '../lib/clipboard';
import {
  formatTogetherCode,
  togetherJoinUrl,
  useTogetherRoom,
  type WatchTogetherSession,
} from '../lib/watchTogether';
import { ProfileAvatar } from './ProfileAvatar';
import { QRCode } from './QRCode';
import { Switch } from './Switch';

/**
 * Body of the player's Watch Together side panel: start a room, or (in one) share the code,
 * see who's here and, as host, set who controls playback.
 */
export function WatchTogetherPanel({
  session,
  onStart,
  onLeave,
}: {
  session: WatchTogetherSession | null;
  onStart: () => Promise<void>;
  onLeave: () => void;
}) {
  const room = useTogetherRoom(session);
  if (!session || !room) return <StartRoom onStart={onStart} />;
  return <RoomDetails session={session} room={room} onLeave={onLeave} />;
}

function StartRoom({ onStart }: { onStart: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  return (
    <div className="flex-1 overflow-y-auto px-5 pb-6 pt-1 space-y-4">
      <div className="w-12 h-12 rounded-full grid place-items-center bg-white/[0.08]">
        <Users className="w-5 h-5" aria-hidden="true" />
      </div>
      <p className="text-sm leading-relaxed text-white/75">
        Watch in sync with other people on this server. Everyone streams on their own device and picks
        their own audio and subtitles; play, pause and seeking stay together.
      </p>
      {err && <p className="text-sm text-[#FF6961]">{err}</p>}
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setErr('');
          try {
            await onStart();
          } catch (e) {
            setErr(e instanceof ApiError ? e.message : 'Couldn’t start a room. Try again.');
          } finally {
            setBusy(false);
          }
        }}
        className="w-full inline-flex items-center justify-center gap-2 h-11 rounded-full bg-white text-[#09090B] text-sm font-semibold hover:bg-white/90 disabled:opacity-60 cursor-pointer"
      >
        {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Users className="w-4 h-4" aria-hidden="true" />}
        Start a room
      </button>
    </div>
  );
}

function RoomDetails({
  session,
  room,
  onLeave,
}: {
  session: WatchTogetherSession;
  room: TogetherRoom;
  onLeave: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [showQR, setShowQR] = useState(false);
  const [err, setErr] = useState('');
  const isHost = session.isHost;

  const run = async (fn: () => Promise<void>) => {
    setErr('');
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Something went wrong. Try again.');
    }
  };

  return (
    <div className="flex-1 overflow-y-auto px-2.5 pb-5 pt-1">
      {/* Invite */}
      <div className="mx-2.5 rounded-2xl bg-white/[0.06] px-4 py-4">
        <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-white/55">Room code</div>
        <div className="mt-1 flex items-center justify-between gap-3">
          <span className="text-[28px] font-semibold tracking-[0.12em] tabular-nums select-all">
            {formatTogetherCode(room.code)}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setShowQR((v) => !v)}
              aria-pressed={showQR}
              aria-label={showQR ? 'Hide QR code' : 'Show QR code'}
              title={showQR ? 'Hide QR code' : 'Show QR code'}
              className={`inline-flex items-center justify-center w-9 h-9 rounded-full cursor-pointer ${
                showQR ? 'bg-white/[0.22]' : 'bg-white/[0.1] hover:bg-white/[0.16]'
              }`}
            >
              <QrCode className="w-4 h-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={async () => {
                if (await copyText(togetherJoinUrl(room.code))) {
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 2000);
                }
              }}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full bg-white/[0.1] hover:bg-white/[0.16] text-[13px] font-semibold cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
              {copied ? 'Copied' : 'Copy link'}
            </button>
          </div>
        </div>
        {showQR && (
          <div className="mt-3 flex flex-col items-center gap-2">
            <div className="rounded-xl bg-white p-2">
              <QRCode value={togetherJoinUrl(room.code)} label={`QR code to join room ${formatTogetherCode(room.code)}`} />
            </div>
            <span className="text-xs text-white/60">Scan with a phone camera to join</span>
          </div>
        )}
        <p className="mt-2 text-xs leading-relaxed text-white/60">
          Anyone with an account on this server can join with the link, or by entering the code under
          Join Watch Together.
          {room.locked ? ' The room is locked, so nobody new can join.' : ''}
        </p>
      </div>

      {/* People */}
      <div className="px-3 pt-5 pb-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-white/55">
        Watching · {room.members.length} of {room.max_participants}
      </div>
      <ul>
        {room.members.map((m) => (
          <MemberRow
            key={m.id}
            member={m}
            isMe={m.id === session.memberId}
            canRemove={isHost && m.id !== session.memberId}
            onRemove={() => run(() => session.removeMember(m.id))}
          />
        ))}
      </ul>

      {/* Host settings */}
      {isHost ? (
        <>
          <div className="px-3 pt-5 pb-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-white/55">
            Room settings
          </div>
          <SettingRow
            title="Everyone can control"
            detail="Off: only you can play, pause, seek or change episodes."
            checked={room.control_mode === 'everyone'}
            onChange={(v) => run(() => session.updateSettings({ control_mode: v ? 'everyone' : 'host' }))}
          />
          <SettingRow
            title="Wait for everyone"
            detail="Pause for anyone who's buffering. Off: slow connections catch up on their own."
            checked={room.wait_for_all}
            onChange={(v) => run(() => session.updateSettings({ wait_for_all: v }))}
          />
          <SettingRow
            title="Lock room"
            detail="Stop new people joining."
            checked={room.locked}
            onChange={(v) => run(() => session.updateSettings({ locked: v }))}
          />
        </>
      ) : (
        room.control_mode === 'host' && (
          <p className="px-3 pt-4 text-xs text-white/60">Only the host can control playback in this room.</p>
        )
      )}

      {err && <p className="px-3 pt-3 text-sm text-[#FF6961]">{err}</p>}

      <div className="px-2.5 pt-5">
        <button
          type="button"
          onClick={onLeave}
          className="w-full inline-flex items-center justify-center gap-2 h-11 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-sm font-semibold cursor-pointer"
        >
          <LogOut className="w-4 h-4" aria-hidden="true" />
          Leave room
        </button>
      </div>
    </div>
  );
}

function statusLabel(m: TogetherMember): string {
  if (!m.can_watch) return 'Can’t watch this title';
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
  isMe,
  canRemove,
  onRemove,
}: {
  member: TogetherMember;
  isMe: boolean;
  canRemove: boolean;
  onRemove: () => void;
}) {
  const dot =
    !member.can_watch || member.status === 'away'
      ? 'bg-white/30'
      : member.status === 'ready'
        ? 'bg-[#30D158]'
        : 'bg-[#FFD60A]';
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
          {isMe && <span className="text-white/55 font-normal">(you)</span>}
          {member.is_host && <Crown className="w-3.5 h-3.5 text-white/70 shrink-0" aria-label="Host" />}
        </span>
        <span className="text-xs text-white/60 truncate">{statusLabel(member)}</span>
      </span>
      {canRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${member.display_name}`}
          title="Remove from room"
          className="w-8 h-8 shrink-0 rounded-full grid place-items-center text-white/60 hover:text-white hover:bg-white/10 cursor-pointer"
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
        <div className="text-xs leading-relaxed text-white/60">{detail}</div>
      </div>
      <Switch checked={checked} onChange={onChange} label={title} size="sm" />
    </div>
  );
}
