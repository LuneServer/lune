import test from 'node:test';
import assert from 'node:assert/strict';
import type { ArrInstanceConfig, MediaRequest, RequestsConfig } from '../src/lib/api.ts';
import {
  adminStatus,
  animeSummary,
  connectionSummary,
  countGroup,
  countOnTheWay,
  discoverStatus,
  failureReason,
  genreForTab,
  genresForTab,
  mineSection,
  moveCount,
  requesterStatus,
  serviceName,
  timeAgo,
  withoutReplaced,
  isBeingSent,
  needsApiKey,
} from '../src/lib/requestStatus.ts';

const NOW = new Date(2026, 11, 22, 15, 0, 0).getTime();
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const req = (over: Partial<MediaRequest>): MediaRequest => ({
  id: 'r',
  user_id: 'maya',
  username: 'maya',
  display_name: 'Maya',
  media_type: 'movie',
  is_anime: false,
  tmdb_id: 1,
  title: 'Moon',
  status: 'pending',
  created_at: ago(10 * MIN),
  updated_at: ago(10 * MIN),
  ...over,
});

test('timeAgo reads like a person would say it', () => {
  const cases: [number, string][] = [
    [-5 * MIN, 'just now'], // this computer's clock is behind the server's
    [20_000, 'just now'],
    [MIN, 'a minute ago'],
    [10 * MIN, '10 minutes ago'],
    [HOUR, 'an hour ago'],
    [5 * HOUR, '5 hours ago'],
    [20 * HOUR, 'yesterday'],
    [2 * DAY, '2 days ago'],
    [29 * DAY, '29 days ago'],
  ];
  for (const [ms, want] of cases) assert.equal(timeAgo(ago(ms), NOW), want);
  assert.equal(timeAgo(undefined, NOW), '');
  assert.equal(timeAgo('nonsense', NOW), '');
  assert.match(timeAgo(ago(60 * DAY), NOW, true), /^on /);
  assert.doesNotMatch(timeAgo(ago(60 * DAY), NOW), /^on |2026/);
  assert.match(timeAgo(ago(500 * DAY), NOW), /2025/);
});

test('timeAgo keeps an early morning request as hours until it is well into yesterday', () => {
  const oneAm = new Date(2026, 11, 22, 1, 0, 0).getTime();
  assert.equal(timeAgo(new Date(oneAm - 2 * HOUR).toISOString(), oneAm), '2 hours ago');
  assert.equal(timeAgo(new Date(oneAm - 8 * HOUR).toISOString(), oneAm), 'yesterday');
});

test('every status has a place, a name and nothing technical for the person who asked', () => {
  const note = 'radarr add movie failed: HTTP 503: upstream';
  const expected: Record<string, [string, string]> = {
    pending: ['on_the_way', 'Waiting for approval'],
    approved: ['on_the_way', 'Approved'],
    processing: ['on_the_way', 'Downloading'],
    available: ['ready', 'Added 10 minutes ago'],
    declined: ['not_added', 'Declined'],
    failed: ['not_added', 'Couldn’t be sent to the download app'],
    something_new: ['on_the_way', 'Asked for'],
  };
  for (const [status, [section, label]] of Object.entries(expected)) {
    const r = req({ status: status as MediaRequest['status'], status_note: status === 'failed' ? note : undefined });
    const text = requesterStatus(r, NOW);
    assert.equal(mineSection(status), section);
    assert.equal(text.label, label);
    assert.doesNotMatch(`${text.label} ${text.detail ?? ''}`, /radarr|http|undefined/i);
    assert.ok(adminStatus(r, NOW).label);
    assert.ok(discoverStatus(status, false).label);
  }
});

test('requesterStatus says who answered, and when', () => {
  const by = { reviewed_by: 'dev', reviewed_by_name: 'Dev', reviewed_at: ago(2 * HOUR) };
  assert.equal(requesterStatus(req({ status: 'processing', ...by }), NOW).detail, 'Approved by Dev, 2 hours ago');
  // Requests that skip approval are "approved" by the person who asked.
  assert.equal(
    requesterStatus(req({ status: 'processing', ...by, reviewed_by: 'maya' }), NOW).detail,
    'You asked 10 minutes ago',
  );
  assert.equal(
    requesterStatus(req({ status: 'declined', status_note: 'We have it on disc.', ...by }), NOW).detail,
    '“We have it on disc.” Dev, 2 hours ago',
  );
  assert.equal(requesterStatus(req({ status: 'declined', ...by }), NOW).detail, 'By Dev, 2 hours ago');
  assert.equal(requesterStatus(req({ status: 'declined' }), NOW).detail, undefined);
});

test('adminStatus says where an approved request is', () => {
  assert.equal(adminStatus(req({ status: 'approved', external_service: 'sonarr_anime', external_id: 4 })).label, 'Sent to Sonarr');
  assert.deepEqual(adminStatus(req({ status: 'approved' })), {
    label: 'Approved',
    tone: 'idle',
    detail: 'Waiting for you to add it',
  });
  assert.equal(serviceName(req({ media_type: 'tv' })), 'Sonarr');
  assert.equal(serviceName(req({ external_service: 'radarr_anime' })), 'Radarr');
});

test('failureReason turns the errors Radarr and Sonarr really give into plain words', () => {
  const cases: [string | undefined, string][] = [
    ['radarr add movie failed: HTTP 503: {"message":"unavailable"}', 'Radarr didn’t answer'],
    ['radarr lookup failed: Get "http://radarr:7878/api": dial tcp: lookup radarr: no such host', 'Radarr didn’t answer'],
    ['radarr lookup failed: context deadline exceeded', 'Radarr didn’t answer'],
    ['radarr lookup failed: Get "http://radarr:7878": EOF', 'Radarr didn’t answer'],
    ['radarr lookup failed: HTTP 401: Unauthorized', 'Radarr didn’t accept the API key'],
    ['radarr quality_profile_id must be configured', 'Radarr isn’t fully set up'],
    ['radarr API key is required', 'Radarr isn’t fully set up'],
    ['radarr add movie failed: HTTP 400: This movie has already been added', 'Radarr already has this title'],
    ['radarr add movie failed: HTTP 400: bad folder', 'Radarr turned it down'],
    ['radarr lookup failed: HTTP 404', 'Radarr couldn’t find this title'],
    ['something else', 'Couldn’t be sent to Radarr'],
    [undefined, 'Couldn’t be sent to Radarr'],
  ];
  for (const [note, want] of cases) assert.equal(failureReason(note, 'Radarr'), want, String(note));
  assert.equal(failureReason('sonarr lookup returned no series for "X"', 'Sonarr'), 'Sonarr couldn’t find this title');
});

test('counts follow the groups, and move with a request', () => {
  const counts = { pending: 2, approved: 1, processing: 1, failed: 3, available: 5, declined: 4 };
  assert.equal(countOnTheWay(counts), 4);
  assert.equal(countGroup(counts, 'open'), 7);
  assert.equal(countGroup(counts, 'added'), 5);
  assert.equal(countGroup(counts, 'declined'), 4);
  assert.equal(countGroup(undefined, 'open'), 0);
  assert.deepEqual(moveCount({ pending: 1 }, 'pending', 'failed'), { pending: 0, failed: 1 });
  assert.deepEqual(moveCount({}, 'pending'), { pending: 0 });
});

test('a failed title on a poster waits for the admin, unless you are the admin', () => {
  assert.equal(discoverStatus('failed', false).label, 'Waiting for the admin');
  assert.equal(discoverStatus('failed', true).label, 'Couldn’t be sent');
});

test('a declined request asked for again since is dropped', () => {
  const old = req({ id: 'old', status: 'declined', created_at: ago(3 * DAY) });
  const newer = req({ id: 'newer', status: 'declined', created_at: ago(DAY) });
  const pending = req({ id: 'p', created_at: ago(MIN) });
  const otherKind = req({ id: 'tv', media_type: 'tv', created_at: ago(MIN) });
  const ids = (r: MediaRequest[]) => r.map((x) => x.id);
  assert.deepEqual(ids(withoutReplaced([newer, old], [])), ['newer']);
  assert.deepEqual(ids(withoutReplaced([newer, old], [pending])), []);
  assert.deepEqual(ids(withoutReplaced([newer], [otherKind])), ['newer']);
});

test('genres carry over between tabs where they can', () => {
  assert.equal(genreForTab(28, 'tv'), 10759);
  assert.equal(genreForTab(10765, 'movies'), 878);
  assert.equal(genreForTab(10765, 'trending'), 878);
  assert.equal(genreForTab(35, 'anime'), 35);
  assert.equal(genreForTab(27, 'tv'), 0);
  assert.equal(genreForTab(16, 'anime'), 0);
  assert.equal(genreForTab(0, 'movies'), 0);
  assert.ok(genresForTab('trending').some((g) => g.name === 'Kids'));
});

const slot = (over: Partial<ArrInstanceConfig> = {}): ArrInstanceConfig => ({
  enabled: true,
  url: 'http://radarr:7878',
  api_key: '',
  has_api_key: true,
  quality_profile_id: 4,
  root_folder: '/media/movies',
  search_on_add: true,
  ...over,
});
const off = slot({ enabled: false, url: '', has_api_key: false });

test('connectionSummary', () => {
  assert.deepEqual(connectionSummary(slot(), 'HD-1080p', true), { tone: 'healthy', text: 'Connected · HD-1080p · /media/movies' });
  assert.deepEqual(connectionSummary(slot(), undefined, false), { tone: 'danger', text: 'Not answering · /media/movies' });
  assert.equal(connectionSummary(slot(), 'HD', undefined).text, 'Checking… · HD · /media/movies');
  assert.equal(connectionSummary(slot({ root_folder: '' }), 'HD', true).tone, 'warning');
  assert.equal(connectionSummary(off, undefined, undefined).text, 'Not connected');
  assert.equal(connectionSummary(slot({ enabled: false }), undefined, undefined).text, 'Turned off');
});

test('animeSummary covers every choice', () => {
  const cfg = (over: Partial<RequestsConfig>): RequestsConfig => ({
    enabled: true,
    radarr: slot(),
    sonarr: slot(),
    radarr_anime: off,
    sonarr_anime: off,
    ...over,
  });
  assert.equal(animeSummary(cfg({})), 'Goes to the same places as everything else');
  assert.equal(
    animeSummary(cfg({ sonarr_anime: slot() })),
    'Movies go with everything else. Series go to a separate Sonarr.',
  );
  assert.equal(
    animeSummary(cfg({ radarr: slot({ anime_quality_profile_id: 3 }), sonarr: slot({ anime_quality_profile_id: 3, anime_root_folder: '/anime' }) })),
    'Movies use their own quality in Radarr. Series use their own quality and folder in Sonarr.',
  );
});

test('a new address needs its API key typed again', () => {
  const saved = { url: 'http://radarr:7878', has_api_key: true };
  assert.equal(needsApiKey(saved, 'http://radarr:7878/'), false);
  assert.equal(needsApiKey(saved, 'http://radarr:7878/radarr'), false);
  assert.equal(needsApiKey(saved, 'http://other:7878'), true);
  assert.equal(needsApiKey(saved, 'https://radarr:7878'), true);
  assert.equal(needsApiKey(saved, ''), false);
  assert.equal(needsApiKey({ url: '', has_api_key: false }, 'http://radarr:7878'), true);
});

test('a request being sent says so, and one declined meanwhile says where it still is', () => {
  const sending = req({ status: 'pending', sending: true });
  assert.equal(isBeingSent(sending), true);
  assert.equal(adminStatus(sending, NOW).label, 'Being sent to Radarr');
  assert.equal(requesterStatus(sending, NOW).label, 'Approved');

  const declined = req({ status: 'declined', sending: true, status_note: 'No', external_service: 'sonarr', external_id: 88 });
  assert.equal(isBeingSent(declined), false);
  assert.equal(
    adminStatus(declined, NOW).detail,
    '“No” Sonarr already has it and may still download it. To stop that, remove it in Sonarr.',
  );
  assert.equal(adminStatus(req({ status: 'declined', status_note: 'No' }), NOW).detail, '“No”');
});

test('the key is asked for exactly when the server would drop the saved one', () => {
  const saved = (url: string) => ({ url, has_api_key: true });
  assert.equal(needsApiKey(saved('http://radarr:80'), 'http://radarr'), false);
  assert.equal(needsApiKey(saved('https://radarr'), 'https://radarr:443/x'), false);
  assert.equal(needsApiKey(saved('radarr:7878'), 'radarr:7878'), false);
  assert.equal(needsApiKey(saved('radarr:7878'), 'other:7878'), true);
  assert.equal(needsApiKey(saved('http://radarr'), 'https://radarr'), true);
});
