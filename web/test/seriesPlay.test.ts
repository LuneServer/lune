import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { MediaItemSummary, SeriesDetail } from '../src/lib/api.ts';
import { initialSeriesSeason, seriesPlayTarget } from '../src/components/detail/seriesPlay.ts';

function ep(id: string, season: number, episode: number): MediaItemSummary {
  return {
    id,
    library_id: 'lib-anime',
    kind: 'episode',
    title: `Ep ${season}.${episode}`,
    series_title: 'Attack on Titan',
    season_number: season,
    episode_number: episode,
    duration_ms: 1440_000,
  };
}

function makeSeries(overrides: Partial<SeriesDetail> = {}): SeriesDetail {
  const s0e1 = ep('s0e1', 0, 1);
  const s1e1 = ep('s1e1', 1, 1);
  const s2e1 = ep('s2e1', 2, 1);
  return {
    library_id: 'lib-anime',
    library_kind: 'anime',
    title: 'Attack on Titan',
    genres: [],
    studios: [],
    cast: [],
    season_count: 3,
    episode_count: 3,
    watched_count: 0,
    next_up: s0e1,
    seasons: [
      { season_number: 0, episodes: [{ item: s0e1 }] },
      { season_number: 1, episodes: [{ item: s1e1 }] },
      { season_number: 2, episodes: [{ item: s2e1 }] },
    ],
    ...overrides,
  };
}

test('untouched series with Specials opens on Season 1 and Play targets S1 E1', () => {
  const detail = makeSeries();
  assert.equal(seriesPlayTarget(detail).target?.id, 's1e1');
  assert.equal(initialSeriesSeason(detail), 1);
});

test('series with progress in Specials stays on Season 0', () => {
  const s0e1 = ep('s0e1', 0, 1);
  const detail = makeSeries({
    next_up: s0e1,
    seasons: [
      {
        season_number: 0,
        episodes: [{ item: s0e1, progress: { item_id: 's0e1', position_ms: 300_000, duration_ms: 1440_000, completed: false, play_count: 1, last_played_at: '' } }],
      },
      { season_number: 1, episodes: [{ item: ep('s1e1', 1, 1) }] },
    ],
  });
  assert.equal(seriesPlayTarget(detail).target?.id, 's0e1');
  assert.equal(seriesPlayTarget(detail).resuming, true);
  assert.equal(initialSeriesSeason(detail), 0);
});

test('series whose next_up is in Season 2 opens on Season 2', () => {
  const s2e1 = ep('s2e1', 2, 1);
  const detail = makeSeries({ watched_count: 1, next_up: s2e1 });
  assert.equal(initialSeriesSeason(detail), 2);
});

test('specials-only series opens on Season 0', () => {
  const s0e1 = ep('s0e1', 0, 1);
  const detail = makeSeries({
    season_count: 1,
    episode_count: 1,
    next_up: s0e1,
    seasons: [{ season_number: 0, episodes: [{ item: s0e1 }] }],
  });
  assert.equal(seriesPlayTarget(detail).target?.id, 's0e1');
  assert.equal(initialSeriesSeason(detail), 0);
});
