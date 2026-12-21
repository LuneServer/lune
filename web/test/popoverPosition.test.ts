import assert from 'node:assert/strict';
import { test } from 'node:test';

import { computePopoverPosition } from '../src/lib/popoverPosition.ts';

test('align="start" flips leftwards when the popover would run off the right edge on a tablet', () => {
  // Reproduces Bug 2: film "…" button near right edge at 820px wide, 256px menu.
  const pos = computePopoverPosition({
    anchor: { top: 420, bottom: 468, left: 680, right: 728 },
    panelWidth: 256,
    panelHeight: 320,
    viewportWidth: 820,
    viewportHeight: 1180,
    align: 'start',
  });
  assert.equal(pos.flippedX, true);
  assert.equal(pos.left, 728 - 256);
  assert.ok(pos.left + 256 <= 820 - 12);
  assert.equal(pos.up, false);
});

test('align="start" stays left-aligned when there is plenty of room on the right', () => {
  const pos = computePopoverPosition({
    anchor: { top: 300, bottom: 348, left: 320, right: 368 },
    panelWidth: 256,
    panelHeight: 280,
    viewportWidth: 1440,
    viewportHeight: 900,
    align: 'start',
  });
  assert.equal(pos.flippedX, false);
  assert.equal(pos.left, 320);
  assert.equal(pos.up, false);
});

test('align="end" flips rightwards when anchored near the left edge', () => {
  const pos = computePopoverPosition({
    anchor: { top: 100, bottom: 140, left: 24, right: 110 },
    panelWidth: 360,
    panelHeight: 300,
    viewportWidth: 820,
    viewportHeight: 900,
    align: 'end',
  });
  assert.equal(pos.flippedX, true);
  assert.equal(pos.left, 24);
  assert.ok(pos.left >= 12);
});

test('clamps inside viewport margins even when neither side fits cleanly', () => {
  const pos = computePopoverPosition({
    anchor: { top: 100, bottom: 140, left: 200, right: 248 },
    panelWidth: 420,
    panelHeight: 240,
    viewportWidth: 460,
    viewportHeight: 800,
    align: 'start',
  });
  assert.ok(pos.left >= 12);
  assert.ok(pos.left + 420 <= 460 - 12);
});

test('opens upwards when there is more space above than below', () => {
  const pos = computePopoverPosition({
    anchor: { top: 720, bottom: 768, left: 320, right: 368 },
    panelWidth: 256,
    panelHeight: 320,
    viewportWidth: 1440,
    viewportHeight: 900,
    align: 'start',
  });
  assert.equal(pos.up, true);
  assert.equal(pos.top, undefined);
  assert.equal(pos.bottom, 900 - 720 + 10);
});
