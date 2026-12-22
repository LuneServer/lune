import assert from 'node:assert/strict';
import { test } from 'node:test';

import { playbackReason } from '../src/lib/playbackDetails.ts';

const plan = (over = {}) => ({ mode: 'direct' as const, reason: 'direct play', transcode_enabled: true, ...over });

test('playbackReason explains each mode without the server’s wording', () => {
  assert.equal(playbackReason(plan(), false), 'This browser can play the file as it is.');
  assert.match(
    playbackReason(plan({ mode: 'remux', reason: 'direct stream zero-transcode container remux', audio_copy: true }), false),
    /different kind of file/,
  );
  assert.match(
    playbackReason(plan({ mode: 'remux', reason: 'direct stream video copy with container/audio remux' }), false),
    /original sound/,
  );
  assert.match(playbackReason(plan({ mode: 'transcode', reason: 'HDR video requires SDR transcoding for this client' }), false), /HDR/);
  assert.match(playbackReason(plan({ mode: 'transcode', reason: 'x', limited_by: 'auto' }), false), /connection/);
  assert.match(playbackReason(plan({ mode: 'transcode', reason: 'user selected quality transcode' }), true), /couldn’t play the original/);
  assert.equal(playbackReason(plan({ mode: 'transcode', reason: 'something new' }), false), 'This browser can’t play the original video.');
});
