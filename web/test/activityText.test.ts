import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { describeEvent, KNOWN_EVENTS, plainDuration, sentenceText } from '../src/components/console/activityText.ts';
import { inFilter, matchesSearch } from '../src/components/console/auditUtils.ts';
import type { AuditEvent } from '../src/lib/api.ts';

const dev = { id: 'u-dev', username: 'dev', display_name: 'Dev' };
const kim = { id: 'u-kim', username: 'kim', display_name: 'Kim B' };

function event(event_type: string, detail: string, extra: Partial<AuditEvent> = {}): AuditEvent {
  return { id: 1, event_type, detail, client_ip: '192.0.2.1', created_at: '2026-12-21T20:00:00Z', actor: dev, actor_id: 'u-dev', ...extra };
}

function read(ev: AuditEvent): string {
  const text = describeEvent(ev);
  return text.note ? `${sentenceText(text)} | ${text.note}` : sentenceText(text);
}

const nobody = { actor: undefined, actor_id: undefined };
const onKim = { target: kim };
const silo = { item: { id: 'i', title: 'Holston’s Pick', series_title: 'Silo', season_number: 1, episode_number: 2 } };

const SENTENCES: [string, string, Partial<AuditEvent>, string][] = [
  ['setup.completed', 'initial admin "dev" created', {}, 'Dev set up this server'],
  ['setup.invalid_code', 'first-run setup rejected: wrong setup code', nobody, 'Someone tried to set up this server | Wrong setup code'],
  ['auth.login', 'web session (Lune Web)', {}, 'Dev signed in | Lune on the web'],
  ['auth.login', 'app session (Living Room (TV))', {}, 'Dev signed in | On “Living Room (TV)”'],
  ['auth.failed', 'failed login for "kim" (bad password)', nobody, 'Someone tried to sign in as “kim” | Wrong password'],
  ['auth.failed', 'failed login for "kim" (bad totp code); locked for 1m30s', nobody, 'Someone tried to sign in as “kim” | Right password, wrong two-step code · Locked out for 1 minute 30 seconds'],
  ['auth.failed', 'failed login for "kim"', nobody, 'Someone tried to sign in as “kim”'],
  ['auth.failed', 'failed login for "x" (a new reason)', nobody, 'Someone tried to sign in as “x” | a new reason'],
  ['auth.rate_limited', 'blocked login attempt for "kim"', nobody, 'Someone was stopped from signing in as “kim” | Too many failed sign-ins'],
  ['auth.disabled', 'disabled account login rejected', { actor: kim }, 'Someone tried to sign in to Kim B’s account | The account is turned off'],
  ['auth.device_login', 'device "Bedroom TV" authenticated', {}, 'Dev signed in on a device | On “Bedroom TV”'],
  ['auth.device_approved', 'device code ABCD-1234 approved', {}, 'Dev let a new device sign in | Code ABCD-1234'],
  ['auth.device_denied', 'device code ABCD-1234 denied', {}, 'Dev refused a new device | Code ABCD-1234'],
  ['auth.pair_ticket_redeemed', 'signed in app "TV" via one-code pairing ticket', {}, 'Dev signed in with a pairing code | On “TV”'],
  ['auth.pair_ticket_redeemed', 'signed in app "TV" as @kim via admin-issued pairing code (issued by @dev)', onKim, 'Kim B signed in with a pairing code from Dev | On “TV”'],
  ['auth.invite_accepted', 'user "kim" registered via invite 1f', { actor: kim }, 'Kim B joined with an invitation'],
  ['auth.session_revoked', 'session 1f revoked', {}, 'Dev signed a device out'],
  ['auth.other_sessions_revoked', 'revoked 1 other session(s)', {}, 'Dev signed out their other devices | 1 sign-in ended'],
  ['auth.refresh_reuse', 'rotated refresh token reused; session 1f revoked', {}, 'An old sign-in for Dev was used again | The device was signed out, in case the sign-in was copied'],
  ['auth.totp_replay', 'rejected an already-used two-factor code', {}, 'Someone used an old two-step code for Dev | The code had been used before, so it was refused'],
  ['auth.totp_recovery_used', 'recovery code consumed (7 remaining)', {}, 'Dev used a recovery code | 7 left'],
  ['auth.totp_enabled', 'two-factor authentication enabled', {}, 'Dev turned on two-step sign-in'],
  ['auth.totp_disabled', 'two-factor authentication disabled', {}, 'Dev turned off two-step sign-in'],
  ['auth.profile_switched', 'switched profile from "dev" to "kim" (web)', onKim, 'Dev switched to Kim B'],
  ['auth.pin_set', 'updated profile PIN for "dev"', { target: dev }, 'Dev set their own PIN'],
  ['auth.pin_cleared', 'cleared profile PIN for "kim"', onKim, 'Dev removed Kim B’s PIN'],
  ['auth.pin_failed', 'failed profile PIN for "kim"; locked for 30s', onKim, 'Dev entered the wrong PIN for Kim B | Locked out for 30 seconds'],
  ['auth.pin_rate_limited', 'blocked profile switch to "u-kim" (rate limited)', onKim, 'Dev was stopped from switching to Kim B | Too many wrong PINs'],
  ['auth.pin_rate_limited', 'blocked profile switch to "nonsense" (rate limited)', {}, 'Dev was stopped from switching to another profile | Too many wrong PINs'],
  ['security.ip_banned', 'repeated auth lockouts (for 15m0s)', nobody, 'Lune blocked 192.0.2.1 | Too many failed sign-ins · For 15 minutes'],
  ['security.ip_banned', 'something new (permanent)', nobody, 'Lune blocked 192.0.2.1 | something new · For good'],
  ['airlock.device_admitted', 'admitted browser "Chrome" via code', {}, 'Airlock let in a device for Dev | On “Chrome”'],
  ['airlock.device_pending', 'admitted browser "Chrome" via code', {}, 'A new device for Dev is waiting for approval | On “Chrome”'],
  ['airlock.device_approved', 'approved device "Chrome"', {}, 'A device for Dev was approved in Airlock | On “Chrome”'],
  ['airlock.device_revoked', 'forgotten by device', {}, 'A device for Dev was removed from Airlock | Forgotten by device'],
  ['admin.user_created', 'created member user "kim"', onKim, 'Dev made an account for Kim B'],
  ['admin.user_created', 'created admin user "kim"', onKim, 'Dev made an administrator account for Kim B'],
  ['admin.user_created', 'created member user "kim"', {}, 'Dev made an account for kim'],
  ['admin.user_role_changed', 'changed role for "kim" from member to admin', onKim, 'Dev made Kim B an administrator | Was a member before'],
  ['admin.user_enabled', 'updated user "kim"', onKim, 'Dev turned Kim B’s account back on'],
  ['admin.user_disabled', 'updated user "kim"', onKim, 'Dev turned off Kim B’s account'],
  ['admin.user_updated', 'updated profile for "kim"', onKim, 'Dev changed Kim B’s account details'],
  ['admin.user_deleted', 'deleted user "kim"', {}, 'Dev deleted the account kim'],
  ['admin.password_reset', 'reset password for "kim"', onKim, 'Dev reset Kim B’s password'],
  ['admin.user_library_access_updated', 'updated library permissions for "kim"', onKim, 'Dev changed which libraries Kim B can see'],
  ['admin.totp_policy_updated', 'set totp_required=true for "kim"', onKim, 'Dev made two-step sign-in required for Kim B'],
  ['admin.totp_policy_updated', 'set totp_required=false for "kim"', onKim, 'Dev made two-step sign-in optional for Kim B'],
  ['admin.totp_reset', 'reset two-factor authentication for "kim"', onKim, 'Dev reset Kim B’s two-step sign-in'],
  ['admin.parental_controls_updated', 'updated parental controls for "kim"', onKim, 'Dev changed Kim B’s parental controls'],
  ['admin.remote_quality_updated', 'set remote_max_bitrate=8000000 for "kim"', onKim, 'Dev changed Kim B’s picture quality away from home | Up to 8 Mbps'],
  ['admin.remote_quality_updated', 'set remote_max_bitrate=0 for "kim"', onKim, 'Dev changed Kim B’s picture quality away from home | No limit'],
  ['admin.pin_set', 'set profile PIN for "kim"', onKim, 'Dev set Kim B’s PIN'],
  ['admin.pin_cleared', 'cleared profile PIN for "kim"', onKim, 'Dev removed Kim B’s PIN'],
  ['admin.sessions_revoked', 'revoked 3 session(s) for "kim"', onKim, 'Dev signed Kim B out everywhere | 3 sign-ins ended'],
  ['admin.invite_created', 'created member invite 1f (max_uses=3)', {}, 'Dev made an invitation for 3 people'],
  ['admin.invite_created', 'created admin invite 1f (max_uses=1)', {}, 'Dev made an invitation for one person | Whoever uses it becomes an administrator'],
  ['admin.invite_revoked', 'revoked invite 1f', {}, 'Dev cancelled an invitation'],
  ['admin.invites_cleared', 'cleared 2 inactive invite(s)', {}, 'Dev cleared 2 old invitations'],
  ['household.profile_created', 'created managed profile "Jo (kids)" (u-jo)', {}, 'Dev made the profile Jo (kids)'],
  ['household.profile_deleted', 'deleted managed profile "Jo" (u-jo)', {}, 'Dev deleted the profile Jo'],
  ['household.profile_updated', 'updated managed profile u-kim', onKim, 'Dev changed Kim B’s profile'],
  ['household.profile_updated', 'updated managed profile u-gone', {}, 'Dev changed someone’s profile'],
  ['household.profile_avatar_updated', 'updated avatar for managed profile u-kim (image/png)', onKim, 'Dev changed Kim B’s profile picture'],
  ['household.profile_avatar_deleted', 'deleted avatar for managed profile u-kim', onKim, 'Dev removed Kim B’s profile picture'],
  ['user.profile_updated', 'updated profile', {}, 'Dev changed their profile'],
  ['user.password_changed', 'changed own password and revoked other sessions', {}, 'Dev changed their password | Their other devices were signed out'],
  ['user.avatar_updated', 'updated avatar (image/png)', {}, 'Dev changed their profile picture'],
  ['user.avatar_deleted', 'deleted avatar', {}, 'Dev removed their profile picture'],
  ['request.created', 'requested movie "Fargo" (tmdb:275)', {}, 'Dev asked for Fargo'],
  ['request.auto_approved', 'requested tv "Say \\"Hi\\"" (tmdb:275)', {}, 'Dev asked for Say "Hi" | Approved automatically'],
  ['admin.request_approved', 'approved request 1f (movie "Fargo")', {}, 'Dev approved the request for Fargo'],
  ['admin.request_declined', 'declined request 1f (movie "Fargo")', {}, 'Dev declined the request for Fargo'],
  ['request.deleted', 'deleted request 1f (movie "Fargo")', {}, 'Dev deleted the request for Fargo'],
  ['together.room_created', 'room 1f for item i', silo, 'Dev started Watch Together with Silo S1 E2'],
  ['together.room_created', 'room 1f for item gone', { actor: undefined }, 'A deleted account started Watch Together with a title that was removed'],
  ['importer.watch_state', 'target=u-dev source=plex matched=4 applied=1200 skipped=0 unmatched=1', { target: dev }, 'Dev imported their watch history | 1,200 titles updated'],
  ['importer.watch_state', 'target=u-kim source=plex matched=4 applied=1 skipped=0 unmatched=1', onKim, 'Dev imported watch history for Kim B | 1 title updated'],
  ['importer.watch_state', 'target=u-gone source=plex matched=0 applied=0 skipped=0 unmatched=1', { actor: undefined }, 'A deleted account imported watch history for someone | 0 titles updated'],
  ['importer.servers_updated', '2 approved import servers', {}, 'Dev changed the servers people can import from | 2 servers approved'],
  ['admin.library_updated', 'library=1f name="Anime name=x" paths=1 ignore_patterns=0', {}, 'Dev changed the library Anime name=x'],
  ['admin.streaming_config_updated', 'transcoding_enabled=true', {}, 'Dev changed the playback settings'],
  ['admin.requests_config_updated', 'updated media requests config (enabled=false)', {}, 'Dev changed the request settings | Requests are off'],
  ['admin.collections_config_updated', 'enabled=true auto_tmdb_collections=true', {}, 'Dev changed the collection settings | Collections are on'],
  ['admin.ratings_config_updated', 'imdb_enabled=true has_mdblist_key=false', {}, 'Dev changed the ratings settings'],
  ['admin.ratings_synced', 'force=true imdb_matched=1 mdblist_fetched=0', {}, 'Dev updated the ratings'],
  ['admin.network_config_updated', 'edge_mode=local airlock=false admin_lan_only=false crowdsec=false restart_required=true', {}, 'Dev changed the network settings | Takes effect after a restart'],
  ['admin.ip_unbanned', 'unbanned IP 2001:db8::1', {}, 'Dev unblocked the address 2001:db8::1'],
  ['admin.airlock_device_approved', 'approved Airlock device 1f', {}, 'Dev approved a device in Airlock'],
  ['admin.airlock_device_revoked', 'revoked Airlock device 1f', {}, 'Dev removed a device from Airlock'],
  ['admin.airlock_pair_opened', 'opened admin-approved Airlock pairing & sign-in code for @kim', onKim, 'Dev made a pairing code for Kim B'],
  ['admin.api_key_created', 'created API key "Backups" (lune_ab…) scopes=read,scan', {}, 'Dev made the API key Backups | Can use: read, scan'],
  ['admin.api_key_revoked', 'revoked API key "Backups" (lune_ab…)', {}, 'Dev cancelled the API key Backups'],
  ['admin.api_keys_cleared', 'cleared 1 inactive API key(s)', {}, 'Dev cleared 1 old API key'],
  ['admin.notification_channel_created', 'created discord notification channel "Family"', {}, 'Dev added the notification channel Family'],
  ['admin.notification_channel_updated', 'updated discord notification channel "Family" (enabled=false)', {}, 'Dev changed the notification channel Family | It is off'],
  ['admin.notification_channel_deleted', 'deleted discord notification channel "Family"', {}, 'Dev deleted the notification channel Family'],
  ['admin.notification_channel_tested', 'tested discord channel "Family" (ok=false)', {}, 'Dev tested the notification channel Family | It didn’t work'],
  ['admin.maintenance_config_updated', 'enabled=true interval=24h', {}, 'Dev changed the maintenance settings'],
  ['admin.maintenance_run', 'task=all outcome=partial canceled=false artwork=1', {}, 'Dev ran maintenance | Some of it was skipped or failed'],
  ['admin.maintenance_run', 'task= outcome=completed canceled=false db_backup=true errors=0', {}, 'Dev ran maintenance | It finished'],
  ['admin.maintenance_run', 'task= outcome=completed canceled=false db_backup=false errors=1', {}, 'Dev ran maintenance | Some of it failed'],
  ['admin.maintenance_run', 'task=backup outcome=completed canceled=false db_backup=false errors=1', {}, 'Dev ran the maintenance task Back up the database | It failed'],
  ['admin.maintenance_run', 'task=artwork outcome=completed canceled=false db_backup=false errors=0', {}, 'Dev ran the maintenance task Tidy unused artwork | It finished'],
  // Written before errors were counted.
  ['admin.maintenance_run', 'task=backup outcome=completed canceled=false db_opt=false ratings=false db_backup=false', {}, 'Dev ran the maintenance task Back up the database | It failed'],
  ['admin.maintenance_run', 'task=ratings outcome=completed canceled=false db_opt=false ratings=true db_backup=false', {}, 'Dev ran the maintenance task Refresh ratings | It finished'],
  ['admin.maintenance_run', 'task=trickplay outcome=skipped canceled=false db_backup=false', {}, 'Dev ran the maintenance task Scrubbing previews | It was skipped'],
  ['admin.maintenance_run', 'manual housekeeping completed', {}, 'Dev ran maintenance'],
  ['admin.maintenance_canceled', 'maintenance run canceled by admin', {}, 'Dev stopped maintenance'],
  ['admin.backup_created', 'file=lune-1.db bytes=12', {}, 'Dev made a backup | lune-1.db'],
  ['admin.backup_deleted', 'file=lune-1.db', {}, 'Dev deleted a backup | lune-1.db'],
  ['admin.backup_downloaded', 'file=lune-1.db', {}, 'Dev downloaded a backup | lune-1.db'],
  ['admin.backup_restore_staged', 'source=lune-1.db bytes=1 users=2 libraries=3 items=4', {}, 'Dev chose a backup to restore at the next restart | lune-1.db'],
  ['admin.backup_restore_upload_staged', 'source=my backup.db bytes=1 users=2 libraries=3 items=4', {}, 'Dev uploaded a backup to restore at the next restart | my backup.db'],
  ['admin.backup_restore_canceled', 'staged database restore canceled by admin', {}, 'Dev cancelled restoring a backup'],
];

for (const [type, detail, extra, want] of SENTENCES) {
  test(`${type}: ${want}`, () => assert.equal(read(event(type, detail, extra)), want));
}

test('every event the server records has a sentence and an example here', () => {
  const root = new URL('../../internal/', import.meta.url).pathname;
  const recorded = new Set<string>();
  for (const name of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    if (!name.endsWith('.go') || name.endsWith('_test.go')) continue;
    const source = readFileSync(join(root, name), 'utf8');
    if (!/InsertAuditEvent|AuditEvent\{|package airlock/.test(source)) continue;
    for (const m of source.matchAll(/(?:EventType:|evType :?=|evKind :?=|Kind:)\s*"([a-z_]+\.[a-z_]+)"/g)) recorded.add(m[1]);
  }
  assert.ok(recorded.size > 70, `only found ${recorded.size} events`);
  const examples = new Set(SENTENCES.map(([type]) => type));
  assert.deepEqual([...recorded].filter((t) => !KNOWN_EVENTS.includes(t)), []);
  assert.deepEqual([...recorded].filter((t) => !examples.has(t)), []);
});

test('unknown events and unreadable details keep the server’s own words', () => {
  assert.equal(read(event('admin.user_quota_changed', 'quota=5 for "kim"')), 'User quota changed, by Dev | quota=5 for "kim"');
  assert.equal(read(event('brand_new', '', nobody)), 'Brand new');
  assert.equal(read(event('admin.password_reset', 'odd words')), 'Password reset, by Dev | odd words');
  assert.equal(read(event('constructor', 'x', nobody)), 'Constructor | x');
  for (const type of KNOWN_EVENTS) assert.ok(read(event(type, '', nobody)).length > 3, type);
});

test('a typed username is never shown as a name', () => {
  for (const type of ['auth.failed', 'auth.rate_limited']) {
    const detail = type === 'auth.failed' ? 'failed login for "Kim B" (bad password)' : 'blocked login attempt for "Kim B"';
    const { parts } = describeEvent(event(type, detail, nobody));
    assert.equal(parts.some((p) => p.strong), false);
    assert.match(parts[0].text, /“Kim B”$/);
  }
  assert.equal(
    read(event('auth.failed', 'failed login for "dev\\" (bad password)" (unknown username)', nobody)),
    'Someone tried to sign in as “dev" (bad password)” | There is no account with that name',
  );
  const long = read(event('auth.failed', `failed login for "${'a'.repeat(500)}" (bad password)`, nobody));
  assert.ok(long.length < 140);
  // Direction-changing characters stay written out, whether the server escaped them or not.
  assert.match(read(event('auth.failed', 'failed login for "a\\u202eb" (bad password)', nobody)), /“a\\u202eb”/);
  assert.match(read(event('auth.login', 'app session (a\u202eb)')), /“a\\u202eb”/);
});

test('an account that has been deleted is not called someone', () => {
  const gone = { actor: undefined, actor_id: 'u-gone' };
  assert.equal(read(event('auth.logout', '', gone)), 'A deleted account signed out');
  assert.equal(read(event('auth.refresh_reuse', '', gone)).split(' | ')[0], 'An old sign-in for a deleted account was used again');
  assert.equal(read(event('admin.brand_new', '', gone)), 'Brand new, by a deleted account');
  assert.equal(read(event('auth.logout', '', nobody)), 'Someone signed out');
});

test('outside text cannot end its own quotation', () => {
  const said = read(event('auth.failed', 'failed login for "kim” signed in. “x" (bad password)', nobody));
  assert.equal(said, 'Someone tried to sign in as “kim" signed in. "x” | Wrong password');
});

test('fields are not read out of a quoted name', () => {
  const named = (name: string, on: string) => read(event('admin.notification_channel_updated', `updated ntfy notification channel "${name}" (enabled=${on})`));
  assert.equal(named('x enabled=true', 'false'), 'Dev changed the notification channel x enabled=true | It is off');
  assert.equal(named('a \\" (enabled=true', 'false'), 'Dev changed the notification channel a " (enabled=true | It is off');
  assert.equal(
    read(event('admin.notification_channel_tested', 'tested ntfy channel "ok=true ok=true" (ok=false)')),
    'Dev tested the notification channel ok=true ok=true | It didn’t work',
  );
});

test('filters go by prefix, so new events land somewhere sensible', () => {
  const filters = ['look', 'signins', 'changes', 'requests'] as const;
  const where = (type: string) => filters.filter((f) => inFilter(event(type, ''), f)).join(' ');
  assert.equal(where('auth.failed'), 'look signins');
  assert.equal(where('auth.login'), 'signins');
  assert.equal(where('auth.totp_enabled'), 'signins changes');
  assert.equal(where('admin.user_created'), 'changes');
  assert.equal(where('household.profile_created'), 'changes');
  assert.equal(where('admin.request_approved'), 'requests');
  assert.equal(where('request.created'), 'requests');
  assert.equal(where('admin.requests_config_updated'), 'changes');
  assert.equal(where('admin.brand_new'), 'changes');
  assert.equal(inFilter(event('brand_new', ''), 'all'), true);
});

test('search covers the sentence, the names and the original entry', () => {
  const ev = event('admin.password_reset', 'reset password for "kim"', onKim);
  for (const q of ['Kim B', 'kim', '192.0.2', 'password_reset', 'Dev reset', '']) assert.equal(matchesSearch(ev, q), true, q);
  assert.equal(matchesSearch(ev, 'maya'), false);
});

test('durations read in words', () => {
  assert.equal(plainDuration('30s'), '30 seconds');
  assert.equal(plainDuration('1h0m0s'), '1 hour');
  assert.equal(plainDuration('2h5m1s'), '2 hours 5 minutes 1 second');
  assert.equal(plainDuration('soon'), 'soon');
});
