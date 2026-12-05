import { Star } from 'lucide-react';
import type { ExternalRatings, RatingSource } from '../lib/api';
import { useActiveRatingSources } from '../lib/ratingSources';

interface Props {
  /** TMDB community rating (0–10) stored directly on MediaItem / SeriesDetail. */
  rating?: number;
  externalRatings?: ExternalRatings;
  /** Optional explicit override of sources to display. */
  sources?: RatingSource[];
  className?: string;
}

export function hasVisibleRating(
  rating: number | undefined,
  externalRatings: ExternalRatings | undefined,
  sources: RatingSource[],
): boolean {
  for (const src of sources) {
    if (src === 'imdb' && externalRatings?.imdb && externalRatings.imdb > 0) return true;
    if (src === 'rt_critic' && externalRatings?.rt_critic != null && externalRatings.rt_critic > 0) return true;
    if (src === 'rt_audience' && externalRatings?.rt_audience != null && externalRatings.rt_audience > 0) return true;
    if (src === 'metacritic' && externalRatings?.metacritic != null && externalRatings.metacritic > 0) return true;
    if (src === 'tmdb' && rating && rating > 0) return true;
  }
  return false;
}

/**
 * The one score a poster badge shows: the first active source this title has a value for.
 * Renders nothing when it has none.
 */
export function PosterRatingBadge({ rating, externalRatings }: Omit<Props, 'sources' | 'className'>) {
  const active = useActiveRatingSources();
  const source = active.find((s) => hasVisibleRating(rating, externalRatings, [s]));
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
            : rating?.toFixed(1);
  return (
    <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-black/60 backdrop-blur-md border border-white/15 tabular-nums text-[10px] font-semibold tracking-wide text-white">
      {source === 'tmdb' && <Star className="w-2.5 h-2.5 fill-current" />}
      {label}
    </span>
  );
}

/**
 * Compact, cinema-first rating pills for the Home Hero banner and Item/Series detail pages.
 * Renders only sources that are available on the server, enabled by the user, and present on the title.
 */
export function RatingBadges({ rating, externalRatings, sources, className = '' }: Props) {
  const active = useActiveRatingSources();
  const list = sources ?? active;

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
          <span className="inline-flex items-center gap-1 text-warning font-medium tabular-nums" title={`TMDB ${rating.toFixed(1)}`}>
            ★ {rating.toFixed(1)}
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
