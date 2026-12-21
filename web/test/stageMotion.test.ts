import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  cardPose,
  createSwipeGate,
  dragIntent,
  dragPosition,
  releaseStep,
  releaseVelocity,
  stepTarget,
  wrapDistance,
} from '../src/lib/stageMotion.ts';

test('wrapDistance goes the short way round a loop of three or more', () => {
  assert.equal(wrapDistance(7, 8), -1);
  assert.equal(wrapDistance(-7, 8), 1);
  assert.equal(wrapDistance(2, 3), -1);
  assert.equal(wrapDistance(0.25, 8), 0.25);
  // Two cards are a pair, not a loop.
  assert.equal(wrapDistance(1, 2), 1);
  assert.equal(wrapDistance(-1, 2), -1);
});

test('stepTarget keeps turning past the ends, and goes back across a pair', () => {
  assert.equal(stepTarget(7, 1, 8), 8);
  assert.equal(stepTarget(0, -1, 8), -1);
  assert.equal(stepTarget(1, 1, 2), 0);
  assert.equal(stepTarget(0, -1, 2), 1);
  assert.equal(stepTarget(0, 1, 1), 0);
});

test('a drag reaches one card either way and barely gives at the ends of a pair', () => {
  assert.equal(dragPosition(3.4, 3, 8), 3.4);
  assert.equal(dragPosition(5.2, 3, 8), 4);
  assert.equal(dragPosition(-1.6, 0, 8), -1);
  assert.equal(dragPosition(-0.8, 0, 2), -0.12);
  assert.equal(dragPosition(1.8, 1, 2), 1.12);
});

test('releaseStep moves on after a real drag or a flick, and settles back otherwise', () => {
  assert.equal(releaseStep(0.3, 0, 3, 8), 1);
  assert.equal(releaseStep(-0.3, 0, 3, 8), -1);
  assert.equal(releaseStep(0.1, 0, 3, 8), 0);
  // Pointer moving left (negative) brings the next card in.
  assert.equal(releaseStep(0.05, -0.8, 3, 8), 1);
  assert.equal(releaseStep(-0.05, 0.8, 3, 8), -1);
  // Flicked back the way it came.
  assert.equal(releaseStep(0.05, 0.8, 3, 8), 0);
  assert.equal(releaseStep(0, 0, 3, 8), 0);
});

test('a flick past the closed end of a pair, or with one card, goes nowhere', () => {
  assert.equal(releaseStep(-0.1, 2, 0, 2), 0);
  assert.equal(releaseStep(0.1, -2, 1, 2), 0);
  assert.equal(releaseStep(0.1, -2, 0, 2), 1);
  assert.equal(releaseStep(-0.1, 2, 1, 2), -1);
  assert.equal(releaseStep(0.1, -2, 0, 1), 0);
  // Three or more go round.
  assert.equal(releaseStep(-0.1, 2, 0, 3), -1);
  assert.equal(releaseStep(0.1, -2, 2, 3), 1);
});

test('holding still before letting go is not a flick', () => {
  assert.equal(releaseVelocity(-0.8, 16), -0.8);
  assert.equal(releaseVelocity(-0.8, 300), 0);
});

test('a finger moving mostly down is left to scroll the page; a mouse drags whatever its angle', () => {
  assert.equal(dragIntent(3, 2, true), 'wait');
  assert.equal(dragIntent(-8, 3, true), 'start');
  assert.equal(dragIntent(5, 9, true), 'drop');
  assert.equal(dragIntent(8, 9, true), 'drop');
  assert.equal(dragIntent(2, 5, true), 'wait');
  assert.equal(dragIntent(8, 20, false), 'start');
  assert.equal(dragIntent(3, 20, false), 'wait');
});

test('cardPose is untouched in the middle and evenly mirrored at the sides', () => {
  const front = cardPose(0, 0.9);
  assert.equal(front.scale, 1);
  assert.equal(front.artScale, 1);
  assert.equal(front.shade, 1);
  assert.equal(front.dim, 0);
  assert.equal(front.info, 1);
  const right = cardPose(1, 0.9);
  const left = cardPose(-1, 0.9);
  assert.ok(Math.abs(right.scale - 0.9) < 1e-9);
  assert.equal(right.scale, left.scale);
  assert.equal(right.artShift, -left.artShift);
  assert.equal(right.info, 0);
});

test('the picture never slides further than its zoom covers', () => {
  for (const d of [0.2, 0.5, 1, 1.6, 2.2]) {
    const { artShift, artScale } = cardPose(d, 0.9);
    assert.ok(Math.abs(artShift) <= ((artScale - 1) / 2) * 100 + 1e-9, `gap at ${d}`);
  }
});

test('one trackpad swipe moves one card, however long its momentum lasts', () => {
  const gate = createSwipeGate();
  const steps: number[] = [];
  let now = 0;
  for (const delta of [4, 12, 30, 60, 80, 70, 55, 40, 30, 24, 18, 14, 10, 8, 6, 5, 4, 3, 2, 2, 1, 1, 1, 1, 1, 1]) {
    const step = gate.push(delta, (now += 16));
    if (step) steps.push(step);
  }
  assert.deepEqual(steps, [1]);
});

test('a second swipe during the momentum of the first counts, as does one after a pause', () => {
  const gate = createSwipeGate();
  assert.equal(gate.push(-40, 0), -1);
  assert.equal(gate.push(-5, 200), 0);
  assert.equal(gate.push(-4, 300), 0);
  assert.equal(gate.push(-45, 320), -1);
  gate.reset();
  assert.equal(gate.push(20, 500), 0);
  assert.equal(gate.push(20, 516), 1);
});
