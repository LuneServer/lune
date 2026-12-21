import { formatEpisodeCode, isDuplicateEpisodeTitle } from './episodeFormat.ts';

// The line under a poster. Ratings are never part of it.

interface CaptionItem {
  kind: string;
  title: string;
  year?: number;
  season_number?: number;
  episode_number?: number;
  absolute_episode_number?: number;
  duration_ms: number;
}

interface CaptionSeries {
  year?: number;
  season_count: number;
  episode_count: number;
}

/** "42m", "2h 3m", "2h"; clips under a minute show seconds. Whole minutes, rounded down. */
export function captionDuration(ms: number): string {
  if (!(ms > 0)) return '';
  const totalMin = Math.floor(ms / 60000);
  if (totalMin < 1) return `${Math.max(1, Math.floor(ms / 1000))}s`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  return `${m}m`;
}

/** "S1 E5", "E5" or "EP 5"; empty when the episode has no numbers. */
export const episodeCode = formatEpisodeCode;

/**
 * A film or episode: "2019 · 2h 3m", "S1 E5 · 42m". With `recent` (Recently added) an episode
 * reads "S1 E5 · Title" instead, or just the code when its title is only a copy of it.
 */
export function itemCaption(item: CaptionItem, recent = false): string {
  const code = item.kind === 'episode' ? episodeCode(item) : '';
  if (recent && code) {
    const title = item.title.trim();
    return !title || isDuplicateEpisodeTitle(title, code) ? code : `${code} · ${title}`;
  }
  return [code || (item.year && item.year > 0 ? String(item.year) : ''), captionDuration(item.duration_ms)]
    .filter(Boolean)
    .join(' · ');
}

/** A series: "2019 · 3 seasons", or its episode count when it has one season. */
export function seriesCaption(series: CaptionSeries): string {
  const size =
    series.season_count > 1
      ? `${series.season_count} seasons`
      : series.episode_count > 0
        ? `${series.episode_count} ${series.episode_count === 1 ? 'episode' : 'episodes'}`
        : '';
  return [series.year && series.year > 0 ? String(series.year) : '', size].filter(Boolean).join(' · ');
}

/** Recently Added, a series with a batch of new episodes: "2 new episodes". */
export function newEpisodesCaption(count: number): string {
  return count === 1 ? '1 new episode' : `${count} new episodes`;
}
