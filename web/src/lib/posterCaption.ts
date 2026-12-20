// The line under a poster. Mirrors the Apple clients' `LuneShellFormat` card subtitles, so the
// same title reads the same on every platform. Ratings are never part of it.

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

/** "S01E05", "E05" or "EP 05"; empty when the episode has no numbers. */
export function episodeCode(item: CaptionItem): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  if (item.season_number != null && item.episode_number != null) {
    return `S${pad(item.season_number)}E${pad(item.episode_number)}`;
  }
  if (item.episode_number != null) return `E${pad(item.episode_number)}`;
  if (item.absolute_episode_number != null) return `EP ${pad(item.absolute_episode_number)}`;
  return '';
}

/**
 * A film or episode: "2019 · 2h 3m", "S01E05 · 42m". With `recent` (Recently Added) an episode
 * reads "S01E05 · Title" instead, or just the code when its title is only a copy of it.
 */
export function itemCaption(item: CaptionItem, recent = false): string {
  const code = item.kind === 'episode' ? episodeCode(item) : '';
  if (recent && code) {
    const title = item.title.trim();
    return !title || title.toUpperCase() === code ? code : `${code} · ${title}`;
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
