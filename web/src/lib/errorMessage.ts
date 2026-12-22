const WRONG_LOGIN = 'That username and password don’t match. Check both and try again.';
const DEAD_INVITE =
  'This invitation doesn’t work any more. Ask the person who sent it for a new one.';
const CODE_MISMATCH = 'That code didn’t work. Codes change every 30 seconds, so try the newest one.';
const NOT_ALLOWED = 'You don’t have permission to do that.';
const SIGNED_OUT = 'You’ve been signed out. Reload the page to sign in again.';
const SERVER_FAULT = 'Something went wrong on the server. Try again.';

const KNOWN_MESSAGES: Record<string, string> = {
  'invalid username or password': WRONG_LOGIN,
  'invalid credentials': WRONG_LOGIN,
  'two-factor authentication code required': 'Type the code from your authenticator app.',
  'invalid two-factor authentication code': CODE_MISMATCH,
  'a different profile is signed in now':
    'Someone switched profile in another tab. Reload the page before changing anything here.',
  'two-factor authentication is already enabled': 'Two-step sign-in is already on.',
  'start two-factor setup first': 'This set-up has expired. Start two-step sign-in again.',
  'this profile cannot manage two-factor authentication': 'This profile can’t use two-step sign-in.',
  'two-factor authentication is required for your account by an administrator':
    'This server needs you to keep two-step sign-in on.',
  'setup code required: find it in the server log': 'Type the setup code from the server log.',
  'invalid setup code': 'That setup code isn’t right. Copy it from the server log and try again.',
  'initial setup has already been completed': 'This server is already set up. Reload the page to sign in.',
  'metadata provider search failed': 'Couldn’t search TMDB. Try again in a moment.',
  'image provider request failed': 'Couldn’t get images from TMDB. Try again in a moment.',
  'collection not found': 'This collection couldn’t be found.',
  'library or media item not found': 'This title couldn’t be found. It may have been removed or you may no longer have access to it.',
  'media item not found': 'This title couldn’t be found. It may have been removed or you may no longer have access to it.',
  'item not found': 'This title couldn’t be found. It may have been removed or you may no longer have access to it.',
  'subtitle track not found': 'That subtitle file isn’t there any more. Close this and open it again.',
  'subtitle files have changed': 'The subtitle files have changed since you opened this. Close it and open it again.',
  'series not found': 'This series couldn’t be found.',
  'library path already registered': 'This folder is already in a library.',
  'library not found': 'This library couldn’t be found.',
  'resource not found': 'This couldn’t be found. It may have been removed.',
  'invite not found': DEAD_INVITE,
  'invitation not found': DEAD_INVITE,
  'invite expired': DEAD_INVITE,
  'invite has expired': DEAD_INVITE,
  'invite has been revoked': DEAD_INVITE,
  'invite already used': DEAD_INVITE,
  'invite has already been used': DEAD_INVITE,
  'username already exists': 'That username is taken. Choose another one.',
  'username must be between 2 and 64 characters': 'Your username needs 2 to 64 characters.',
  'username must not contain spaces or control characters': 'Your username can’t have spaces in it.',
  'display_name must be between 1 and 64 characters': 'Your name needs 1 to 64 characters.',
  'display_name must be at most 64 characters': 'Your name can have up to 64 characters.',
  'password must be at least 8 characters': 'Your password needs at least 8 characters.',
  'this profile cannot change its password': 'This profile doesn’t have a password of its own.',
  'invalid current password': 'That isn’t your password.',
  'invalid profile pin': 'That PIN isn’t right.',
  'current pin or password required to change the pin': 'Type your current PIN first.',
  'pin must be between 4 and 8 digits': 'A PIN needs 4 to 8 digits.',
  'pin must contain only digits': 'A PIN can only have digits in it.',
  'expired_token': 'That code has run out. Get a new one on your device.',
  'access_denied': 'That sign-in was turned down.',
  'account is disabled': 'This account has been turned off. Ask the person who runs this server.',
  'user is disabled': 'This account has been turned off. Ask the person who runs this server.',
  'authentication required': SIGNED_OUT,
  'unauthorized': SIGNED_OUT,
  'server is busy; try again shortly': 'The server is busy. Try again in a moment.',
  'internal authentication error': SERVER_FAULT,
  'access to this library is restricted': 'You don’t have access to this library.',
  'content is restricted by parental controls': 'This isn’t available on this profile.',
  'forbidden': NOT_ALLOWED,
  'insufficient permissions': NOT_ALLOWED,
  'administrator privileges required': 'Only an admin can do that.',
  'admin privileges required': 'Only an admin can do that.',

  // Requests
  'title is already in your library': 'This is already in your library.',
  'title already has an active request': 'Someone has already asked for this title.',
  'request cannot be modified in its current state': 'This request has already been dealt with. Refresh to see where it is now.',
  'request is being sent right now': 'This is being sent right now. Try again in a moment.',
  'request not found': 'This request is no longer there. It may have been deleted.',
  'media requests are disabled': 'Requests are turned off on this server.',
  'media request operation failed': 'Something went wrong. Try again in a moment.',

  // Watch Together
  'watch together is turned off on this server': 'Watch Together is turned off on this server.',
  "that watch together room doesn't exist or has ended": 'That code doesn’t match a room that’s open now. Check it, or ask for a new one.',
  "you aren't in this room": 'You’ve left this room. Join it again to carry on.',
  'only the host can do that': 'Only the host can do that.',
  'the room changed; try again': 'The room changed just now. Try again.',
  'this room is full': 'This room is full.',
  'the host has locked this room': 'The host has locked this room. Ask them to invite you.',
  'too many watch together rooms are active': 'There are too many rooms open on this server. Try again later.',
  "this title isn't available to your profile": 'You don’t have access to this title.',
  'watch together error': 'Something went wrong. Try again.',
  'invalid watch together request': 'That didn’t work. Try again.',
  "there's no one with that username you can add": 'There’s no one with that username you can add.',
  'that invite has expired': 'That invitation has expired.',

  // Importing what someone has watched
  "that server isn't on your administrator's list of approved import servers; choose an approved server, import a json export, or ask an administrator to import for you":
    'You can only import from servers your admin has approved. Choose one from the list, use a Lune file, or ask your admin to import for you.',
  'this profile can only import a json export': 'This profile can only import a Lune file.',
  'too many failed sign-ins to the media server; try again later':
    'Too many failed sign-ins to that server. Wait a while and try again.',
  'plex token is required': 'Type your Plex token first.',
  'server_url is required': 'Type the server’s address first.',
  'server_url must be a valid http:// or https:// url': 'The address needs to start with http:// or https://.',
  'not a valid url': 'That address isn’t right. Check it and try again.',
  'must start with http:// or https://': 'The address needs to start with http:// or https://.',
  'must include a host': 'That address isn’t right. Check it and try again.',
  'must not contain credentials, a query or a fragment':
    'Leave out any sign-in details, and anything after a ? or #.',
  'watch-state import failed': 'Couldn’t import that. Try again.',
  'failed to export watch state': 'Couldn’t save the file. Try again.',
  'data payload is required for json import': 'Choose a file first.',
  'server address is not allowed': 'Lune isn’t allowed to connect to that address.',
};

/** Error categories the server puts in front of the part worth reading. */
const CATEGORY_PREFIX =
  /^(?:validation error|validation failed|conflict|forbidden|invalid import request|remote server (?:authentication|request) failed): /i;

/** Which entry of a list the server means, such as "servers[0].url: ". */
const LIST_POSITION = /^[a-z_]+\[\d+\]\.[a-z_]+: /i;

const REMOTE_NAMES: Record<string, string> = { plex: 'Plex', jellyfin: 'Jellyfin', emby: 'Emby' };

/** Form fields as people see them, for the server's length and type checks. */
const FIELD_NAMES: Record<string, string> = {
  username: 'Your username',
  display_name: 'Your name',
  password: 'Your password',
  current_password: 'Your current password',
  new_password: 'Your new password',
  pin: 'Your PIN',
  setup_token: 'The setup code',
  totp_code: 'The code',
  code: 'The code',
};

/** Turns "body.username: expected length >= 2" into "Your username needs at least 2 characters." */
function fieldMessage(details: string): string {
  if (details.startsWith('body.data')) return 'Lune couldn’t read everything in that file. Save it again, then try the new one.';
  const m = /^body\.([a-z_]+): expected length (>=|<=) (\d+)/.exec(details);
  if (!m || !FIELD_NAMES[m[1]]) return 'Something you typed isn’t right. Check it and try again.';
  const [, field, op, count] = m;
  if (field === 'username' && op === '>=') return KNOWN_MESSAGES['username must be between 2 and 64 characters'];
  if (op === '>=' && count === '1') return `${FIELD_NAMES[field]} can’t be empty.`;
  return `${FIELD_NAMES[field]} ${op === '>=' ? 'needs at least' : 'can have up to'} ${count} characters.`;
}

/** "retry in 14m32s" as a wait worth telling someone about, or '' when the server didn't say. */
function waitText(message: string): string {
  const m = /retry in (?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?/.exec(message);
  if (!m) return '';
  const minutes = Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0) + Number(m[3] ?? 0) / 60;
  if (minutes <= 0) return '';
  if (minutes <= 1) return 'a minute';
  if (minutes > 90) return `${Math.ceil(minutes / 60)} hours`;
  return `${Math.ceil(minutes)} minutes`;
}

/** A folder the server couldn't use for a library, named so a typing slip is easy to spot. */
function folderMessage(text: string): string {
  const m = /^invalid library root path: directory (does not exist|is not readable): (.+)$/i.exec(text);
  if (!m) return '';
  return m[1].toLowerCase() === 'does not exist'
    ? `There’s no folder at ${m[2]} on the server. Check the path and try again.`
    : `Lune isn’t allowed to open ${m[2]}. Change who can read that folder, then try again.`;
}

function remoteServerMessage(text: string): string {
  if (text.startsWith('remote_user_id is required')) {
    return 'More than one person uses that server. Check the connection, then choose whose account to import.';
  }
  if (text.startsWith('unsupported export version')) {
    return 'That file comes from a newer version of Lune. Update this server, then try again.';
  }
  const limit = /^at most (\d+) servers$/.exec(text);
  if (limit) return `You can add up to ${limit[1]} servers.`;
  const m = /^(plex|jellyfin|emby) (.+)$/.exec(text);
  if (!m) return '';
  const name = REMOTE_NAMES[m[1]];
  if (/^rejected/.test(m[2]) || /access token$/.test(m[2])) return `${name} didn’t accept that sign-in. Check it and try again.`;
  if (/request failed|returned http|auth returned|failed to decode/.test(m[2])) {
    return `Lune couldn’t get an answer from ${name}. Check the address, and that the server is on.`;
  }
  return '';
}

/** A fault's message with the exact error in brackets taken off; see `technicalDetails`. */
function withoutTechnical(err: unknown, message: string): string {
  return hasTechnical(err) ? message.replace(FAULT_DETAILS, '') : message;
}

const FAULT_DETAILS = / \((.+)\)$/s;

function isFault(err: unknown): boolean {
  return err instanceof Error && 'status' in err && Number(err.status) >= 500;
}

/** Not "Request failed (502)", which is the client's own: an answer with no words in it. */
function hasTechnical(err: unknown): err is Error {
  return isFault(err) && !/^request failed/i.test((err as Error).message.trim());
}

/** The exact error behind a fault on the server, for an admin to open under the plain sentence, or ''. */
export function technicalDetails(err: unknown): string {
  return hasTechnical(err) ? (FAULT_DETAILS.exec(err.message)?.[1] ?? '') : '';
}

/**
 * Turns a raw server error message (often lowercase or developer-oriented, like
 * "invalid username or password" or "validation failed (body.username: expected length >= 2)")
 * into a plain sentence that says what to do next. This is the one place those are translated.
 *
 * `overrides` replaces a translation where the same server message means something else, such as a
 * wrong current password on the change password form. Keys are the raw message in lower case.
 */
export function formatServerError(err: unknown, fallback: string, overrides?: Record<string, string>): string {
  const raw =
    typeof err === 'string'
      ? err
      : err instanceof Error
        ? err.message
        : '';
  const trimmed = raw.trim();
  if (!trimmed) return fallback;

  const invalid = /^validation failed \((.*)\)$/i.exec(trimmed);
  if (invalid) return fieldMessage(invalid[1]);

  const text = withoutTechnical(err, trimmed).replace(LIST_POSITION, '').replace(CATEGORY_PREFIX, '');
  const key = text.toLowerCase().replace(/[.!]+$/, '');
  const mapped = overrides?.[key] ?? KNOWN_MESSAGES[key];
  if (mapped) return mapped;

  if (key.includes('rate limit') || key.includes('too many')) {
    return `Too many attempts. Wait ${waitText(key) || 'a few minutes'} and try again.`;
  }
  // The browser's own wording for a server that can't be reached, and answers with no words in them.
  if (/^(failed to fetch|load failed|networkerror)/.test(key)) {
    return 'Lune can’t reach the server. Check your connection and try again.';
  }
  // A fault inside the server: its details are for the log, so say what didn't happen instead.
  if (/^request failed \(\d+\)$/.test(key) || /^internal [a-z ]*error( \(|$)/.test(key)) return fallback;

  const folder = folderMessage(text);
  if (folder) return folder;
  const remote = remoteServerMessage(key);
  if (remote) return remote;

  return text[0].toUpperCase() + text.slice(1);
}

/**
 * What a title page says when an action fails: what didn't happen, then why. Being offline or signed
 * out is said as such; a fault on the server's side is not quoted at the reader.
 */
export function actionErrorMessage(
  failed: string,
  err: unknown,
  online = typeof navigator === 'undefined' || navigator.onLine !== false,
): string {
  const status = err instanceof Error && 'status' in err ? Number(err.status) : 0;
  let why: string;
  if (status === 401) why = SIGNED_OUT;
  // A fault's own wording is for the server log, unless it is one there's a sentence for.
  else if (status >= 500) why = KNOWN_MESSAGES[(err as Error).message.toLowerCase()] ?? SERVER_FAULT;
  else if (!status && !online) why = 'You’re offline. Check your connection and try again.';
  else why = formatServerError(err, 'Try again.');
  return `${failed} ${/[.!?]$/.test(why) ? why : `${why}.`}`;
}

export function watchedErrorMessage(
  what: 'this' | 'the season' | 'the series',
  watched: boolean,
  err?: unknown,
): string {
  return actionErrorMessage(`Couldn’t mark ${what} as ${watched ? 'watched' : 'unwatched'}.`, err);
}

/** Why Lune can't use CrowdSec, in plain words. The server's own text goes behind "Show details". */
export function crowdsecProblem(raw: string): string {
  const text = raw.toLowerCase();
  if (text.includes('api key is required')) return 'Enter the CrowdSec API key first.';
  if (text.startsWith('authentication')) return 'CrowdSec didn’t accept the API key.';
  if (text.includes('crowdsec_url')) return 'The CrowdSec address isn’t right. It needs to start with http:// or https://.';
  if (/^(could not reach|connection failed)/.test(text)) return 'Couldn’t reach CrowdSec. Check the address, and that it’s running.';
  return 'CrowdSec didn’t answer as expected. Check that the address is right.';
}
