import type { ExternalRatings, RatingSource } from '../lib/api';
import {
  effectiveRatingSources,
  useActiveRatingSources,
  type TmdbFallbackInfo,
} from '../lib/ratingSources';

interface Props {
  /** TMDB community rating (0–10) stored directly on MediaItem / SeriesDetail. */
  rating?: number;
  externalRatings?: ExternalRatings;
  /** TMDB vote count (`rating_votes`); gates the TMDB fallback. Undefined = unknown. */
  ratingVotes?: number;
  /** Episodes use the lower TMDB fallback vote threshold. */
  episode?: boolean;
  /** Optional explicit override of sources to display. */
  sources?: RatingSource[];
  className?: string;
}

/** True when the title has a score to show: a selected source's, else its TMDB fallback. */
export function hasVisibleRating(
  rating: number | undefined,
  externalRatings: ExternalRatings | undefined,
  sources: RatingSource[],
  tmdb?: TmdbFallbackInfo,
): boolean {
  return effectiveRatingSources(rating, externalRatings, sources, tmdb).length > 0;
}

/**
 * The one score a poster badge shows: the first active source this title has a value for,
 * else its TMDB score. Renders nothing when it has neither.
 */
export function PosterRatingBadge({
  rating,
  externalRatings,
  ratingVotes,
  episode,
}: Omit<Props, 'sources' | 'className'>) {
  const active = useActiveRatingSources();
  const source = effectiveRatingSources(rating, externalRatings, active, {
    votes: ratingVotes,
    episode,
  })[0];
  if (!source) return null;
  const ext = externalRatings;
  const label =
    source === 'imdb'
      ? `IMDb ${ext?.imdb?.toFixed(1)}`
      : source === 'rt_critic'
        ? `RT ${ext?.rt_critic}%`
        : source === 'rt_audience'
          ? `Aud ${ext?.rt_audience}%`
          : source === 'metacritic'
            ? `MC ${ext?.metacritic}`
            : `TMDB ${rating?.toFixed(1)}`;
  return (
    <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-black/60 backdrop-blur-md border border-white/15 tabular-nums text-[10px] font-semibold tracking-wide text-white">
      {label}
    </span>
  );
}

/**
 * Compact, cinema-first rating pills for the Home Hero banner and Item/Series detail pages.
 * Renders the selected sources (available on the server and enabled by the user) this title
 * has a value for; when it has none of them, its TMDB score instead.
 */
export function RatingBadges({
  rating,
  externalRatings,
  ratingVotes,
  episode,
  sources,
  className = '',
}: Props) {
  const active = useActiveRatingSources();
  const list = effectiveRatingSources(rating, externalRatings, sources ?? active, {
    votes: ratingVotes,
    episode,
  });

  const items: { key: RatingSource; node: React.ReactNode }[] = [];

  for (const src of list) {
    if (src === 'imdb' && externalRatings?.imdb && externalRatings.imdb > 0) {
      items.push({
        key: 'imdb',
        node: (
          <span
            className="inline-flex items-center gap-1.5 text-ink tabular-nums"
            title={
              externalRatings.imdb_votes
                ? `IMDb ${externalRatings.imdb.toFixed(1)} (${externalRatings.imdb_votes.toLocaleString()} votes)`
                : `IMDb ${externalRatings.imdb.toFixed(1)}`
            }
          >
            <span className="px-1 py-[1px] rounded-[4px] bg-[#F5C518] text-[#09090B] text-[10px] font-extrabold tracking-tight leading-none">
              IMDb
            </span>
            <span className="font-semibold">{externalRatings.imdb.toFixed(1)}</span>
          </span>
        ),
      });
    } else if (src === 'rt_critic' && externalRatings?.rt_critic != null && externalRatings.rt_critic > 0) {
      const fresh = externalRatings.rt_critic >= 60;
      items.push({
        key: 'rt_critic',
        node: (
          <span
            className="inline-flex items-center gap-1 text-ink tabular-nums"
            title={
              externalRatings.rt_critic_certified
                ? `Rotten Tomatoes Certified Fresh: ${externalRatings.rt_critic}%`
                : `Rotten Tomatoes Critics: ${externalRatings.rt_critic}%`
            }
          >
            <span
              aria-hidden="true"
              className={`w-2 h-2 rounded-full ${fresh ? 'bg-[#FA320A]' : 'bg-[#6CC24A]'}`}
            />
            <span className="text-[11px] font-medium text-ink-secondary">RT</span>
            <span className="font-semibold">{externalRatings.rt_critic}%</span>
          </span>
        ),
      });
    } else if (src === 'rt_audience' && externalRatings?.rt_audience != null && externalRatings.rt_audience > 0) {
      const positive = externalRatings.rt_audience >= 60;
      items.push({
        key: 'rt_audience',
        node: (
          <span
            className="inline-flex items-center gap-1 text-ink tabular-nums"
            title={`Rotten Tomatoes Audience: ${externalRatings.rt_audience}%`}
          >
            <span
              aria-hidden="true"
              className={`w-2 h-2 rounded-full ${positive ? 'bg-warning' : 'bg-ink-muted'}`}
            />
            <span className="text-[11px] font-medium text-ink-secondary">Audience</span>
            <span className="font-semibold">{externalRatings.rt_audience}%</span>
          </span>
        ),
      });
    } else if (src === 'metacritic' && externalRatings?.metacritic != null && externalRatings.metacritic > 0) {
      const score = externalRatings.metacritic;
      const bg =
        score >= 61 ? 'bg-[#66CC33] text-[#09090B]' : score >= 40 ? 'bg-[#FFCC33] text-[#09090B]' : 'bg-[#FF0000] text-white';
      items.push({
        key: 'metacritic',
        node: (
          <span className="inline-flex items-center gap-1 text-ink tabular-nums" title={`Metacritic: ${score}`}>
            <span className={`px-1 py-[1px] rounded-[4px] text-[10px] font-bold leading-none ${bg}`}>
              {score}
            </span>
            <span className="text-[11px] font-medium text-ink-secondary">MC</span>
          </span>
        ),
      });
    } else if (src === 'tmdb' && rating && rating > 0) {
      items.push({
        key: 'tmdb',
        node: (
          <span className="inline-flex items-center gap-1.5 text-ink tabular-nums" title={`TMDB ${rating.toFixed(1)}`}>
            <span className="px-1 py-[1px] rounded-[4px] bg-gradient-to-r from-[#90CEA1] to-[#01B4E4] text-[#0D253F] text-[10px] font-extrabold tracking-tight leading-none">
              TMDB
            </span>
            <span className="font-semibold">{rating.toFixed(1)}</span>
          </span>
        ),
      });
    }
  }

  if (items.length === 0) return null;

  return (
    <span className={`inline-flex flex-wrap items-center gap-x-2.5 gap-y-1 ${className}`}>
      {items.map((it) => (
        <span key={it.key} className="inline-flex items-center">
          {it.node}
        </span>
      ))}
    </span>
  );
}
