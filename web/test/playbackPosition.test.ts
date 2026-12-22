import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PlaybackPosition, staysAtEnd } from '../src/lib/playbackPosition.ts';

test('a converted stream counts from where it began', () => {
  const p = new PlaybackPosition(480, 480);
  assert.equal(p.read(0), 480);
  assert.equal(p.started, false);
  assert.equal(p.read(12.5), 492.5);
  assert.equal(p.started, true);
});

test('a held position survives the element being reset', () => {
  const p = new PlaybackPosition(480, 480);
  p.read(1000);
  assert.equal(p.hold(1001), 1481);
  assert.equal(p.read(0), 1481);
  p.release();
  assert.equal(p.read(1002), 1482);
});

test('failing before anything played keeps the resume point and has nothing to save', () => {
  const direct = new PlaybackPosition(0, 1800);
  assert.equal(direct.hold(0), 1800);
  assert.equal(direct.started, false);
  assert.equal(new PlaybackPosition(0, 1.5).read(0), 0);
  assert.equal(new PlaybackPosition(0, 1800).read(Number.NaN), 1800);
});

test('going back to the very beginning is a real position once playing', () => {
  const p = new PlaybackPosition(0, 1800);
  p.read(1800);
  assert.equal(p.read(0), 0);
  const q = new PlaybackPosition(0, 0);
  q.markStarted();
  assert.equal(q.started, true);
});

test('someone who finished stays put until the room goes back', () => {
  assert.equal(staysAtEnd(null, 90), false);
  assert.equal(staysAtEnd(60, 90), true);
  assert.equal(staysAtEnd(60, 59), true);
  assert.equal(staysAtEnd(60, 20), false);
});
