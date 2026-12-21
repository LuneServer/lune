import assert from 'node:assert/strict';
import { test } from 'node:test';

import { formatBackdropEstimate, formatByteRange } from '../src/lib/artworkEstimate.ts';

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

test('formatByteRange compacts matching units and keeps distinct units clear', () => {
  assert.equal(formatByteRange(0, 0), '0 B');
  assert.equal(formatByteRange(1.5 * MiB, 2.5 * MiB), '1.5–2.5 MB');
  assert.equal(formatByteRange(127.5 * MiB, 212.5 * MiB), '128–213 MB');
  assert.equal(formatByteRange(850 * MiB, 1.2 * GiB), '850 MB–1.2 GB');
  assert.equal(formatByteRange(1.5 * GiB, 2.5 * GiB), '1.5–2.5 GB');
  assert.equal(formatByteRange(2 * MiB, 2 * MiB), '2.0 MB');
});

test('formatBackdropEstimate handles empty, complete, and remaining states', () => {
  assert.equal(
    formatBackdropEstimate({
      total_titles: 0,
      downloaded_titles: 0,
      remaining_titles: 0,
      current_bytes: 0,
      estimated_min_bytes: 0,
      estimated_max_bytes: 0,
      observed_sample_count: 0,
      estimated_from_observed: false,
    }),
    'No library titles with TMDB backdrops yet.',
  );

  assert.equal(
    formatBackdropEstimate({
      total_titles: 85,
      downloaded_titles: 85,
      remaining_titles: 0,
      current_bytes: 170 * MiB,
      estimated_min_bytes: 0,
      estimated_max_bytes: 0,
      observed_sample_count: 85,
      estimated_from_observed: false,
    }),
    'All 85 titles already have full-resolution backdrops (170 MB on disk).',
  );

  assert.equal(
    formatBackdropEstimate({
      total_titles: 1,
      downloaded_titles: 1,
      remaining_titles: 0,
      current_bytes: 2 * MiB,
      estimated_min_bytes: 0,
      estimated_max_bytes: 0,
      observed_sample_count: 1,
      estimated_from_observed: false,
    }),
    '1 title already has a full-resolution backdrop (2.0 MB on disk).',
  );

  assert.equal(
    formatBackdropEstimate({
      total_titles: 85,
      downloaded_titles: 0,
      remaining_titles: 85,
      current_bytes: 0,
      estimated_min_bytes: 85 * 1.5 * MiB,
      estimated_max_bytes: 85 * 2.5 * MiB,
      observed_sample_count: 0,
      estimated_from_observed: false,
    }),
    'Estimated additional storage: ~128–213 MB (85 titles without HD backdrops)',
  );

  assert.equal(
    formatBackdropEstimate({
      total_titles: 100,
      downloaded_titles: 30,
      remaining_titles: 70,
      current_bytes: 60 * MiB,
      estimated_min_bytes: 112 * MiB,
      estimated_max_bytes: 168 * MiB,
      observed_sample_count: 30,
      estimated_from_observed: true,
    }),
    'Estimated additional storage: ~112–168 MB (70 titles without HD backdrops) · 30 already downloaded · based on your library average',
  );
});
