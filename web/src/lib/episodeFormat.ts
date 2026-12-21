export interface EpisodeNumbers {
  season_number?: number | null;
  episode_number?: number | null;
  absolute_episode_number?: number | null;
}

/**
 * Canonical episode label across the web client: "S1 E2", "S0 E1", "E5", or "EP 5".
 * Empty string when the item carries no episode numbers.
 */
export function formatEpisodeCode(item: EpisodeNumbers | null | undefined): string {
  if (!item) return '';
  if (item.season_number != null && item.episode_number != null) {
    return `S${item.season_number} E${item.episode_number}`;
  }
  if (item.episode_number != null) return `E${item.episode_number}`;
  if (item.absolute_episode_number != null) return `EP ${item.absolute_episode_number}`;
  return '';
}

/** Convenience formatter for separate season and episode numbers (history, insights). */
export function formatSeasonEpisode(season?: number | null, episode?: number | null): string {
  if (season == null && episode == null) return '';
  if (!season && !episode) return '';
  return formatEpisodeCode({ season_number: season, episode_number: episode });
}

/**
 * True when an episode's title is only a repeat of its code (e.g. "S01E05", "S1 E5", "S1:E5"),
 * so cards don't display "S1 E5 · S01E05".
 */
export function isDuplicateEpisodeTitle(title: string | undefined, code: string): boolean {
  if (!title || !code) return false;
  const normalize = (s: string) =>
    s
      .trim()
      .toUpperCase()
      .replace(/[:.\-·\s]+/g, '')
      .replace(/([SE])0+(\d)/g, '$1$2');
  return normalize(title) === normalize(code);
}
