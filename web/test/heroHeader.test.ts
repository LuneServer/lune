import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  copyIsBelowBar,
  isPictureUnderHeader,
  setPictureUnderHeader,
  subscribePictureUnderHeader,
} from '../src/lib/heroHeader.ts';

test('the top bar stays clear while one hero replaces another, and is told only of real changes', () => {
  let told = 0;
  const stop = subscribePictureUnderHeader(() => told++);
  const loading = {};
  const page = {};

  assert.equal(isPictureUnderHeader(), false);
  setPictureUnderHeader(loading, true);
  setPictureUnderHeader(page, true);
  setPictureUnderHeader(loading, false);
  assert.equal(isPictureUnderHeader(), true);
  assert.equal(told, 1);

  setPictureUnderHeader(page, false);
  setPictureUnderHeader(page, false);
  assert.equal(isPictureUnderHeader(), false);
  assert.equal(told, 2);
  stop();
});

test('a copy touching the bar’s edge still counts as under it, so scrolling back up clears the bar', () => {
  const at = (top: number, isIntersecting: boolean) => ({ isIntersecting, boundingClientRect: { top } });
  // The one report made as the copy comes back into view can read exactly the bar's height, or just under.
  assert.equal(copyIsBelowBar(at(56, true), 56), true);
  assert.equal(copyIsBelowBar(at(55.5, true), 56), true);
  assert.equal(copyIsBelowBar(at(300, true), 56), true);
  // Past the bar: solid.
  assert.equal(copyIsBelowBar(at(30, false), 56), false);
  assert.equal(copyIsBelowBar(at(-200, false), 56), false);
  // Below a very short window: not on screen, but the picture is still under the bar.
  assert.equal(copyIsBelowBar(at(900, false), 56), true);
});
