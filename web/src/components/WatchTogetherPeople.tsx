import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Check, Loader2, Pencil, Plus, Star, Trash2, Users, X } from 'lucide-react';
import {
  api,
  ApiError,
  type TogetherGroup,
  type TogetherInvite,
  type TogetherInvitePolicy,
  type TogetherPeople,
  type TogetherPerson,
} from '../lib/api';
import { ProfileAvatar } from './ProfileAvatar';
import { togetherItemLabel, useInviteItems } from './WatchTogetherInviteToasts';

const MAX_GROUP = 15;

const POLICIES: { value: TogetherInvitePolicy; label: string; detail: string }[] = [
  { value: 'everyone', label: 'Anyone on this server', detail: 'Anyone who knows your username.' },
  { value: 'favourites', label: 'Only my favourites', detail: 'People you’ve starred below.' },
  { value: 'nobody', label: 'Nobody', detail: 'No one can invite you, including your household.' },
];

const sectionTitle = 'text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-secondary';
const card = 'rounded-2xl bg-surface border border-tone/10 p-5 sm:p-6';
const input =
  'w-full min-w-0 h-10 px-3.5 rounded-lg bg-canvas border border-hairline text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50';
const secondaryButton =
  'inline-flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-lg bg-tone/[0.08] hover:bg-tone/[0.14] border border-hairline text-[13px] font-medium text-ink disabled:opacity-50 cursor-pointer';

/** Invites waiting for you, with Join and Decline. */
export function WatchTogetherPendingInvites({
  invites,
  onAccept,
  onDecline,
}: {
  invites: TogetherInvite[];
  onAccept: (invite: TogetherInvite) => Promise<void>;
  onDecline: (invite: TogetherInvite) => Promise<void>;
}) {
  const items = useInviteItems(invites);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState('');
  if (invites.length === 0) return null;
  const act = async (inv: TogetherInvite, accept: boolean) => {
    setBusy(inv.room_id);
    setErr('');
    try {
      await (accept ? onAccept(inv) : onDecline(inv));
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className={card} aria-labelledby="wt-invites">
      <h2 id="wt-invites" className={sectionTitle}>
        Invites
      </h2>
      <ul className="mt-3 divide-y divide-hairline">
        {invites.map((inv) => (
          <li key={inv.room_id} className="flex items-center gap-3 py-3">
            <ProfileAvatar
              size="sm"
              displayName={inv.from_display_name}
              avatarUrl={inv.from_avatar_url}
              avatarIcon={inv.from_avatar_icon}
              decorative
            />
            <div className="min-w-0 flex-1">
              <p className="text-sm text-ink leading-snug">
                <span className="font-semibold">{inv.from_display_name}</span> ·{' '}
                {togetherItemLabel(items[inv.item_id])}
              </p>
              <p className="text-xs text-ink-secondary">
                {inv.state === 'lobby' ? 'Waiting to start' : 'Already watching'} · {inv.member_count} in the room
              </p>
            </div>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void act(inv, true)}
              className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-accent hover:bg-accent-hover text-on-accent text-[13px] font-semibold disabled:opacity-60 cursor-pointer"
            >
              {busy === inv.room_id && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
              Join
            </button>
            <button type="button" disabled={busy !== null} onClick={() => void act(inv, false)} className={secondaryButton}>
              Decline
            </button>
          </li>
        ))}
      </ul>
      {err && <p className="mt-2 text-xs text-danger">{err}</p>}
    </section>
  );
}

/**
 * Your Watch Together people: who can invite you, favourites (added by exact username) and saved
 * groups for inviting several people at once.
 */
export function WatchTogetherPeople() {
  const [data, setData] = useState<TogetherPeople | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [err, setErr] = useState('');
  const [username, setUsername] = useState('');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<TogetherGroup | 'new' | null>(null);

  const load = useCallback(() => {
    api
      .getTogetherPeople()
      .then((d) => {
        setData(d);
        setLoadErr('');
      })
      .catch((e: unknown) => setLoadErr(e instanceof ApiError ? e.message : 'Couldn’t load your people.'));
  }, []);
  useEffect(load, [load]);

  const run = async (fn: () => Promise<unknown>) => {
    setErr('');
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Something went wrong. Try again.');
    }
    load();
  };

  const onAdd = async (e: FormEvent) => {
    e.preventDefault();
    const name = username.trim().replace(/^@/, '');
    if (!name) return;
    setAdding(true);
    setErr('');
    try {
      await api.addTogetherPerson(name);
      setUsername('');
      load();
    } catch (e) {
      setErr(
        e instanceof ApiError && e.status === 404
          ? `There’s no one called “${name}” you can add. Usernames must match exactly.`
          : e instanceof ApiError
            ? e.message
            : 'Couldn’t add them. Try again.',
      );
    } finally {
      setAdding(false);
    }
  };

  if (!data) {
    return (
      <section className={card}>
        <p className="text-sm text-ink-secondary">{loadErr || 'Loading your people…'}</p>
      </section>
    );
  }

  return (
    <>
      <section className={card} aria-labelledby="wt-policy">
        <h2 id="wt-policy" className={sectionTitle}>
          Who can invite you
        </h2>
        <div role="radiogroup" aria-labelledby="wt-policy" className="mt-3 grid gap-2 sm:grid-cols-3">
          {POLICIES.map((p) => {
            const on = data.invite_policy === p.value;
            return (
              <button
                key={p.value}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => {
                  setData({ ...data, invite_policy: p.value });
                  void run(() => api.setTogetherInvitePolicy(p.value));
                }}
                className={`flex flex-col justify-start text-left rounded-xl border px-3.5 py-3 cursor-pointer transition-colors ${
                  on ? 'border-tone/45 bg-tone/[0.1]' : 'border-hairline hover:border-tone/25'
                }`}
              >
                <span className="w-full flex items-center justify-between gap-2 text-sm font-medium text-ink">
                  {p.label}
                  {on && <Check className="w-4 h-4 shrink-0" aria-hidden="true" />}
                </span>
                <span className="block mt-0.5 text-xs text-ink-secondary">{p.detail}</span>
              </button>
            );
          })}
        </div>
        <p className="mt-3 text-xs text-ink-secondary">Profiles in your own household can invite you unless set to Nobody.</p>
      </section>

      <section className={card} aria-labelledby="wt-people">
        <h2 id="wt-people" className={sectionTitle}>
          People
        </h2>
        <form onSubmit={onAdd} className="mt-3 flex gap-2">
          <input
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="Add a favourite by username"
            aria-label="Add a favourite by username"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={64}
            className={input}
          />
          <button type="submit" disabled={!username.trim() || adding} className={secondaryButton}>
            {adding ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Plus className="w-3.5 h-3.5" aria-hidden="true" />}
            Add
          </button>
        </form>
        {err && <p className="mt-2 text-xs text-danger">{err}</p>}
        {data.people.length === 0 ? (
          <p className="mt-4 text-sm text-ink-secondary">
            People you watch with show up here, so you can invite them again in one tap.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-hairline">
            {data.people.map((p) => (
              <li key={p.user_id} className="flex items-center gap-3 py-2.5">
                <ProfileAvatar size="sm" displayName={p.display_name} avatarUrl={p.avatar_url} avatarIcon={p.avatar_icon} decorative />
                <span className="flex flex-col min-w-0 flex-1">
                  <span className="text-sm font-medium text-ink truncate">{p.display_name}</span>
                  <span className="text-xs text-ink-secondary truncate">
                    {p.household ? 'Your household' : `@${p.username}`}
                  </span>
                </span>
                <FavouriteButton person={p} onToggle={() => void run(() => api.setTogetherFavourite(p.user_id, !p.favourite))} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={card} aria-labelledby="wt-groups">
        <div className="flex items-center justify-between gap-3">
          <h2 id="wt-groups" className={sectionTitle}>
            Groups
          </h2>
          {editing === null && data.people.length > 0 && (
            <button type="button" onClick={() => setEditing('new')} className={secondaryButton}>
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              New group
            </button>
          )}
        </div>
        {editing !== null && (
          <GroupEditor
            people={data.people}
            group={editing === 'new' ? null : editing}
            onCancel={() => setEditing(null)}
            onSave={async (name, ids) => {
              if (editing === 'new') await api.createTogetherGroup(name, ids);
              else await api.updateTogetherGroup(editing.id, { name, member_ids: ids });
              setEditing(null);
              load();
            }}
          />
        )}
        {data.groups.length === 0 && editing === null ? (
          <p className="mt-3 text-sm text-ink-secondary">
            {data.people.length > 0
              ? 'Save a few people as a group to invite them all at once.'
              : 'Once you have people, you can save them as groups.'}
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-hairline">
            {data.groups.map((g) => (
              <li key={g.id} className="flex items-center gap-3 py-2.5">
                <span className="w-8 h-8 shrink-0 rounded-full grid place-items-center bg-tone/[0.08] text-ink">
                  <Users className="w-4 h-4" aria-hidden="true" />
                </span>
                <span className="flex flex-col min-w-0 flex-1">
                  <span className="text-sm font-medium text-ink truncate">{g.name}</span>
                  <span className="text-xs text-ink-secondary truncate">
                    {g.members.map((m) => m.display_name).join(', ') || 'No one yet'}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => setEditing(g)}
                  aria-label={`Edit ${g.name}`}
                  title="Edit"
                  className="w-8 h-8 rounded-full grid place-items-center text-ink-secondary hover:text-ink hover:bg-tone/10 cursor-pointer"
                >
                  <Pencil className="w-4 h-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => void run(() => api.deleteTogetherGroup(g.id))}
                  aria-label={`Delete ${g.name}`}
                  title="Delete"
                  className="w-8 h-8 rounded-full grid place-items-center text-ink-secondary hover:text-danger hover:bg-danger/10 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

function FavouriteButton({ person, onToggle }: { person: TogetherPerson; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={person.favourite}
      aria-label={person.favourite ? `Remove ${person.display_name} from favourites` : `Add ${person.display_name} to favourites`}
      title={person.favourite ? 'Favourite' : 'Add to favourites'}
      className={`w-9 h-9 rounded-full grid place-items-center hover:bg-tone/10 cursor-pointer ${
        person.favourite ? 'text-[#FF9F0A]' : 'text-ink-secondary hover:text-ink'
      }`}
    >
      <Star className={`w-4 h-4 ${person.favourite ? 'fill-current' : ''}`} aria-hidden="true" />
    </button>
  );
}

function GroupEditor({
  people,
  group,
  onCancel,
  onSave,
}: {
  people: TogetherPerson[];
  group: TogetherGroup | null;
  onCancel: () => void;
  onSave: (name: string, memberIds: string[]) => Promise<void>;
}) {
  const [name, setName] = useState(group?.name ?? '');
  const [ids, setIds] = useState<Set<string>>(() => new Set(group?.members.map((m) => m.user_id)));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const toggle = (id: string) =>
    setIds((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else if (next.size < MAX_GROUP) next.add(id);
      return next;
    });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setErr('');
    try {
      await onSave(name.trim(), [...ids]);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Couldn’t save the group.');
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="mt-3 rounded-xl border border-hairline p-4 space-y-3">
      <input
        type="text"
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Group name, e.g. Friday films"
        aria-label="Group name"
        maxLength={60}
        autoFocus
        className={input}
      />
      <div className="text-xs text-ink-secondary">
        {ids.size} of up to {MAX_GROUP} people
      </div>
      <ul className="max-h-64 overflow-y-auto -mx-1">
        {people.map((p) => {
          const on = ids.has(p.user_id);
          return (
            <li key={p.user_id}>
              <label className="flex items-center gap-3 px-1 py-1.5 rounded-lg hover:bg-tone/[0.05] cursor-pointer">
                <input
                  type="checkbox"
                  checked={on}
                  disabled={!on && ids.size >= MAX_GROUP}
                  onChange={() => toggle(p.user_id)}
                  className="w-4 h-4 accent-current"
                />
                <ProfileAvatar size="sm" displayName={p.display_name} avatarUrl={p.avatar_url} avatarIcon={p.avatar_icon} decorative />
                <span className="text-sm text-ink truncate">{p.display_name}</span>
              </label>
            </li>
          );
        })}
      </ul>
      {err && <p className="text-xs text-danger">{err}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className={secondaryButton}>
          <X className="w-3.5 h-3.5" aria-hidden="true" />
          Cancel
        </button>
        <button
          type="submit"
          disabled={busy || !name.trim()}
          className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-accent hover:bg-accent-hover text-on-accent text-[13px] font-semibold disabled:opacity-60 cursor-pointer"
        >
          {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
          Save group
        </button>
      </div>
    </form>
  );
}
