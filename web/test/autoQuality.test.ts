// Run with `npm test` (Node's built-in runner; Node 22.18+ strips the TypeScript types).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { LONG_STALL_MS, STALL_GRACE_MS, StallTracker, planIsLower, stepDownRestartMs } from '../src/lib/autoQuality.ts';

const T0 = 1_000_000;
const AFTER_GRACE = T0 + STALL_GRACE_MS + 1;

test('two stalls within the window call for a step-down', () => {
  const t = new StallTracker();
  t.reset(T0);
  assert.equal(t.onStall(AFTER_GRACE, false), false);
  t.endStall();
  assert.equal(t.onStall(AFTER_GRACE + 10_000, false), true);
});

test('stalls inside the grace period are ignored', () => {
  const t = new StallTracker();
  t.reset(T0);
  assert.equal(t.onStall(T0 + 100, false), false);
  t.endStall();
  assert.equal(t.onStall(T0 + 200, false), false);
});

test('a long stall while playing calls for a step-down', () => {
  const t = new StallTracker();
  t.reset(T0);
  t.onStall(AFTER_GRACE, false);
  assert.equal(t.longStallDue(AFTER_GRACE + LONG_STALL_MS - 1, false), false);
  assert.equal(t.longStallDue(AFTER_GRACE + LONG_STALL_MS, false), true);
  assert.equal(t.stalling, false, 'a step-down ends the stall');
});

test('pausing during a stall never counts as a long stall', () => {
  const t = new StallTracker();
  t.reset(T0);
  t.onStall(AFTER_GRACE, false);
  // The viewer pauses while it is buffering; the long-stall check fires later.
  assert.equal(t.longStallDue(AFTER_GRACE + LONG_STALL_MS * 3, true), false);
  assert.equal(t.stalling, false);
  assert.equal(t.longStallDue(AFTER_GRACE + LONG_STALL_MS * 4, false), false, 'the stall stays ended after resume');
});

test('a pause event ending the stall stops the long-stall check', () => {
  const t = new StallTracker();
  t.reset(T0);
  t.onStall(AFTER_GRACE, false);
  t.endStall(); // onPause
  assert.equal(t.longStallDue(AFTER_GRACE + LONG_STALL_MS * 2, false), false);
});

test('waiting events while paused are not counted', () => {
  const t = new StallTracker();
  t.reset(T0);
  assert.equal(t.onStall(AFTER_GRACE, true), false);
  assert.equal(t.onStall(AFTER_GRACE + 1000, true), false);
  assert.equal(t.stalling, false);
  assert.equal(t.onStall(AFTER_GRACE + 2000, false), false, 'only the first counted stall');
});

test('planIsLower only accepts a plan the server really limited below the current one', () => {
  const MBPS = 1_000_000;
  // Stepping 4 Mbps down to 1.5 Mbps.
  assert.equal(planIsLower({ limit_bitrate: 1.5 * MBPS, limited_by: 'auto_step_down' }, { limit_bitrate: 4 * MBPS }), true);
  // No free transcode slot: the server returned the original, unlimited.
  assert.equal(planIsLower({ limit_bitrate: 0, limited_by: undefined }, { limit_bitrate: 4 * MBPS }), false);
  // The source fits under the limit, so nothing was lowered.
  assert.equal(planIsLower({ limit_bitrate: 10 * MBPS, limited_by: undefined }, { limit_bitrate: 0 }, 8 * MBPS), false);
  // Not lower than the current limit.
  assert.equal(planIsLower({ limit_bitrate: 4 * MBPS, limited_by: 'user_cap' }, { limit_bitrate: 4 * MBPS }), false);
  // From Direct Play of a 20 Mbps source down to 10 Mbps.
  assert.equal(planIsLower({ limit_bitrate: 10 * MBPS, limited_by: 'auto_step_down' }, { limit_bitrate: 0 }, 20 * MBPS), true);
});

test('a seek during an in-flight step-down makes it restart at the current position', () => {
  // No seek since the step-down began: adopt its plan as is.
  assert.equal(stepDownRestartMs(4, 4, 95.5), null);
  // A Direct Play, in-window or still-debounced seek bumped the generation: renegotiate there.
  assert.equal(stepDownRestartMs(4, 5, 312.25), 312_250);
  assert.equal(stepDownRestartMs(4, 7, 0), 0);
});
