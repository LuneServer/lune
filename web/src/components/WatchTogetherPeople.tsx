import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { Check, ChevronDown, Loader2, Pencil, Star, Trash2, Users, X } from 'lucide-react';
import {
  api,
  ApiError,
  type TogetherGroup,
  type TogetherInvite,
  type TogetherInvitePolicy,
  type TogetherPeople,
  type TogetherPerson,
} from '../lib/api';
import { artworkSrcSet, artworkThumbUrl } from '../lib/artworkUrl';
import { formatServerError } from '../lib/errorMessage';
import { ProfileAvatar } from './ProfileAvatar';
import { togetherItemLabel, useInviteItems } from './WatchTogetherInviteToasts';

const MAX_GROUP = 15;

const POLICIES: { value: TogetherInvitePolicy; label: string; detail: string }[] = [
  { value: 'everyone', label: 'Anyone on this server', detail: 'They need to know your username.' },
  { value: 'favourites', label: 'Only my favourites', detail: 'People you’ve starred in your list.' },
  { value: 'nobody', label: 'Nobody', detail: 'No one can invite you, including your household.' },
];

const SECTION_HEADING = 'text-xl font-semibold tracking-[-0.02em] text-ink';
/** Quiet text button at the end of a section heading. */
const HEADING_ACTION =
  'inline-flex items-center h-11 px-3 -mr-3 rounded-full text-sm font-medium text-ink-secondary hover:text-ink transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50';
const PANEL = 'rounded-[24px] bg-surface border border-tone/[0.08] p-[18px]';
const PILL_INPUT =
  'w-full min-w-0 h-11 px-4 rounded-full bg-tone/[0.06] border border-tone/[0.12] focus:border-tone/40 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-ink/50 transition-colors';
const SECONDARY_PILL =
  'inline-flex items-center justify-center gap-1.5 h-11 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] border border-tone/[0.1] text-sm font-semibold text-ink disabled:opacity-45 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50';
const PRIMARY_PILL_SM =
  'inline-flex items-center justify-center gap-1.5 h-11 px-5 rounded-full bg-ink hover:opacity-90 text-canvas text-sm font-semibold disabled:opacity-45 transition-opacity cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50';

/** Invites waiting for you, with Join and Not now (which declines). */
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
      setErr(formatServerError(e, 'Something went wrong. Try again.'));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section aria-label="Invitations">
      <ul className="space-y-3">
        {invites.map((inv) => {
          const item = items[inv.item_id];
          const poster = item?.poster_url;
          return (
            <li key={inv.room_id} className={PANEL}>
              <div className="flex items-center gap-4">
                {poster ? (
                  <img
                    src={artworkThumbUrl(poster, 160)}
                    srcSet={artworkSrcSet(poster, [160, 360])}
                    sizes="52px"
                    alt=""
                    className="w-[52px] aspect-[2/3] shrink-0 rounded-[9px] object-cover bg-elevated"
                  />
                ) : (
                  <ProfileAvatar
                    size="md"
                    displayName={inv.from_display_name}
                    avatarUrl={inv.from_avatar_url}
                    avatarIcon={inv.from_avatar_icon}
                    decorative
                  />
                )}
                <div className="min-w-0">
                  <h2 className="text-base font-semibold tracking-[-0.01em] text-ink leading-snug">
                    {inv.from_display_name} {inv.state === 'lobby' ? 'is waiting for you' : 'is already watching'}
                  </h2>
                  <p className="mt-0.5 text-sm text-ink-secondary tabular-nums">
                    {togetherItemLabel(item)}
                    {inv.member_count > 1 ? ` · ${inv.member_count} people there` : ''}
                  </p>
                </div>
              </div>
              <div className="mt-3.5 flex gap-2">
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void act(inv, true)}
                  className={`${PRIMARY_PILL_SM} flex-1`}
                >
                  {busy === inv.room_id && <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin" aria-hidden="true" />}
                  Join
                </button>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void act(inv, false)}
                  className={`${SECONDARY_PILL} flex-1`}
                >
                  Not now
                </button>
              </div>
            </li>
          );
        })}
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
 * groups for inviting several people at once. `lead` (pending invites + Join by code) comes first:
 * above everything on phones, in the left column on desktop.
 */
export function WatchTogetherPeople({ lead }: { lead?: ReactNode }) {
  const [data, setData] = useState<TogetherPeople | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [err, setErr] = useState('');
  const [username, setUsername] = useState('');
  const [adding, setAdding] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [policyOpen, setPolicyOpen] = useState(false);
  const [editing, setEditing] = useState<TogetherGroup | 'new' | null>(null);
  const policyGroupRef = useRef<HTMLDivElement>(null);

  const load = useCallback(() => {
    api
      .getTogetherPeople()
      .then((d) => {
        setData(d);
        setLoadErr('');
      })
      .catch((e: unknown) => setLoadErr(formatServerError(e, 'Couldn’t load your people.')));
  }, []);
  useEffect(load, [load]);

  const run = async (fn: () => Promise<unknown>) => {
    setErr('');
    try {
      await fn();
    } catch (e) {
      setErr(formatServerError(e, 'Something went wrong. Try again.'));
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
      setAddOpen(false);
      load();
    } catch (e) {
      setErr(
        e instanceof ApiError && e.status === 404
          ? `There’s no one called “${name}” you can add. Usernames must match exactly.`
          : formatServerError(e, 'Couldn’t add them. Try again.'),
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
    <section className="border-t border-tone/[0.08]">
      <button
        type="button"
        id="wt-policy"
        aria-expanded={policyOpen}
        aria-controls="wt-policy-choices"
        onClick={() => setPolicyOpen((v) => !v)}
        className="w-full flex items-center gap-4 py-4 text-left rounded-xl cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50"
      >
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-medium text-ink">Who can invite you</span>
          <span className="block mt-0.5 text-sm text-ink-secondary">
            {POLICIES.find((p) => p.value === data.invite_policy)?.label}
          </span>
        </span>
        <ChevronDown
          className={`w-[18px] h-[18px] shrink-0 text-ink-secondary transition-transform motion-reduce:transition-none ${policyOpen ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>
      <div id="wt-policy-choices" hidden={!policyOpen}>
      <div
        ref={policyGroupRef}
        role="radiogroup"
        aria-labelledby="wt-policy"
        onKeyDown={onPolicyKeyDown}
        className="space-y-2"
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
        Profiles in your own household can invite you unless this is set to Nobody.
      </p>
      </div>
    </section>
  ) : null;

  const rightColumn = !data ? (
    <p className="text-sm text-ink-secondary">{loadErr || 'Loading your people…'}</p>
  ) : (
    <>
      <section aria-labelledby="wt-people">
        <div className="flex items-center justify-between gap-3 min-h-11">
          <h2 id="wt-people" className={SECTION_HEADING}>
            People
          </h2>
          <button
            type="button"
            aria-expanded={addOpen}
            onClick={() => {
              setAddOpen((v) => !v);
              setErr('');
            }}
            className={HEADING_ACTION}
          >
            {addOpen ? 'Cancel' : 'Add'}
          </button>
        </div>
        {addOpen && (
          <form onSubmit={onAdd} className="mt-2 mb-2 flex gap-2.5">
            <input
              type="text"
              autoFocus
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setAddOpen(false);
              }}
              placeholder="Their exact username"
              aria-label="Add someone by username"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={64}
              className={PILL_INPUT}
            />
            <button type="submit" disabled={!username.trim() || adding} className={`${SECONDARY_PILL} shrink-0`}>
              {adding && <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />}
              Add
            </button>
          </form>
        )}
        {err && (
          <p role="alert" className="mt-2.5 text-sm text-danger">
            {err}
          </p>
        )}
        {data.people.length === 0 ? (
          <p className="mt-1 text-sm text-ink-secondary leading-relaxed">
            People you watch with show up here, so you can invite them again in one tap.
          </p>
        ) : (
          <ul className="divide-y divide-tone/[0.06]">
            {data.people.map((p) => (
              <li key={p.user_id} className="flex items-center gap-3 py-2.5">
                <ProfileAvatar
                  size="md"
                  className="!w-10 !h-10"
                  displayName={p.display_name}
                  avatarUrl={p.avatar_url}
                  avatarIcon={p.avatar_icon}
                  decorative
                />
                <span className="flex flex-col min-w-0 flex-1">
                  <span className="text-[15px] font-medium text-ink truncate">{p.display_name}</span>
                  <span className="text-sm text-ink-secondary truncate">
                    {p.household ? 'Your household' : `@${p.username}`}
                  </span>
                </span>
                <FavouriteButton person={p} onToggle={() => void run(() => api.setTogetherFavourite(p.user_id, !p.favourite))} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="wt-groups">
        <div className="flex items-center justify-between gap-3 min-h-11">
          <h2 id="wt-groups" className={SECTION_HEADING}>
            Groups
          </h2>
          {editing === null && data.people.length > 0 && (
            <button type="button" onClick={() => setEditing('new')} className={HEADING_ACTION}>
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
          <p className="mt-1 text-sm text-ink-secondary leading-relaxed">
            {data.people.length > 0
              ? 'Save a few people as a group to invite them all at once.'
              : 'Once you have people, you can save them as groups.'}
          </p>
        ) : (
          <ul className="divide-y divide-tone/[0.06]">
            {data.groups.map((g) => (
              <li key={g.id} className="flex items-center gap-3 py-2.5">
                <span className="w-10 h-10 shrink-0 rounded-full grid place-items-center bg-tone/[0.08] text-ink">
                  <Users className="w-4 h-4" aria-hidden="true" />
                </span>
                <span className="flex flex-col min-w-0 flex-1">
                  <span className="text-[15px] font-medium text-ink truncate">{g.name}</span>
                  <span className="text-sm text-ink-secondary truncate">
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
    <div className="grid grid-cols-1 lg:grid-cols-2 lg:grid-rows-[auto_1fr] gap-x-14 gap-y-8 items-start">
      <div>{lead}</div>
      <div className="space-y-8 lg:col-start-2 lg:row-start-1 lg:row-span-2">{rightColumn}</div>
      <div className="lg:col-start-1 lg:row-start-2">{policySection}</div>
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
      setErr(formatServerError(e, 'Couldn’t save the group.'));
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
