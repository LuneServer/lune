import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  formatEpisodeCode,
  formatSeasonEpisode,
  isDuplicateEpisodeTitle,
} from '../src/lib/episodeFormat.ts';

test('formatEpisodeCode writes S1 E2 without leading zeros', () => {
  assert.equal(formatEpisodeCode({ season_number: 1, episode_number: 2 }), 'S1 E2');
  assert.equal(formatEpisodeCode({ season_number: 0, episode_number: 1 }), 'S0 E1');
  assert.equal(formatEpisodeCode({ season_number: 12, episode_number: 10 }), 'S12 E10');
  assert.equal(formatEpisodeCode({ episode_number: 8 }), 'E8');
  assert.equal(formatEpisodeCode({ absolute_episode_number: 7 }), 'EP 7');
  assert.equal(formatEpisodeCode({}), '');
  assert.equal(formatEpisodeCode(null), '');
});

test('formatSeasonEpisode handles missing and zero pairs cleanly', () => {
  assert.equal(formatSeasonEpisode(2, 6), 'S2 E6');
  assert.equal(formatSeasonEpisode(0, 1), 'S0 E1');
  assert.equal(formatSeasonEpisode(0, 0), '');
  assert.equal(formatSeasonEpisode(undefined, undefined), '');
});

test('isDuplicateEpisodeTitle recognises padded and unpadded copies of the episode code', () => {
  assert.equal(isDuplicateEpisodeTitle('S01E05', 'S1 E5'), true);
  assert.equal(isDuplicateEpisodeTitle('s1 e5', 'S1 E5'), true);
  assert.equal(isDuplicateEpisodeTitle('S01:E05', 'S1 E5'), true);
  assert.equal(isDuplicateEpisodeTitle('S1 · E5', 'S1 E5'), true);
  assert.equal(isDuplicateEpisodeTitle('Pilot', 'S1 E1'), false);
  assert.equal(isDuplicateEpisodeTitle('', 'S1 E1'), false);
});
