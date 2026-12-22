import type { MediaItemSummary, PlaybackProgress, SeriesDetail } from '../../lib/api';

/**
 * What Play starts on a series: the server's next_up, else the first regular episode. A series
 * nobody has started begins at S1 E1 even when next_up points at a special (season 0), which the
 * server reports first for some untouched shows.
 */
export function seriesPlayTarget(detail: SeriesDetail | null | undefined): {
  target: MediaItemSummary | null;
  progress?: PlaybackProgress;
  resuming: boolean;
} {
  if (!detail) return { target: null, resuming: false };
  const all = detail.seasons.flatMap((s) => s.episodes);
  const first =
    detail.seasons.find((s) => s.season_number > 0 && s.episodes.length > 0)?.episodes[0]?.item ?? all[0]?.item ?? null;
  const started =
    (detail.watched_count ?? 0) > 0 || all.some((ep) => ep.progress && (ep.progress.position_ms > 0 || ep.progress.completed));
  const next =
    detail.next_up && !(detail.next_up.season_number === 0 && !started && first && first.season_number !== 0)
      ? detail.next_up
      : null;
  const target = next ?? first;
  const progress = target ? all.find((ep) => ep.item.id === target.id)?.progress : undefined;
  const resuming = Boolean(next && progress && progress.position_ms > 0 && !progress.completed);
  return { target, progress, resuming };
}

/**
 * The season a series page opens on: follows the exact same rule as `seriesPlayTarget` so an
 * unwatched show with Specials (season 0) opens on Season 1 instead of Specials.
 */
export function initialSeriesSeason(detail: SeriesDetail | null | undefined): number | null {
  if (!detail || detail.seasons.length === 0) return null;
  const { target } = seriesPlayTarget(detail);
  if (target?.season_number != null && detail.seasons.some((s) => s.season_number === target.season_number)) {
    return target.season_number;
  }
  const firstRegular = detail.seasons.find((s) => s.season_number > 0 && s.episodes.length > 0);
  return firstRegular?.season_number ?? detail.seasons[0].season_number;
}
