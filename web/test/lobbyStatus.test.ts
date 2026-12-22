import assert from 'node:assert/strict';
import { test } from 'node:test';

import { formatNames, lobbyLine, lobbyMemberStatus, lobbyTitle } from '../src/lib/lobbyStatus.ts';

const member = (id: string, over = {}) => ({
  id,
  display_name: id,
  can_watch: true,
  status: 'ready' as const,
  start_ready: false,
  ...over,
});

test('formatNames keeps long lists short', () => {
  assert.equal(formatNames([]), '');
  assert.equal(formatNames(['Sam']), 'Sam');
  assert.equal(formatNames(['Sam', 'Jo']), 'Sam and Jo');
  assert.equal(formatNames(['Sam', 'Jo', 'Kim']), 'Sam, Jo and Kim');
  assert.equal(formatNames(['Sam', 'Jo', 'Kim', 'Maya']), 'Sam, Jo and 2 others');
});

test('lobbyMemberStatus only says Ready once someone pressed the button', () => {
  assert.equal(lobbyMemberStatus(member('a')), '');
  assert.equal(lobbyMemberStatus(member('a', { start_ready: true })), 'Ready');
  assert.equal(lobbyMemberStatus(member('a', { start_ready: true, status: 'away' })), 'Away');
  assert.equal(lobbyMemberStatus(member('a', { can_watch: false })), 'Can’t watch');
});

test('lobbyLine names who the room is still waiting for', () => {
  const me = member('me', { start_ready: true });
  assert.equal(lobbyLine([member('me'), member('Maya')], [], 'me'), 'It starts when everyone is ready.');
  assert.equal(lobbyLine([me, member('Maya')], [], 'me'), 'Waiting for Maya.');
  assert.equal(lobbyLine([me, member('Maya', { start_ready: true })], [], 'me'), 'Starting…');
});

test('a player that failed is named, with who can start anyway', () => {
  const me = member('me', { start_ready: true });
  const sam = member('Sam', { playback_failed: true });
  assert.equal(lobbyMemberStatus(sam), 'Can’t play');
  assert.equal(lobbyLine([me, sam], [], 'me'), 'The video won’t play for Sam. The host can start without them.');
  assert.equal(lobbyLine([me, sam], [], 'me', true), 'The video won’t play for Sam. You can start without them.');
});

test('lobbyLine leaves out people the room does not wait for', () => {
  const me = member('me', { start_ready: true });
  assert.equal(lobbyLine([me, member('Sam', { status: 'away' })], [], 'me'), 'Starting…');
  assert.equal(lobbyLine([me, member('Sam', { can_watch: false })], [], 'me'), 'Starting…');
});

test('lobbyLine warns that a room of one starts without the people invited', () => {
  assert.match(lobbyLine([member('me')], [], 'me'), /^It’s just you so far/);
  assert.equal(lobbyLine([member('me')], ['Sam'], 'me'), 'Sam hasn’t joined yet. It starts as soon as you’re ready.');
  assert.match(lobbyLine([member('me')], ['Sam', 'Jo'], 'me'), /^Sam and Jo haven’t joined yet/);
  assert.match(lobbyLine([member('me', { can_watch: false })], [], 'me'), /can’t watch this title/);
});

test('lobbyTitle puts the episode name first and the series under it', () => {
  const ep = { title: 'Holston’s Pick', series_title: 'Silo', season_number: 1, episode_number: 2 };
  assert.deepEqual(lobbyTitle(ep), { title: 'Holston’s Pick', detail: 'Silo S1 E2' });
  assert.deepEqual(lobbyTitle({ ...ep, title: 'S01E02' }), { title: 'Silo', detail: 'S1 E2' });
  assert.deepEqual(lobbyTitle({ title: 'Dune', year: 2021 }), { title: 'Dune', detail: '2021' });
  assert.deepEqual(lobbyTitle(null), { title: '', detail: '' });
});
