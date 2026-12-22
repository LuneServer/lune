import assert from 'node:assert/strict';
import { test } from 'node:test';

import { changedSubtitleOptions, DEFAULT_SUBTITLE_STYLE } from '../src/lib/subtitleStyle.ts';

test('changedSubtitleOptions keeps only what was changed, so a save leaves the rest alone', () => {
  const before = DEFAULT_SUBTITLE_STYLE;
  assert.deepEqual(changedSubtitleOptions(before, { ...before, color: 'yellow' }), { color: 'yellow' });
  assert.deepEqual(changedSubtitleOptions(before, { ...before, background: false, outline: true }), { background: false, outline: true });
  assert.deepEqual(changedSubtitleOptions(before, { ...before }), {});
});
