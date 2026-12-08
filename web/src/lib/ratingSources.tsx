import { createContext, useContext, useMemo } from 'react';
import type { ExternalRatings, RatingSource } from './api';

export interface RatingSourceOption {
  id: RatingSource;
  label: string;
  description: string;
  example: string;
}

export const RATING_SOURCE_OPTIONS: RatingSourceOption[] = [
  { id: 'imdb', label: 'IMDb', description: 'IMDb community rating', example: 'IMDb 8.4' },
  {
    id: 'rt_critic',
    label: 'Rotten Tomatoes (Critics)',
    description: 'Tomatometer critic score',
    example: '92%',
  },
  {
    id: 'rt_audience',
    label: 'Rotten Tomatoes (Audience)',
    description: 'Popcornmeter audience score',
    example: '88%',
  },
  { id: 'metacritic', label: 'Metacritic', description: 'Metascore critic average', example: '78' },
  { id: 'tmdb', label: 'TMDB', description: 'The Movie Database community score', example: 'TMDB 7.9' },
];

export const DEFAULT_RATING_SOURCES: RatingSource[] = ['imdb'];
export const DEFAULT_AVAILABLE_RATING_SOURCES: RatingSource[] = ['imdb', 'tmdb'];

export interface RatingSourcesState {
  enabled: RatingSource[];
  available: RatingSource[];
}

export const RatingSourcesContext = createContext<RatingSourcesState>({
  enabled: DEFAULT_RATING_SOURCES,
  available: DEFAULT_AVAILABLE_RATING_SOURCES,
});

/**
 * Returns the ordered list of rating sources that are both available on this server
 * and enabled in the current user's preferences.
 */
export function useActiveRatingSources(): RatingSource[] {
  const { enabled, available } = useContext(RatingSourcesContext);
  return useMemo(() => activeRatingSources(enabled, available), [enabled, available]);
}

/**
 * Sources both enabled by the user and offered by the server, in display order. When the user
 * picked sources but this server offers none of them (e.g. only Rotten Tomatoes, without an
 * MDBList key), TMDB stands in, as it does for the server's filters (`primaryRatingSource`). An
 * empty selection ("Hide all") stays empty: no ratings.
 */
export function activeRatingSources(
  enabled: RatingSource[],
  available: RatingSource[],
): RatingSource[] {
  const active = RATING_SOURCE_OPTIONS.map((o) => o.id).filter(
    (id) => available.includes(id) && enabled.includes(id),
  );
  if (active.length === 0 && enabled.length > 0 && available.includes('tmdb')) return ['tmdb'];
  return active;
}

/** Whether this title has a usable (positive) score from `source`. */
export function hasRatingValue(
  source: RatingSource,
  rating: number | undefined,
  externalRatings: ExternalRatings | undefined,
): boolean {
  const value =
    source === 'tmdb'
      ? rating
      : source === 'imdb'
        ? externalRatings?.imdb
        : source === 'rt_critic'
          ? externalRatings?.rt_critic
          : source === 'rt_audience'
            ? externalRatings?.rt_audience
            : externalRatings?.metacritic;
  return value != null && value > 0;
}

/** TMDB votes a movie, series or Discover result needs before its score is used as a fallback. */
export const TMDB_FALLBACK_MIN_VOTES = 50;
/** TMDB votes an episode needs before its score is used as a fallback (episodes get far fewer). */
export const TMDB_FALLBACK_MIN_VOTES_EPISODE = 10;

/** What decides whether a title's TMDB score may stand in for the selected sources. */
export interface TmdbFallbackInfo {
  /** TMDB vote count (`rating_votes`); undefined when the server does not know it. */
  votes?: number;
  /** Episodes use the lower `TMDB_FALLBACK_MIN_VOTES_EPISODE` threshold. */
  episode?: boolean;
}

/** An unknown vote count allows the fallback; a known one must reach the threshold. */
export function tmdbFallbackAllowed({ votes, episode }: TmdbFallbackInfo = {}): boolean {
  if (votes == null) return true;
  return votes >= (episode ? TMDB_FALLBACK_MIN_VOTES_EPISODE : TMDB_FALLBACK_MIN_VOTES);
}

/** Whether a library item is an episode (for the TMDB fallback threshold). */
export function isEpisodeItem(item: { series_title?: string; episode_number?: number }): boolean {
  return Boolean(item.series_title) && item.episode_number != null;
}

/**
 * The sources to show for one title: every selected source it has a value for, in order.
 * When none of them has one, its TMDB score stands in (labelled TMDB) even if TMDB is not
 * selected, but only when its TMDB vote count is unknown or reaches the threshold (50, or
 * 10 for episodes); a selected TMDB is shown regardless of votes. Computed per title at
 * render time, so the selected source takes over again as soon as the title gets that
 * rating. Display only: the server's min_rating / rating sort use the primary source alone.
 */
export function effectiveRatingSources(
  rating: number | undefined,
  externalRatings: ExternalRatings | undefined,
  sources: RatingSource[],
  tmdb?: TmdbFallbackInfo,
): RatingSource[] {
  // No sources selected ("Hide all") means no ratings at all, not a TMDB fallback.
  if (sources.length === 0) return [];
  const withValue = sources.filter((s) => hasRatingValue(s, rating, externalRatings));
  if (withValue.length > 0) return withValue;
  return hasRatingValue('tmdb', rating, externalRatings) && tmdbFallbackAllowed(tmdb)
    ? ['tmdb']
    : [];
}

/**
 * The source the server's minimum-rating filter and rating sort use for this user (titles
 * without a score from it are filtered out or sort last; no TMDB fallback). Labels the min-rating options.
 */
export function primaryRatingSource(
  enabled: RatingSource[],
  available: RatingSource[],
): RatingSource {
  return activeRatingSources(enabled, available)[0] ?? 'tmdb';
}

/** Minimum-rating choices, worded in the source's own scale (`value` is always 0–10). */
export function minRatingOptions(source: RatingSource): { value: string; label: string }[] {
  return [7, 8, 9].map((n) => {
    const label =
      source === 'rt_critic'
        ? `RT ${n * 10}%+`
        : source === 'rt_audience'
          ? `Audience ${n * 10}%+`
          : source === 'metacritic'
            ? `Metacritic ${n * 10}+`
            : `${source === 'imdb' ? 'IMDb' : 'TMDB'} ${n}.0+`;
    return { value: String(n), label };
  });
}

export function useAvailableRatingSources(): RatingSource[] {
  return useContext(RatingSourcesContext).available;
}
