import assert from 'node:assert/strict';
import { test } from 'node:test';

import { describeProblem, problemFromResponse, problemFromSetup } from '../src/lib/playbackProblem.ts';

test('a file the server gave up on is final after one retry', () => {
  assert.deepEqual(problemFromResponse({ status: 502, failure: 'unreadable', failureDetail: 'moov%20atom%20not%20found' }), {
    kind: 'unreadable',
    detail: 'moov atom not found · HTTP 502',
    retryOnce: true,
  });
  assert.equal(problemFromResponse({ status: 502, failure: 'missing' })?.kind, 'missing');
  assert.equal(problemFromResponse({ status: 502, failure: 'something newer' })?.kind, 'conversion');
});

test('answers that may pass by themselves are not problems yet', () => {
  assert.equal(problemFromResponse({ status: 502 }), null, 'transcode still starting, or a proxy');
  assert.equal(problemFromResponse({ status: 503 }), null);
  assert.equal(problemFromResponse({ status: 504 }), null);
  assert.equal(problemFromResponse({ status: 0 }), null, 'no connection');
});

test('answers that will not change are final at once', () => {
  for (const [status, kind] of [
    [401, 'stopped'],
    [403, 'stopped'],
    [410, 'no_access'],
    [429, 'busy'],
    [501, 'no_conversion'],
  ] as const) {
    const p = problemFromResponse({ status });
    assert.equal(p?.kind, kind);
    assert.equal(p?.retryOnce, undefined);
  }
});

test('problemFromSetup tells a lost connection from a refusal', () => {
  const apiError = (status: number, message: string) => Object.assign(new Error(message), { status });
  assert.equal(problemFromSetup(new TypeError('Failed to fetch')).kind, 'connection');
  assert.equal(problemFromSetup(apiError(502, 'Bad Gateway')).kind, 'connection');
  assert.equal(problemFromSetup(apiError(404, 'media file is unavailable on disk')).kind, 'missing');
  assert.equal(problemFromSetup(apiError(429, 'too many concurrent transcode sessions')).kind, 'busy');
  assert.equal(problemFromSetup(apiError(500, 'playback error')).kind, 'unknown');
});

test('describeProblem names the title and never shows the technical reason', () => {
  const p = { kind: 'unreadable', detail: 'moov atom not found' } as const;
  const member = describeProblem(p, 'Drive', false);
  assert.equal(member.heading, 'Drive can’t be played');
  assert.match(member.body, /tell the person who runs this server/);
  assert.doesNotMatch(member.body, /moov/);
  assert.doesNotMatch(describeProblem(p, 'Drive', true).body, /tell the person/);
  assert.equal(describeProblem(p, '', false).heading, 'This can’t be played');
});
