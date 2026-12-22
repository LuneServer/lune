import type { AuditEvent, AuditPerson, MaintenanceTask } from '../../lib/api';
import { formatEpisodeCode } from '../../lib/episodeFormat.ts';
import { TASK_NAMES } from './maintenanceFormat.ts';

/**
 * Turns audit log entries into sentences.
 *
 * `strong` marks names the server vouches for: accounts, titles, libraries. Text that came from
 * outside, such as the username typed in a failed sign-in or the name a device gave itself, is
 * never strong and always stands in quotation marks, so it can't pass for a person.
 */
export interface SentencePart {
  text: string;
  strong?: boolean;
}

export interface ActivityText {
  parts: SentencePart[];
  /** Second line: the reason, the device or how much. */
  note?: string;
}

type Words = string | SentencePart;
type Builder = (ev: AuditEvent) => { say: Words[]; note?: string } | null;

const QUOTED = '"((?:[^"\\\\]|\\\\.)*)"';

/** Invisible and direction-changing characters are written out, so text can't disguise itself. */
export function visibleText(text: string): string {
  return text.replace(
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/** Undoes the log's escaping of quotes and backslashes, and leaves other escapes as they are. */
function unquote(text: string): string {
  return text.replace(/\\(["\\])/g, '$1');
}

function strong(text: string): SentencePart {
  return { text: visibleText(text), strong: true };
}

/** Outside text: quoted, plain and kept to a readable length. The full text is in the detail. */
function outside(text: string): string {
  // Quotation marks inside it become straight ones, so it can't end the quotation early.
  const shown = visibleText(text.trim()).replace(/[“”„‟«»‹›〝〞〟＂]/g, '"');
  const chars = Array.from(shown);
  return `“${chars.length > 64 ? `${chars.slice(0, 63).join('')}…` : shown}”`;
}

function match(ev: AuditEvent, pattern: string): RegExpMatchArray | null {
  return (ev.detail ?? '').match(new RegExp(pattern, 's'));
}

/** The first quoted value in the detail. */
function quoted(ev: AuditEvent): string | null {
  const m = match(ev, `^[^"]*${QUOTED}`);
  return m ? unquote(m[1]) : null;
}

/** A key=value field in the detail. Quoted values are stepped over: a name can contain "enabled=true". */
function field(ev: AuditEvent, key: string): string | null {
  const m = match(ev, `^(?:"(?:[^"\\\\]|\\\\.)*"|[^"])*?(?:^|[\\s(])${key}=(?:${QUOTED}|([^\\s)]*))`);
  return m ? (m[1] !== undefined ? unquote(m[1]) : m[2]) : null;
}

export function personName(p: AuditPerson): string {
  return p.display_name.trim() || p.username;
}

/** Who did it. An ID without a name is an account that has been deleted since. */
function actor(ev: AuditEvent, otherwise: 'Someone' | 'someone' = 'Someone'): Words {
  if (ev.actor) return strong(personName(ev.actor));
  if (ev.actor_id) return otherwise === 'Someone' ? 'A deleted account' : 'a deleted account';
  return otherwise;
}

/** The account an event is about: its name today, else the account name the server wrote down. */
function target(ev: AuditEvent, recorded: string | null = null): Words {
  if (ev.target) return strong(personName(ev.target));
  return recorded ? strong(recorded) : 'someone';
}

function isOwn(ev: AuditEvent): boolean {
  return Boolean(ev.target && ev.actor && ev.target.id === ev.actor.id);
}

/** "Kim’s", or "their" when people change something of their own. */
function whose(ev: AuditEvent, recorded: string | null = null): Words[] {
  return isOwn(ev) ? ['their own'] : [target(ev, recorded), '’s'];
}

function count(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;
}

/** Go durations: "15m0s" → "15 minutes", "1h30m0s" → "1 hour 30 minutes". */
export function plainDuration(raw: string): string {
  const m = raw.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)(?:\.\d+)?s)?$/);
  if (!m) return raw;
  const words = (
    [
      [m[1], 'hour'],
      [m[2], 'minute'],
      [m[3], 'second'],
    ] as const
  )
    .filter(([n]) => Number(n) > 0)
    .map(([n, unit]) => count(Number(n), unit));
  return words.join(' ') || raw;
}

function join(...notes: (string | null | undefined | false)[]): string | undefined {
  return notes.filter(Boolean).join(' · ') || undefined;
}

const LOGIN_REASONS: Record<string, string> = {
  'unknown username': 'There is no account with that name',
  'bad password': 'Wrong password',
  'bad totp code': 'Right password, wrong two-step code',
  'managed profile login rejected': 'That is a profile, which can’t sign in by itself',
};

const BAN_REASONS: Record<string, string> = {
  'repeated auth lockouts': 'Too many failed sign-ins',
  'repeated profile PIN lockouts': 'Too many wrong PINs',
  'invalid stream token': 'Tried to open videos without permission',
  'unauthenticated api probing': 'Kept asking for things without signing in',
  'unauthenticated asset probing': 'Kept asking for files without signing in',
  'manual admin ban': 'Blocked by an administrator',
};

const MAINTENANCE_RESULTS: Record<string, string> = {
  completed: 'It finished',
  partial: 'Some of it was skipped or failed',
  skipped: 'It was skipped',
  canceled: 'It was stopped before the end',
};

/** The fields that say whether a task worked, for entries written before errors were counted. */
const WORKED_FIELD: Record<string, string> = { optimize_db: 'db_opt', ratings: 'ratings', backup: 'db_backup' };

function maintenanceNote(ev: AuditEvent, oneTask: boolean): string | undefined {
  const outcome = field(ev, 'outcome');
  if (!outcome) return undefined;
  if (outcome === 'completed' || outcome === 'partial') {
    const errors = field(ev, 'errors');
    const worked = field(ev, WORKED_FIELD[field(ev, 'task') ?? ''] ?? '');
    if (oneTask && (errors === null ? worked === 'false' : Number(errors) > 0)) return 'It failed';
    if (outcome === 'completed' && Number(errors) > 0) return 'Some of it failed';
  }
  return MAINTENANCE_RESULTS[outcome] ?? visibleText(outcome);
}

function lockNote(ev: AuditEvent): string | null {
  const m = match(ev, '; locked for (\\S+)$');
  return m ? `Locked out for ${plainDuration(m[1])}` : null;
}

/** "web session (Lune Web)": the app or device names itself, so its name is outside text. */
function sessionNote(ev: AuditEvent): string | undefined {
  const m = match(ev, '^(\\S+) session \\((.*)\\)$');
  if (!m) return ev.detail ? visibleText(ev.detail) : undefined;
  if (m[1] === 'web' && m[2] === 'Lune Web') return 'Lune on the web';
  return m[2].trim() ? `On ${outside(m[2])}` : undefined;
}

function requestTitle(ev: AuditEvent): Words {
  const title = quoted(ev);
  return title ? strong(title) : 'a title';
}

function itemTitle(ev: AuditEvent): Words {
  const item = ev.item;
  if (!item) return 'a title that was removed';
  if (!item.series_title) return strong(item.title);
  return strong([item.series_title, formatEpisodeCode(item)].filter(Boolean).join(' '));
}

function backupFile(ev: AuditEvent, key: string): string | undefined {
  const m = match(ev, `^${key}=(.+?)(?: bytes=\\d+.*)?$`);
  return m ? visibleText(m[1]) : undefined;
}

const say =
  (...words: string[]): Builder =>
  (ev) => ({ say: [actor(ev), ` ${words.join(' ')}`] });

/** "Dev reset Kim’s password", from the username in the detail. */
const aboutUser =
  (build: (ev: AuditEvent, recorded: string) => Words[], note?: (ev: AuditEvent) => string | undefined): Builder =>
  (ev) => {
    const recorded = quoted(ev);
    if (recorded === null) return null;
    return { say: [actor(ev), ' ', ...build(ev, recorded)], note: note?.(ev) };
  };

const channel =
  (verb: string): Builder =>
  (ev) => {
    const name = quoted(ev);
    if (name === null) return null;
    const enabled = field(ev, 'enabled');
    return {
      say: [actor(ev), ` ${verb} the notification channel `, strong(name)],
      note: enabled === null ? undefined : enabled === 'true' ? 'It is on' : 'It is off',
    };
  };

const deviceNote = (ev: AuditEvent) => {
  const name = quoted(ev);
  return name?.trim() ? `On ${outside(name)}` : undefined;
};

const pairDevice: Builder = (ev) => {
  const issued = match(ev, `^signed in \\S+ ${QUOTED} as @(\\S+) via admin-issued`);
  if (issued) {
    return {
      say: [target(ev, issued[2]), ' signed in with a pairing code from ', actor(ev, 'someone')],
      note: deviceNote(ev),
    };
  }
  return { say: [actor(ev), ' signed in with a pairing code'], note: deviceNote(ev) };
};

const EVENTS: Record<string, Builder> = {
  // Signing in
  'setup.completed': say('set up this server'),
  'setup.invalid_code': () => ({ say: ['Someone tried to set up this server'], note: 'Wrong setup code' }),
  'auth.login': (ev) => ({ say: [actor(ev), ' signed in'], note: sessionNote(ev) }),
  'auth.logout': say('signed out'),
  'auth.failed': (ev) => {
    const m = match(ev, `^failed login for ${QUOTED}(?: \\(([^)]*)\\))?`);
    if (!m) return null;
    const name = unquote(m[1]);
    return {
      say: [name.trim() ? `Someone tried to sign in as ${outside(name)}` : 'Someone tried to sign in without a name'],
      note: join(m[2] && (LOGIN_REASONS[m[2]] ?? visibleText(m[2])), lockNote(ev)),
    };
  },
  'auth.rate_limited': (ev) => {
    const name = quoted(ev);
    if (name === null) return null;
    return {
      say: [`Someone was stopped from signing in as ${outside(name)}`],
      note: 'Too many failed sign-ins',
    };
  },
  'auth.disabled': (ev) => ({
    say: ['Someone tried to sign in to ', ...(ev.actor ? [actor(ev), '’s account'] : ['an account'])],
    note: 'The account is turned off',
  }),
  'auth.device_login': (ev) => ({ say: [actor(ev), ' signed in on a device'], note: deviceNote(ev) }),
  'auth.device_approved': (ev) => ({
    say: [actor(ev), ' let a new device sign in'],
    note: codeNote(ev, '^device code (\\S+) approved$'),
  }),
  'auth.device_denied': (ev) => ({
    say: [actor(ev), ' refused a new device'],
    note: codeNote(ev, '^device code (\\S+) denied$'),
  }),
  'auth.pair_ticket_redeemed': pairDevice,
  'auth.invite_accepted': (ev) => {
    const name = quoted(ev);
    if (!ev.actor && !name) return null;
    return { say: [ev.actor ? actor(ev) : strong(name!), ' joined with an invitation'] };
  },
  'auth.session_revoked': say('signed a device out'),
  'auth.other_sessions_revoked': (ev) => {
    const m = match(ev, '^revoked (\\d+) ');
    return {
      say: [actor(ev), ' signed out their other devices'],
      note: m ? `${count(Number(m[1]), 'sign-in')} ended` : undefined,
    };
  },
  'auth.refresh_reuse': (ev) => ({
    say: ['An old sign-in for ', actor(ev, 'someone'), ' was used again'],
    note: 'The device was signed out, in case the sign-in was copied',
  }),
  'auth.totp_replay': (ev) => ({
    say: ['Someone used an old two-step code for ', actor(ev, 'someone')],
    note: 'The code had been used before, so it was refused',
  }),
  'auth.totp_recovery_used': (ev) => {
    const m = match(ev, '\\((\\d+) remaining\\)');
    return {
      say: [actor(ev), ' used a recovery code'],
      note: m ? (Number(m[1]) === 0 ? 'None left' : `${m[1]} left`) : undefined,
    };
  },
  'auth.totp_enabled': say('turned on two-step sign-in'),
  'auth.totp_disabled': say('turned off two-step sign-in'),
  'auth.profile_switched': (ev) => {
    const m = match(ev, `^switched profile from ${QUOTED} to ${QUOTED}`);
    if (!m) return null;
    return { say: [actor(ev), ' switched to ', target(ev, unquote(m[2]))] };
  },
  'auth.pin_set': aboutUser((ev, name) => ['set ', ...whose(ev, name), ' PIN']),
  'auth.pin_cleared': aboutUser((ev, name) => ['removed ', ...whose(ev, name), ' PIN']),
  'auth.pin_failed': aboutUser(
    (ev, name) => ['entered the wrong PIN for ', isOwn(ev) ? 'their own profile' : target(ev, name)],
    (ev) => lockNote(ev) ?? undefined,
  ),
  'auth.pin_rate_limited': (ev) => ({
    say: [actor(ev), ' was stopped from switching to ', ev.target ? target(ev) : 'another profile'],
    note: 'Too many wrong PINs',
  }),
  'security.ip_banned': (ev) => {
    const m = match(ev, '^(.*?)(?: \\((permanent|for [^)]+)\\))?$');
    const reason = m?.[1] ?? ev.detail;
    const length = m?.[2] === 'permanent' ? 'For good' : m?.[2] ? `For ${plainDuration(m[2].slice(4))}` : null;
    return {
      say: ['Lune blocked ', ev.client_ip ? strong(ev.client_ip) : 'an address'],
      note: join(BAN_REASONS[reason] ?? visibleText(reason), length),
    };
  },
  'airlock.device_admitted': (ev) => ({
    say: ['Airlock let in a device for ', actor(ev, 'someone')],
    note: deviceNote(ev),
  }),
  'airlock.device_pending': (ev) => ({
    say: ['A new device for ', actor(ev, 'someone'), ' is waiting for approval'],
    note: deviceNote(ev),
  }),
  'airlock.device_approved': (ev) => ({
    say: ['A device for ', actor(ev, 'someone'), ' was approved in Airlock'],
    note: deviceNote(ev),
  }),
  'airlock.device_revoked': (ev) => ({
    say: ['A device for ', actor(ev, 'someone'), ' was removed from Airlock'],
    note: ev.detail && ev.detail !== 'revoked' ? sentenceCase(visibleText(ev.detail)) : undefined,
  }),
  'airlock.pair_locked': (ev) => ({
    say: ['Airlock stopped a device after too many wrong pairing codes'],
    note: ev.detail ? visibleText(ev.detail) : undefined,
  }),

  // Accounts
  'admin.user_created': aboutUser((ev, name) => [
    match(ev, '^created admin user') ? 'made an administrator account for ' : 'made an account for ',
    target(ev, name),
  ]),
  'admin.user_role_changed': (ev) => {
    const m = match(ev, `^changed role for ${QUOTED} from (\\S+) to (\\S+)$`);
    if (!m) return null;
    const role = (r: string) => (r === 'admin' ? 'an administrator' : r === 'member' ? 'a member' : `“${visibleText(r)}”`);
    return { say: [actor(ev), ' made ', target(ev, unquote(m[1])), ` ${role(m[3])}`], note: `Was ${role(m[2])} before` };
  },
  'admin.user_enabled': aboutUser((ev, name) => ['turned ', ...whose(ev, name), ' account back on']),
  'admin.user_disabled': aboutUser((ev, name) => ['turned off ', ...whose(ev, name), ' account']),
  'admin.user_updated': aboutUser((ev, name) => ['changed ', ...whose(ev, name), ' account details']),
  'admin.user_deleted': aboutUser((_ev, name) => ['deleted the account ', strong(name)]),
  'admin.password_reset': aboutUser((ev, name) => ['reset ', ...whose(ev, name), ' password']),
  'admin.user_library_access_updated': aboutUser((ev, name) => [
    'changed which libraries ',
    isOwn(ev) ? 'they' : target(ev, name),
    ' can see',
  ]),
  'admin.totp_policy_updated': aboutUser((ev, name) => {
    const required = field(ev, 'totp_required');
    return [
      required === 'true'
        ? 'made two-step sign-in required for '
        : required === 'false'
          ? 'made two-step sign-in optional for '
          : 'changed two-step sign-in for ',
      isOwn(ev) ? 'their own account' : target(ev, name),
    ];
  }),
  'admin.totp_reset': aboutUser((ev, name) => ['reset ', ...whose(ev, name), ' two-step sign-in']),
  'admin.parental_controls_updated': aboutUser((ev, name) => ['changed ', ...whose(ev, name), ' parental controls']),
  'admin.remote_quality_updated': aboutUser(
    (ev, name) => ['changed ', ...whose(ev, name), ' picture quality away from home'],
    (ev) => {
      const bits = Number(field(ev, 'remote_max_bitrate') ?? NaN);
      if (Number.isNaN(bits)) return undefined;
      return bits === 0 ? 'No limit' : `Up to ${Number((bits / 1_000_000).toFixed(1))} Mbps`;
    },
  ),
  'admin.pin_set': aboutUser((ev, name) => ['set ', ...whose(ev, name), ' PIN']),
  'admin.pin_cleared': aboutUser((ev, name) => ['removed ', ...whose(ev, name), ' PIN']),
  'admin.sessions_revoked': aboutUser(
    (ev, name) => ['signed ', isOwn(ev) ? 'themselves' : target(ev, name), ' out everywhere'],
    (ev) => {
      const m = match(ev, '^revoked (\\d+) ');
      return m ? `${count(Number(m[1]), 'sign-in')} ended` : undefined;
    },
  ),
  'admin.invite_created': (ev) => {
    const m = match(ev, '^created (\\S+) invite ');
    const uses = Number(field(ev, 'max_uses') ?? NaN);
    return {
      say: [actor(ev), ` made an invitation${uses > 0 ? ` for ${uses === 1 ? 'one person' : count(uses, 'person', 'people')}` : ''}`],
      note: m?.[1] === 'admin' ? 'Whoever uses it becomes an administrator' : undefined,
    };
  },
  'admin.invite_revoked': say('cancelled an invitation'),
  'admin.invites_cleared': (ev) => {
    const m = match(ev, '^cleared (\\d+) ');
    return { say: [actor(ev), ` cleared ${m ? count(Number(m[1]), 'old invitation') : 'old invitations'}`] };
  },
  'household.profile_created': aboutUser((_ev, name) => ['made the profile ', strong(name)]),
  'household.profile_deleted': aboutUser((_ev, name) => ['deleted the profile ', strong(name)]),
  'household.profile_updated': (ev) => ({ say: [actor(ev), ' changed ', ...whose(ev), ' profile'] }),
  'household.profile_avatar_updated': (ev) => ({ say: [actor(ev), ' changed ', ...whose(ev), ' profile picture'] }),
  'household.profile_avatar_deleted': (ev) => ({ say: [actor(ev), ' removed ', ...whose(ev), ' profile picture'] }),
  'user.profile_updated': say('changed their profile'),
  'user.password_changed': (ev) => ({
    say: [actor(ev), ' changed their password'],
    note: match(ev, 'revoked other sessions') ? 'Their other devices were signed out' : undefined,
  }),
  'user.avatar_updated': say('changed their profile picture'),
  'user.avatar_deleted': say('removed their profile picture'),

  // Requests and watching
  'request.created': (ev) => ({ say: [actor(ev), ' asked for ', requestTitle(ev)] }),
  'request.auto_approved': (ev) => ({ say: [actor(ev), ' asked for ', requestTitle(ev)], note: 'Approved automatically' }),
  'admin.request_approved': (ev) => ({ say: [actor(ev), ' approved the request for ', requestTitle(ev)] }),
  'admin.request_declined': (ev) => ({ say: [actor(ev), ' declined the request for ', requestTitle(ev)] }),
  'request.deleted': (ev) => ({ say: [actor(ev), ' deleted the request for ', requestTitle(ev)] }),
  'together.room_created': (ev) => ({ say: [actor(ev), ' started Watch Together with ', itemTitle(ev)] }),
  'importer.watch_state': (ev) => {
    const applied = Number(field(ev, 'applied') ?? NaN);
    const own = isOwn(ev) || (!ev.target && field(ev, 'target') === ev.actor_id);
    return {
      say: own ? [actor(ev), ' imported their watch history'] : [actor(ev), ' imported watch history for ', target(ev)],
      note: Number.isNaN(applied) ? undefined : `${count(applied, 'title')} updated`,
    };
  },

  // Server settings
  'importer.servers_updated': (ev) => {
    const m = match(ev, '^(\\d+) ');
    return {
      say: [actor(ev), ' changed the servers people can import from'],
      note: m ? `${count(Number(m[1]), 'server')} approved` : undefined,
    };
  },
  'admin.library_updated': (ev) => {
    const name = field(ev, 'name');
    return { say: [actor(ev), ' changed the library', ...(name ? [' ', strong(name)] : [' settings'])] };
  },
  'admin.streaming_config_updated': say('changed the playback settings'),
  'admin.requests_config_updated': (ev) => {
    const enabled = field(ev, 'enabled');
    return {
      say: [actor(ev), ' changed the request settings'],
      note: enabled === null ? undefined : `Requests are ${enabled === 'true' ? 'on' : 'off'}`,
    };
  },
  'admin.collections_config_updated': (ev) => {
    const enabled = field(ev, 'enabled');
    return {
      say: [actor(ev), ' changed the collection settings'],
      note: enabled === null ? undefined : `Collections are ${enabled === 'true' ? 'on' : 'off'}`,
    };
  },
  'admin.ratings_config_updated': say('changed the ratings settings'),
  'admin.ratings_synced': say('updated the ratings'),
  'admin.network_config_updated': (ev) => ({
    say: [actor(ev), ' changed the network settings'],
    note: field(ev, 'restart_required') === 'true' ? 'Takes effect after a restart' : undefined,
  }),
  'admin.ip_unbanned': (ev) => {
    const m = match(ev, '^unbanned IP (\\S+)$');
    return m ? { say: [actor(ev), ' unblocked the address ', strong(m[1])] } : null;
  },
  'admin.airlock_device_approved': say('approved a device in Airlock'),
  'admin.airlock_device_revoked': say('removed a device from Airlock'),
  'admin.airlock_pair_opened': (ev) => {
    const m = match(ev, ' code for @(\\S+)$');
    return { say: [actor(ev), ' made a pairing code for ', isOwn(ev) ? 'themselves' : target(ev, m?.[1] ?? null)] };
  },
  'admin.api_key_created': (ev) => {
    const m = match(ev, `^created API key ${QUOTED} \\(.*?\\) scopes=(.*)$`);
    const name = quoted(ev);
    if (name === null) return null;
    return {
      say: [actor(ev), ' made the API key ', strong(name)],
      note: m?.[2] ? `Can use: ${visibleText(m[2].split(',').join(', '))}` : undefined,
    };
  },
  'admin.api_key_revoked': aboutUser((_ev, name) => ['cancelled the API key ', strong(name)]),
  'admin.api_keys_cleared': (ev) => {
    const m = match(ev, '^cleared (\\d+) ');
    return { say: [actor(ev), ` cleared ${m ? count(Number(m[1]), 'old API key') : 'old API keys'}`] };
  },
  'admin.notification_channel_created': channel('added'),
  'admin.notification_channel_updated': channel('changed'),
  'admin.notification_channel_deleted': channel('deleted'),
  'admin.notification_channel_tested': (ev) => {
    const name = quoted(ev);
    if (name === null) return null;
    const ok = field(ev, 'ok');
    return {
      say: [actor(ev), ' tested the notification channel ', strong(name)],
      note: ok === null ? undefined : ok === 'true' ? 'It worked' : 'It didn’t work',
    };
  },
  'admin.maintenance_config_updated': say('changed the maintenance settings'),
  'admin.maintenance_run': (ev) => {
    const id = field(ev, 'task') ?? '';
    const task = Object.hasOwn(TASK_NAMES, id) ? TASK_NAMES[id as MaintenanceTask] : null;
    return {
      say: task ? [actor(ev), ' ran the maintenance task ', strong(task)] : [actor(ev), ' ran maintenance'],
      note: maintenanceNote(ev, task !== null),
    };
  },
  'admin.maintenance_canceled': say('stopped maintenance'),
  'admin.backup_created': (ev) => ({ say: [actor(ev), ' made a backup'], note: backupFile(ev, 'file') }),
  'admin.backup_deleted': (ev) => ({ say: [actor(ev), ' deleted a backup'], note: backupFile(ev, 'file') }),
  'admin.backup_downloaded': (ev) => ({ say: [actor(ev), ' downloaded a backup'], note: backupFile(ev, 'file') }),
  'admin.backup_restore_staged': (ev) => ({
    say: [actor(ev), ' chose a backup to restore at the next restart'],
    note: backupFile(ev, 'source'),
  }),
  'admin.backup_restore_upload_staged': (ev) => ({
    say: [actor(ev), ' uploaded a backup to restore at the next restart'],
    note: backupFile(ev, 'source'),
  }),
  'admin.backup_restore_canceled': say('cancelled restoring a backup'),
};

/** Event types with a sentence of their own. */
export const KNOWN_EVENTS: readonly string[] = Object.keys(EVENTS);

function sentenceCase(text: string): string {
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}

function codeNote(ev: AuditEvent, pattern: string): string | undefined {
  const m = match(ev, pattern);
  return m ? `Code ${visibleText(m[1])}` : undefined;
}

/** "admin.user_quota_changed" → "User quota changed", for events this client doesn't know. */
export function humanizeEvent(eventType: string): string {
  const tail = eventType.includes('.') ? eventType.slice(eventType.indexOf('.') + 1) : eventType;
  const words = tail
    .replace(/[._]+/g, ' ')
    .replace(/\bapi\b/g, 'API')
    .replace(/\bip\b/g, 'IP')
    .replace(/\btotp\b/g, 'two-step sign-in')
    .replace(/\bconfig\b/g, 'settings')
    .trim();
  return visibleText(sentenceCase(words) || eventType || 'Something happened');
}

/** One sentence for an event. Unknown events, or details in an unknown form, keep the server's own words. */
export function describeEvent(ev: AuditEvent): ActivityText {
  const built = Object.hasOwn(EVENTS, ev.event_type) ? EVENTS[ev.event_type](ev) : null;
  if (!built) {
    const parts: SentencePart[] = [{ text: humanizeEvent(ev.event_type) }];
    if (ev.actor) parts.push({ text: ', by ' }, strong(personName(ev.actor)));
    else if (ev.actor_id) parts[0].text += ', by a deleted account';
    return { parts, note: ev.detail ? visibleText(ev.detail) : undefined };
  }
  const parts: SentencePart[] = [];
  for (const word of built.say) {
    const part = typeof word === 'string' ? { text: word } : word;
    const last = parts[parts.length - 1];
    if (last && !last.strong && !part.strong) last.text += part.text;
    else parts.push({ ...part });
  }
  return { parts, note: built.note };
}

export function sentenceText(text: ActivityText): string {
  return text.parts.map((p) => p.text).join('');
}
