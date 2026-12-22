import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PlaybackPosition, WatchedTo, completedFlag, isNearEnd, isWatchedThrough, staysAtEnd } from '../src/lib/playbackPosition.ts';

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

/** Plays from one second to another, with the events a browser sends four times a second. */
function play(w: WatchedTo, from: number, to: number, startMs: number, rate = 1): number {
  let ms = startMs;
  for (let at = from; at <= to; at += 0.25 * rate) {
    w.note(at, ms, rate);
    ms += 250;
  }
  return ms;
}

test('the jump a browser makes where a file breaks off is not watching', () => {
  const w = new WatchedTo(0, 0);
  const ms = play(w, 0, 30, 0);
  w.note(60, ms, 1);
  assert.equal(w.sec, 30);
  assert.equal(w.place(60), 30);
  assert.equal(w.reached(60), false);
});

test('playing on after a page was frozen still counts', () => {
  const w = new WatchedTo(0, 0);
  const ms = play(w, 0, 10, 0);
  w.note(25, ms + 15_000, 1);
  assert.equal(w.sec, 25);
  // Even a step that couldn't be real only costs that one step.
  w.note(40, ms + 15_250, 1);
  assert.equal(w.sec, 25);
  w.note(40.25, ms + 15_500, 1);
  assert.equal(w.sec, 40.25);
});

test('faster playback is followed', () => {
  const w = new WatchedTo(0, 0);
  play(w, 0, 30, 0, 2);
  assert.equal(w.sec, 30);
});

test('a seek only counts once something plays there', () => {
  const w = new WatchedTo(0, 0);
  let ms = play(w, 0, 10, 0);
  w.seek(45, ms);
  assert.equal(w.sec, 10);
  assert.equal(w.place(45), 45);
  // The browser gives up on 45 and lands on the stated length.
  w.landed(60, ms + 100);
  w.note(60, ms + 200, 1);
  assert.equal(w.sec, 10);
  assert.equal(w.place(60), 45);
  assert.equal(w.reached(45), false);

  w.seek(50, ms + 1000);
  w.landed(50, ms + 1100);
  ms = play(w, 50, 52, ms + 1200);
  assert.equal(w.sec, 52);
  assert.equal(w.reached(52), true);
});

test('opening a film near its end is not having watched it', () => {
  const w = new WatchedTo(58, 0);
  w.seek(58, 10);
  w.landed(60, 50);
  assert.equal(w.reached(58), false);
  assert.equal(isNearEnd(w.sec, 60), false);
  assert.equal(w.place(60), 58);
  play(w, 58, 59, 100);
  assert.equal(w.reached(59), true);
});

test('going back forgets how far it had played', () => {
  const w = new WatchedTo(0, 0);
  const ms = play(w, 0, 58, 0);
  w.seek(20, ms);
  assert.equal(w.sec, 20);
});

test('a film is near its end only when its length is known', () => {
  assert.equal(isNearEnd(57.5, 60), true);
  assert.equal(isNearEnd(55, 60), false);
  assert.equal(isNearEnd(0, 0), false);
});

test('a film counts as watched through at 92% or in its credits', () => {
  assert.equal(isWatchedThrough(552, 600, null), true);
  assert.equal(isWatchedThrough(551, 600, null), false);
  assert.equal(isWatchedThrough(500, 600, 500), true);
  assert.equal(isWatchedThrough(499, 600, 500), false);
  assert.equal(isWatchedThrough(30, 0, null), false, 'no length at all');
  assert.equal(isWatchedThrough(Number.NEGATIVE_INFINITY, 600, 0), false, 'nothing has played');
});

test('only a proven failure keeps a film that was not watched through from being marked', () => {
  assert.equal(completedFlag(false, false), undefined, 'the server goes by the position');
  assert.equal(completedFlag(false, true), undefined);
  assert.equal(completedFlag(true, false), false);
  assert.equal(completedFlag(true, true), undefined, 'watching it is never undone');
});
