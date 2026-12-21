import assert from 'node:assert/strict';
import { test } from 'node:test';

import { captionDuration, itemCaption, newEpisodesCaption, seriesCaption } from '../src/lib/posterCaption.ts';

const film = { kind: 'movie', title: 'Alien', year: 2019, duration_ms: (2 * 60 + 3) * 60000 };
const episode = { kind: 'episode', title: 'Let It Burn', season_number: 5, episode_number: 8, duration_ms: 42 * 60000 };

test('durations are whole minutes, rounded down', () => {
  assert.equal(captionDuration((2 * 60 + 3) * 60000 + 59000), '2h 3m');
  assert.equal(captionDuration(2 * 3600000), '2h');
  assert.equal(captionDuration(42 * 60000), '42m');
  assert.equal(captionDuration(45000), '45s');
  assert.equal(captionDuration(0), '');
});

test('films read year · runtime and drop what is missing', () => {
  assert.equal(itemCaption(film), '2019 · 2h 3m');
  assert.equal(itemCaption({ ...film, year: undefined }), '2h 3m');
  assert.equal(itemCaption({ ...film, duration_ms: 0 }), '2019');
  assert.equal(itemCaption({ ...film, year: undefined, duration_ms: 0 }), '');
});

test('episodes read code · runtime, or code · title when recent', () => {
  assert.equal(itemCaption(episode), 'S5 E8 · 42m');
  assert.equal(itemCaption(episode, true), 'S5 E8 · Let It Burn');
  assert.equal(itemCaption({ ...episode, title: 's05e08' }, true), 'S5 E8');
  assert.equal(itemCaption({ ...episode, title: 'S5 E8' }, true), 'S5 E8');
  assert.equal(itemCaption({ ...episode, season_number: undefined }), 'E8 · 42m');
  assert.equal(itemCaption({ ...episode, season_number: undefined, episode_number: undefined, absolute_episode_number: 7 }), 'EP 7 · 42m');
});

test('series read year · seasons or episodes', () => {
  assert.equal(seriesCaption({ year: 2015, season_count: 6, episode_count: 62 }), '2015 · 6 seasons');
  assert.equal(seriesCaption({ year: 2015, season_count: 1, episode_count: 1 }), '2015 · 1 episode');
  assert.equal(seriesCaption({ year: 2015, season_count: 1, episode_count: 12 }), '2015 · 12 episodes');
  assert.equal(seriesCaption({ season_count: 0, episode_count: 0 }), '');
  assert.equal(newEpisodesCaption(1), '1 new episode');
  assert.equal(newEpisodesCaption(2), '2 new episodes');
});
