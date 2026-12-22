import assert from 'node:assert/strict';
import { test } from 'node:test';

import { audioTrackLabels, languageName, subtitleTrackLabels } from '../src/lib/trackLabels.ts';

const audio = (over = {}) => ({ index: 1, codec: 'aac', language: 'eng', channels: 2, ...over });
const sub = (over = {}) => ({ index: 0, language: 'en', label: 'English', url: '', format: 'mov_text', ...over });

test('languageName reads two- and three-letter codes, names and unknowns', () => {
  assert.equal(languageName('en'), 'English');
  assert.equal(languageName('fre'), 'French');
  assert.equal(languageName('ger'), 'German');
  assert.equal(languageName('english'), 'English');
  assert.equal(languageName('und'), '');
  assert.equal(languageName(undefined), '');
  assert.equal(languageName('xx'), '');
});

test('audio rows use whole words and leave the format out', () => {
  assert.deepEqual(audioTrackLabels([audio(), audio({ language: 'fre', channels: 6, codec: 'ac3' })]), [
    { label: 'English', detail: 'Stereo' },
    { label: 'French', detail: '5.1' },
  ]);
  assert.deepEqual(audioTrackLabels([audio({ language: 'und' })]), [{ label: 'Main audio', detail: 'Stereo' }]);
});

test('a track title only shows what it adds', () => {
  assert.deepEqual(
    audioTrackLabels([
      audio({ title: 'English DTS-HD MA 5.1 @ 1509 kbps', codec: 'dts', channels: 6 }),
      audio({ title: 'Director’s Commentary' }),
      audio({ title: 'Commentary with cast', language: '' }),
      audio({ title: 'TrueHD Atmos 7.1', channels: 8, is_atmos: true, codec: 'truehd' }),
    ]),
    [
      { label: 'English', detail: '5.1' },
      { label: 'English', detail: 'Director’s Commentary · Stereo' },
      { label: 'Commentary with cast', detail: 'Stereo' },
      { label: 'English', detail: '7.1 · Atmos' },
    ],
  );
});

test('rows that would read the same are told apart', () => {
  assert.deepEqual(
    audioTrackLabels([audio({ codec: 'ac3', channels: 6 }), audio({ codec: 'dts', channels: 6 })]).map((r) => r.detail),
    ['5.1 · Dolby Digital', '5.1 · DTS'],
  );
  assert.deepEqual(subtitleTrackLabels([sub(), sub({ index: 1 })], true).map((r) => r.detail), ['Version 1', 'Version 2']);
});

test('subtitle rows say who they are for', () => {
  assert.deepEqual(
    subtitleTrackLabels(
      [
        sub(),
        sub({ hearing_impaired: true }),
        sub({ label: 'English (Forced)', forced: true }),
        sub({ label: 'English · Signs & Songs', forced: true }),
        sub({ label: 'English · English SDH' }),
        sub({ language: 'fr', label: 'French · Canadian' }),
      ].slice(0, 4),
      true,
    ),
    [
      { label: 'English', detail: '' },
      { label: 'English', detail: 'For hard of hearing' },
      { label: 'English', detail: 'Foreign parts only' },
      { label: 'English', detail: 'Signs and songs' },
    ],
  );
  assert.deepEqual(subtitleTrackLabels([sub({ label: 'English · English SDH' })], true), [
    { label: 'English', detail: 'For hard of hearing' },
  ]);
  assert.deepEqual(subtitleTrackLabels([sub({ language: 'fr', label: 'French · Canadian' })], true), [
    { label: 'French', detail: 'Canadian' },
  ]);
});

test('subtitles with no language still get a name', () => {
  assert.deepEqual(subtitleTrackLabels([sub({ language: 'und', label: 'UND' })], true), [{ label: 'Subtitles', detail: '' }]);
  assert.deepEqual(subtitleTrackLabels([sub({ language: 'und', label: 'Subtitles' })], true), [
    { label: 'Subtitles', detail: '' },
  ]);
});

test('picture subtitles say when this server cannot show them', () => {
  const pgs = sub({ format: 'hdmv_pgs_subtitle', requires_burn_in: true });
  assert.equal(subtitleTrackLabels([pgs], true)[0].detail, '');
  assert.match(subtitleTrackLabels([pgs], false)[0].detail, /doesn’t convert video/);
});
