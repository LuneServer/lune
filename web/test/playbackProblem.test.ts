import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  describeProblem,
  nextStreamStep,
  problemAfterRetries,
  problemFromResponse,
  problemFromSetup,
  problemFromVideoError,
  provenProblem,
} from '../src/lib/playbackProblem.ts';

test('only the server calling a file unreadable blames the file', () => {
  assert.deepEqual(problemFromResponse({ status: 502, failure: 'unreadable', failureDetail: 'moov%20atom%20not%20found' }), {
    kind: 'unreadable',
    detail: 'moov atom not found · HTTP 502',
  });
  for (const kind of ['missing', 'server', 'conversion'] as const) {
    assert.equal(problemFromResponse({ status: 502, failure: kind })?.kind, kind);
  }
  assert.equal(problemFromResponse({ status: 502, failure: 'interrupted' })?.kind, 'interrupted');
  assert.equal(problemFromResponse({ status: 502, failure: 'something newer' })?.kind, 'interrupted');
});

test('a damaged file gets one retry, and what has loaded is watched first', () => {
  const res = { status: 502, failure: 'unreadable' };
  assert.deepEqual(nextStreamStep(res, 1), { do: 'retry' });
  const step = nextStreamStep(res, 2);
  assert.ok(step.do === 'stop' && !step.now && step.problem.kind === 'unreadable');
});

test('the end of the film is the end', () => {
  assert.deepEqual(nextStreamStep({ status: 502, ended: true }, 0), { do: 'end' });
});

test('trouble that may pass gets every retry there is', () => {
  for (const failure of ['server', 'missing', 'interrupted', 'conversion']) {
    assert.equal(nextStreamStep({ status: 502, failure }, 0).do, 'retry');
  }
});

test('a stream that ends is the end of the film unless something is proven', () => {
  for (const kind of ['unreadable', 'missing', 'server'] as const) {
    assert.equal(provenProblem({ status: 204, failure: kind })?.kind, kind);
  }
  assert.equal(provenProblem({ status: 204, failure: 'interrupted' }), null, 'not sure');
  assert.equal(provenProblem({ status: 204, failure: 'conversion' }), null);
  assert.equal(provenProblem({ status: 204, ended: true }), null);
  assert.equal(provenProblem({ status: 0 }), null, 'no answer, or none in time');
  assert.equal(provenProblem({ status: 401 }), null, 'the session is gone');
  assert.equal(provenProblem({ status: 404 }), null);
});

test('a stopped session is final at once, and a slow start is not a problem', () => {
  const step = nextStreamStep({ status: 401 }, 0);
  assert.ok(step.do === 'stop' && step.now && step.problem.kind === 'stopped');
  assert.equal(nextStreamStep({ status: 502 }, 0).do, 'retry');
  assert.equal(nextStreamStep({ status: 0 }, 0).do, 'retry');
  assert.equal(nextStreamStep({ status: 200 }, 0).do, 'retry');
});

test('running out of retries says whether the server answered', () => {
  assert.equal(problemAfterRetries({ status: 0 }, '').kind, 'connection');
  assert.equal(problemAfterRetries({ status: 502 }, '').kind, 'interrupted');
  assert.equal(problemAfterRetries({ status: 502, failure: 'server' }, '').kind, 'server');
});

test('an error from the video element blames the file only with proof, once some of it has played', () => {
  const ok = { status: 206 };
  const base = { detail: '', playing: false, canConvert: false };
  assert.equal(problemFromVideoError({ ...base, code: 3 }, ok).kind, 'no_conversion', 'can’t decode it');
  assert.equal(problemFromVideoError({ ...base, code: 4, canConvert: true }, ok).kind, 'unsupported');
  assert.equal(problemFromVideoError({ ...base, code: 3, playing: true }, ok).kind, 'interrupted');
  assert.equal(problemFromVideoError({ ...base, code: 2, playing: true }, ok).kind, 'interrupted', 'a network drop');
  assert.equal(problemFromVideoError({ ...base, code: 2 }, { status: 0 }).kind, 'connection');
  assert.equal(problemFromVideoError({ ...base, code: 4 }, { status: 404 }).kind, 'missing');
  const cutOff = { status: 204, failure: 'unreadable' };
  assert.equal(problemFromVideoError({ ...base, code: 3, playing: true }, cutOff).kind, 'unreadable');
  assert.equal(problemFromVideoError({ ...base, code: 3 }, cutOff).kind, 'no_conversion');
  const unsure = { status: 204, failure: 'interrupted' };
  assert.equal(problemFromVideoError({ ...base, code: 3, playing: true }, unsure).kind, 'interrupted');
  assert.equal(problemFromVideoError({ ...base, code: 4, canConvert: true }, unsure).kind, 'unsupported');
});

test('only a damaged file is described as damaged', () => {
  for (const kind of ['server', 'interrupted', 'unknown', 'connection', 'stopped'] as const) {
    for (const isAdmin of [true, false]) {
      const { heading, body } = describeProblem({ kind }, 'Drive', isAdmin);
      assert.doesNotMatch(heading + body, /damaged|incomplete|replacing|can’t be played/);
    }
  }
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
    assert.equal(problemFromResponse({ status })?.kind, kind);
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
