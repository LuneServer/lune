import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  MODE_LABEL,
  countActiveStreams,
  isTranscodingMode,
  noVideoTranscodePct,
  nowPlayingSummary,
  playbackMix,
} from '../src/lib/playbackFormat.ts';

test('isTranscodingMode classifies only transcode as transcoding', () => {
  assert.equal(isTranscodingMode('direct'), false);
  assert.equal(isTranscodingMode('remux'), false);
  assert.equal(isTranscodingMode('transcode'), true);
  assert.equal(isTranscodingMode(''), false);
  assert.equal(isTranscodingMode(undefined), false);
});

test('countActiveStreams separates Direct Play, Direct Stream, and Transcode', () => {
  assert.deepEqual(
    countActiveStreams([
      { mode: 'direct' },
      { mode: 'remux' },
      { mode: 'remux' },
      { mode: 'transcode' },
    ]),
    { total: 4, directPlay: 1, directStream: 2, transcoding: 1 },
  );

  // Direct Stream is never counted as transcoding.
  assert.deepEqual(countActiveStreams([{ mode: 'remux' }]), {
    total: 1,
    directPlay: 0,
    directStream: 1,
    transcoding: 0,
  });
});

test('nowPlayingSummary never counts Direct Stream as transcoding', () => {
  assert.equal(nowPlayingSummary([]), '');

  // Single-mode sessions
  assert.equal(nowPlayingSummary([{ mode: 'direct' }]), '1 stream · Direct Play');
  assert.equal(nowPlayingSummary([{ mode: 'direct' }, { mode: 'direct' }]), '2 streams · all Direct Play');
  assert.equal(nowPlayingSummary([{ mode: 'remux' }]), '1 stream · Direct Stream');
  assert.equal(nowPlayingSummary([{ mode: 'remux' }, { mode: 'remux' }]), '2 streams · all Direct Stream');
  assert.equal(nowPlayingSummary([{ mode: 'transcode' }]), '1 stream · 1 transcoding');
  assert.equal(nowPlayingSummary([{ mode: 'transcode' }, { mode: 'transcode' }]), '2 streams · 2 transcoding');

  // Mixed Direct Play + Direct Stream (no transcoding)
  assert.equal(
    nowPlayingSummary([{ mode: 'direct' }, { mode: 'remux' }]),
    '2 streams · 1 Direct Play · 1 Direct Stream',
  );

  // Mixed with transcoding: only actual transcodes are counted
  assert.equal(
    nowPlayingSummary([{ mode: 'remux' }, { mode: 'transcode' }]),
    '2 streams · 1 transcoding',
  );
  assert.equal(
    nowPlayingSummary([{ mode: 'direct' }, { mode: 'remux' }, { mode: 'transcode' }]),
    '3 streams · 1 transcoding',
  );

  // Server-wide transcoding off suffix
  assert.equal(nowPlayingSummary([{ mode: 'remux' }], false), '1 stream · Direct Stream · transcoding off');
  assert.equal(
    nowPlayingSummary([{ mode: 'direct' }, { mode: 'remux' }], false),
    '2 streams · 1 Direct Play · 1 Direct Stream · transcoding off',
  );

  // Unknown mode does not falsely claim Direct Play or transcoding
  assert.equal(nowPlayingSummary([{ mode: '' }]), '1 stream');
  assert.equal(nowPlayingSummary([{ mode: 'direct' }, { mode: '' }]), '2 streams · 1 Direct Play');
});

test('playbackMix and noVideoTranscodePct agree with Direct Stream classification', () => {
  assert.equal(MODE_LABEL.direct, 'Direct Play');
  assert.equal(MODE_LABEL.remux, 'Direct Stream');
  assert.equal(MODE_LABEL.transcode, 'Transcode');

  const remuxOnly = playbackMix([{ mode: 'remux', plays: 3 }]);
  assert.ok(remuxOnly);
  assert.equal(noVideoTranscodePct(remuxOnly), 100);

  const mixed = playbackMix([
    { mode: 'direct', plays: 2 },
    { mode: 'remux', plays: 1 },
    { mode: 'transcode', plays: 1 },
  ]);
  assert.ok(mixed);
  assert.equal(noVideoTranscodePct(mixed), 75);
});
