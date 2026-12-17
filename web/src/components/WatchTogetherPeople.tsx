import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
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
  { value: 'favourites', label: 'Only my favourites', detail: 'People you’ve starred in your list.' },
  { value: 'nobody', label: 'Nobody', detail: 'No one can invite you, including your household.' },
];

const SECTION_HEADING = 'text-[18px] font-semibold tracking-[-0.02em] text-ink';
const PANEL = 'rounded-[24px] bg-surface border border-tone/[0.08] p-5 sm:p-6';
const PILL_INPUT =
  'w-full min-w-0 h-10 px-4 rounded-full bg-tone/[0.06] border border-tone/[0.12] focus:border-tone/40 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-ink/50 transition-colors';
const SECONDARY_PILL =
  'inline-flex items-center justify-center gap-1.5 h-10 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] border border-tone/[0.1] text-sm font-semibold text-ink disabled:opacity-45 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50';
const PRIMARY_PILL_SM =
  'inline-flex items-center justify-center gap-1.5 h-10 px-5 rounded-full bg-ink hover:opacity-90 text-canvas text-sm font-semibold disabled:opacity-45 transition-opacity cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50';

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
    <section className={PANEL} aria-labelledby="wt-invites">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="wt-invites" className={SECTION_HEADING}>
          Invites
        </h2>
        <span className="text-xs font-medium tabular-nums text-ink-secondary">
          {invites.length} waiting
        </span>
      </div>
      <ul className="mt-4 divide-y divide-tone/[0.08]">
        {invites.map((inv) => (
          <li key={inv.room_id} className="flex flex-wrap sm:flex-nowrap items-center gap-3 py-3.5 first:pt-0 last:pb-0">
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
              <p className="text-xs text-ink-secondary mt-0.5 tabular-nums">
                {inv.state === 'lobby' ? 'Waiting to start' : 'Already watching'} · {inv.member_count} in the room
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void act(inv, true)}
                className={PRIMARY_PILL_SM}
              >
                {busy === inv.room_id && <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin" aria-hidden="true" />}
                Join
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void act(inv, false)}
                className={SECONDARY_PILL}
              >
                Decline
              </button>
            </div>
          </li>
        ))}
      </ul>
      {err && (
        <p role="alert" className="mt-3 text-sm text-danger">
          {err}
        </p>
      )}
    </section>
  );
}

/**
 * Your Watch Together people: who can invite you, favourites (added by exact username) and saved
 * groups for inviting several people at once. Optionally wraps `lead` (pending invites + Join by
 * code) into a balanced two-column desktop grid.
 */
export function WatchTogetherPeople({ lead }: { lead?: ReactNode }) {
  const [data, setData] = useState<TogetherPeople | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [err, setErr] = useState('');
  const [username, setUsername] = useState('');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<TogetherGroup | 'new' | null>(null);
  const policyGroupRef = useRef<HTMLDivElement>(null);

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

  const selectPolicy = (nextPolicy: TogetherInvitePolicy) => {
    if (!data || data.invite_policy === nextPolicy) return;
    setData({ ...data, invite_policy: nextPolicy });
    void run(() => api.setTogetherInvitePolicy(nextPolicy));
  };

  const onPolicyKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!data) return;
    const idx = POLICIES.findIndex((p) => p.value === data.invite_policy);
    let next = -1;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = (idx + 1) % POLICIES.length;
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') next = (idx - 1 + POLICIES.length) % POLICIES.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = POLICIES.length - 1;
    if (next < 0) return;
    e.preventDefault();
    selectPolicy(POLICIES[next].value);
    policyGroupRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
  };

  const policySection = data ? (
    <section className={PANEL} aria-labelledby="wt-policy">
      <h2 id="wt-policy" className={SECTION_HEADING}>
        Who can invite you
      </h2>
      <div
        ref={policyGroupRef}
        role="radiogroup"
        aria-labelledby="wt-policy"
        onKeyDown={onPolicyKeyDown}
        className="mt-4 space-y-2"
      >
        {POLICIES.map((p) => {
          const on = data.invite_policy === p.value;
          return (
            <button
              key={p.value}
              type="button"
              role="radio"
              aria-checked={on}
              tabIndex={on ? 0 : -1}
              onClick={() => selectPolicy(p.value)}
              className={`w-full flex items-center justify-between gap-4 text-left rounded-[16px] border px-4 py-3.5 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50 ${
                on
                  ? 'border-tone/35 bg-tone/[0.09]'
                  : 'border-tone/[0.08] hover:border-tone/20 hover:bg-tone/[0.04]'
              }`}
            >
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-ink">{p.label}</span>
                <span className="block mt-0.5 text-xs text-ink-secondary">{p.detail}</span>
              </span>
              <span
                aria-hidden="true"
                className={`w-6 h-6 shrink-0 rounded-full grid place-items-center transition-colors ${
                  on ? 'bg-ink text-canvas' : 'border border-tone/20'
                }`}
              >
                {on && <Check className="w-3.5 h-3.5" strokeWidth={2.75} />}
              </span>
            </button>
          );
        })}
      </div>
      <p className="mt-3.5 text-xs text-ink-secondary leading-relaxed">
        Profiles in your own household can invite you unless set to Nobody.
      </p>
    </section>
  ) : null;

  const rightColumn = !data ? (
    <section className={PANEL}>
      <p className="text-sm text-ink-secondary">{loadErr || 'Loading your people…'}</p>
    </section>
  ) : (
    <>
      <section className={PANEL} aria-labelledby="wt-people">
        <h2 id="wt-people" className={SECTION_HEADING}>
          People
        </h2>
        <form onSubmit={onAdd} className="mt-4 flex gap-2.5">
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
            className={PILL_INPUT}
          />
          <button type="submit" disabled={!username.trim() || adding} className={`${SECONDARY_PILL} shrink-0`}>
            {adding ? <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" /> : <Plus className="w-4 h-4" aria-hidden="true" />}
            Add
          </button>
        </form>
        {err && (
          <p role="alert" className="mt-2.5 text-sm text-danger">
            {err}
          </p>
        )}
        {data.people.length === 0 ? (
          <p className="mt-4 text-sm text-ink-secondary leading-relaxed">
            People you watch with show up here, so you can invite them again in one tap.
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-tone/[0.06]">
            {data.people.map((p) => (
              <li key={p.user_id} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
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

      <section className={PANEL} aria-labelledby="wt-groups">
        <div className="flex items-center justify-between gap-3">
          <h2 id="wt-groups" className={SECTION_HEADING}>
            Groups
          </h2>
          {editing === null && data.people.length > 0 && (
            <button type="button" onClick={() => setEditing('new')} className={SECONDARY_PILL}>
              <Plus className="w-4 h-4" aria-hidden="true" />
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
          <p className="mt-3 text-sm text-ink-secondary leading-relaxed">
            {data.people.length > 0
              ? 'Save a few people as a group to invite them all at once.'
              : 'Once you have people, you can save them as groups.'}
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-tone/[0.06]">
            {data.groups.map((g) => (
              <li key={g.id} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                <span className="w-9 h-9 shrink-0 rounded-full grid place-items-center bg-tone/[0.08] text-ink">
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
                  className="w-11 h-11 rounded-full grid place-items-center text-ink-secondary hover:text-ink hover:bg-tone/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50"
                >
                  <Pencil className="w-4 h-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => void run(() => api.deleteTogetherGroup(g.id))}
                  aria-label={`Delete ${g.name}`}
                  title="Delete"
                  className="w-11 h-11 rounded-full grid place-items-center text-ink-secondary hover:text-danger hover:bg-danger/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50"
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

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] gap-6 items-start">
      <div className="space-y-6">
        {lead}
        {policySection}
      </div>
      <div className="space-y-6">{rightColumn}</div>
    </div>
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
      className={`w-11 h-11 rounded-full grid place-items-center hover:bg-tone/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50 ${
        person.favourite ? 'text-warning' : 'text-ink-secondary hover:text-ink'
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
    <form onSubmit={submit} className="mt-4 rounded-[18px] bg-tone/[0.04] border border-tone/[0.08] p-4 space-y-3.5">
      <input
        type="text"
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Group name, e.g. Friday films"
        aria-label="Group name"
        maxLength={60}
        autoFocus
        className={PILL_INPUT}
      />
      <div className="text-xs text-ink-secondary tabular-nums px-1">
        {ids.size} of up to {MAX_GROUP} people
      </div>
      <ul className="max-h-64 overflow-y-auto -mx-1">
        {people.map((p) => {
          const on = ids.has(p.user_id);
          return (
            <li key={p.user_id}>
              <label className="flex items-center gap-3 px-2 py-2 rounded-[12px] hover:bg-tone/[0.06] cursor-pointer transition-colors">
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
      {err && (
        <p role="alert" className="text-sm text-danger">
          {err}
        </p>
      )}
      <div className="flex justify-end gap-2 pt-1">
        <button type="button" onClick={onCancel} className={SECONDARY_PILL}>
          <X className="w-4 h-4" aria-hidden="true" />
          Cancel
        </button>
        <button type="submit" disabled={busy || !name.trim()} className={PRIMARY_PILL_SM}>
          {busy && <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />}
          Save group
        </button>
      </div>
    </form>
  );
}
