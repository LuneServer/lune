import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isPictureUnderHeader, setPictureUnderHeader, subscribePictureUnderHeader } from '../src/lib/heroHeader.ts';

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
