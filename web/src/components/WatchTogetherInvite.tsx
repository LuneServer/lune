import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Check, Loader2, Send, Star, Users } from 'lucide-react';
import {
  api,
  type TogetherInviteResult,
  type TogetherPeople,
  type TogetherPerson,
  type TogetherRoom,
} from '../lib/api';
import { formatServerError } from '../lib/errorMessage';
import type { WatchTogetherSession } from '../lib/watchTogether';
import { ProfileAvatar } from './ProfileAvatar';

function resultText(r: TogetherInviteResult): string {
  switch (r.status) {
    case 'invited':
      return `Invited ${r.name}`;
    case 'already_here':
      return `${r.name} is already here`;
    case 'cant_watch':
      return `${r.name} can’t watch this title`;
    default:
      return `Couldn’t invite ${r.name}. Check the username; they may not be taking invites.`;
  }
}

/**
 * Invite people into the room: by exact username, from people you've watched with and your
 * favourites, or a whole saved group at once. Lives in the player's (always dark) room panel.
 */
export function WatchTogetherInvite({ session, room }: { session: WatchTogetherSession; room: TogetherRoom }) {
  const [people, setPeople] = useState<TogetherPeople | null>(null);
  const [username, setUsername] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [results, setResults] = useState<TogetherInviteResult[]>([]);
  const [err, setErr] = useState('');

  const loadPeople = useCallback(() => {
    api
      .getTogetherPeople()
      .then(setPeople)
      .catch(() => setPeople({ people: [], groups: [], invite_policy: 'everyone' }));
  }, []);
  useEffect(loadPeople, [loadPeople]);

  // Only the host can invite into a locked room.
  const canInvite = !room.locked || session.isHost;
  const here = new Set(room.members.map((m) => m.user_id));
  const invited = new Set(room.invited.map((i) => i.user_id));

  const send = async (key: string, body: { usernames?: string[]; user_ids?: string[]; group_ids?: string[] }) => {
    setBusy(key);
    setErr('');
    try {
      const res = await session.invite(body);
      setResults(res);
      // Anyone you've invited joins your people list.
      if (res.some((r) => r.status === 'invited')) loadPeople();
      return res;
    } catch (e) {
      setErr(formatServerError(e, 'Couldn’t send the invite. Try again.'));
      return null;
    } finally {
      setBusy(null);
    }
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const name = username.trim().replace(/^@/, '');
    if (!name) return;
    const res = await send('username', { usernames: [name] });
    if (res?.every((r) => r.status !== 'unavailable')) setUsername('');
  };

  const toggleFavourite = async (p: TogetherPerson) => {
    setPeople((cur) =>
      cur && {
        ...cur,
        people: cur.people.map((x) => (x.user_id === p.user_id ? { ...x, favourite: !p.favourite } : x)),
      },
    );
    await api.setTogetherFavourite(p.user_id, !p.favourite).catch(loadPeople);
  };

  if (!canInvite) {
    return <p className="px-3 text-xs text-white/70">The host has locked this room, so only they can invite people.</p>;
  }

  // Anyone already watching is listed under Watching (or in the lobby), so not again here.
  const others = (people?.people ?? []).filter((p) => !here.has(p.user_id));
  // Someone another member invited may not be among this viewer's people.
  const invitedByOthers = room.invited.filter((i) => !others.some((p) => p.user_id === i.user_id));

  return (
    <div className="space-y-1">
      <form onSubmit={onSubmit} className="mx-2.5 flex items-center gap-2">
        <input
          type="text"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          placeholder="Username"
          aria-label="Invite by username"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={64}
          className="flex-1 min-w-0 h-11 px-4 rounded-full bg-white/[0.08] border border-white/12 text-base sm:text-sm text-white placeholder:text-white/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
        />
        <button
          type="submit"
          disabled={!username.trim() || busy !== null}
          className="inline-flex items-center gap-1.5 h-11 px-4 rounded-full bg-white/[0.16] hover:bg-white/[0.22] text-white text-[13px] font-semibold transition-colors disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
        >
          {busy === 'username' ? (
            <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin" aria-hidden="true" />
          ) : (
            <Send className="w-3.5 h-3.5" aria-hidden="true" />
          )}
          Invite
        </button>
      </form>
      <p className="px-3 pt-1 text-xs text-white/70">Type their exact username. They’ll get an invite wherever they’re signed in.</p>

      {(results.length > 0 || err) && (
        <ul role="status" className="mx-2.5 mt-2 space-y-1 rounded-xl bg-white/[0.06] px-3 py-2">
          {err && <li className="text-xs text-danger">{err}</li>}
          {results.map((r, i) => (
            <li
              key={`${r.user_id ?? r.name}-${i}`}
              className={`text-xs ${r.status === 'invited' || r.status === 'already_here' ? 'text-white/85' : 'text-warning'}`}
            >
              {resultText(r)}
            </li>
          ))}
        </ul>
      )}

      {people && people.groups.length > 0 && (
        <>
          <div className="px-3 pt-4 pb-1 text-[13px] font-semibold text-white/70">Groups</div>
          <ul>
            {people.groups.map((g) => {
              const pending = g.members.filter((m) => !here.has(m.user_id) && !invited.has(m.user_id));
              return (
                <li key={g.id} className="flex items-center gap-3 min-h-12 px-3 py-1.5">
                  <span className="w-8 h-8 shrink-0 rounded-full grid place-items-center bg-white/[0.08]">
                    <Users className="w-4 h-4" aria-hidden="true" />
                  </span>
                  <span className="flex flex-col min-w-0 flex-1">
                    <span className="text-sm font-medium truncate">{g.name}</span>
                    <span className="text-xs text-white/70 truncate">
                      {g.members.map((m) => m.display_name).join(', ') || 'No one yet'}
                    </span>
                  </span>
                  <InviteButton
                    done={g.members.length > 0 && pending.length === 0}
                    busy={busy === `g:${g.id}`}
                    disabled={busy !== null || g.members.length === 0}
                    onClick={() => void send(`g:${g.id}`, { group_ids: [g.id] })}
                  />
                </li>
              );
            })}
          </ul>
        </>
      )}

      {people === null ? (
        <div className="px-3 pt-4 text-xs text-white/70">Loading your people…</div>
      ) : (
        others.length + invitedByOthers.length > 0 && (
          <>
            <div className="px-3 pt-4 pb-1 text-[13px] font-semibold text-white/70">People</div>
            <ul>
              {others.map((p) => {
                const isInvited = invited.has(p.user_id);
                return (
                  <li key={p.user_id} className="flex items-center gap-3 min-h-12 px-3 py-1.5">
                    <ProfileAvatar
                      size="sm"
                      displayName={p.display_name}
                      avatarUrl={p.avatar_url}
                      avatarIcon={p.avatar_icon}
                      decorative
                    />
                    <span className="flex flex-col min-w-0 flex-1">
                      <span className="text-sm font-medium truncate">{p.display_name}</span>
                      <span className="text-xs text-white/70 truncate">
                        {p.household ? 'Your household' : `@${p.username}`}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => void toggleFavourite(p)}
                      aria-pressed={p.favourite}
                      aria-label={p.favourite ? `Remove ${p.display_name} from favourites` : `Add ${p.display_name} to favourites`}
                      title={p.favourite ? 'Favourite' : 'Add to favourites'}
                      className={`w-11 h-11 shrink-0 rounded-full grid place-items-center hover:bg-white/12 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${
                        p.favourite ? 'text-warning' : 'text-white/70 hover:text-white'
                      }`}
                    >
                      <Star className={`w-4 h-4 ${p.favourite ? 'fill-current' : ''}`} aria-hidden="true" />
                    </button>
                    <InviteButton
                      done={isInvited}
                      busy={busy === `p:${p.user_id}`}
                      disabled={busy !== null}
                      onClick={() => void send(`p:${p.user_id}`, { user_ids: [p.user_id] })}
                    />
                  </li>
                );
              })}
              {invitedByOthers.map((i) => (
                <li key={i.user_id} className="flex items-center gap-3 min-h-12 px-3 py-1.5">
                  <ProfileAvatar
                    size="sm"
                    displayName={i.display_name}
                    avatarUrl={i.avatar_url}
                    avatarIcon={i.avatar_icon}
                    decorative
                  />
                  <span className="flex flex-col min-w-0 flex-1">
                    <span className="text-sm font-medium truncate">{i.display_name}</span>
                    <span className="text-xs text-white/70 truncate">Invited by {i.invited_by}</span>
                  </span>
                  <InviteButton done busy={false} disabled onClick={() => {}} />
                </li>
              ))}
            </ul>
          </>
        )
      )}
    </div>
  );
}

function InviteButton({
  done,
  busy,
  disabled,
  onClick,
}: {
  done: boolean;
  busy: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  if (done) {
    return (
      <span className="inline-flex items-center justify-end gap-1 w-[84px] text-xs text-white/70">
        <Check className="w-3.5 h-3.5" aria-hidden="true" />
        Invited
      </span>
    );
  }
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="inline-flex items-center justify-center gap-1.5 w-[84px] h-11 rounded-full bg-white/[0.12] hover:bg-white/[0.18] transition-colors disabled:opacity-50 text-[13px] font-semibold cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
    >
      {busy && <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin" aria-hidden="true" />}
      Invite
    </button>
  );
}
