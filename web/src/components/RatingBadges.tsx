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

/** Neutral label chip (RT, MC, Audience); IMDb and TMDB use their brand chips below. */
function SourceMark({ label, onPoster = false }: { label: string; onPoster?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex items-center h-4 px-1 rounded-[5px] text-[10px] font-bold tracking-[0.02em] leading-none ${
        onPoster ? 'bg-white/20 text-white' : 'bg-tone/[0.14] text-ink/90'
      }`}
    >
      {label}
    </span>
  );
}

const BRAND_CHIP =
  'inline-flex items-center h-4 px-1 rounded-[5px] text-[10px] font-extrabold tracking-[0.02em] leading-none';

/** The yellow IMDb logo chip. */
function ImdbMark() {
  return (
    <span aria-hidden="true" className={`${BRAND_CHIP} bg-imdb text-on-imdb`}>
      IMDb
    </span>
  );
}

/** The TMDB logo chip (TMDB's green-to-blue gradient). */
function TmdbMark() {
  return (
    <span
      aria-hidden="true"
      className={`${BRAND_CHIP} bg-linear-to-r from-tmdb-from to-tmdb-to text-on-tmdb`}
    >
      TMDB
    </span>
  );
}

/** Tint for a source's inline glyph (poster caption star); empty for sources without a brand colour. */
export function sourceStarClass(source: RatingSource): string {
  return source === 'imdb' ? 'text-(--rating-imdb-star)' : source === 'tmdb' ? 'text-(--rating-tmdb-star)' : '';
}

/** Colour only where it carries meaning: Metacritic's green / yellow / red bands. */
function metacriticDot(score: number) {
  return score >= 61 ? 'bg-[#66CC33]' : score >= 40 ? 'bg-[#FFCC33]' : 'bg-[#FF453A]';
}

/**
 * The first active source's score as short text ("7.9", "92%"), or its TMDB fallback; null when the
 * title has neither. Used in poster captions on the library wall.
 */
export function usePrimaryScore(
  rating: number | undefined,
  externalRatings: ExternalRatings | undefined,
  opts: { votes?: number; episode?: boolean } = {},
): { source: RatingSource; label: string; value: string } | null {
  const active = useActiveRatingSources();
  const source = effectiveRatingSources(rating, externalRatings, active, opts)[0];
  if (!source) return null;
  const ext = externalRatings;
  switch (source) {
    case 'imdb':
      return ext?.imdb ? { source, label: 'IMDb', value: ext.imdb.toFixed(1) } : null;
    case 'rt_critic':
      return ext?.rt_critic ? { source, label: 'Rotten Tomatoes', value: `${ext.rt_critic}%` } : null;
    case 'rt_audience':
      return ext?.rt_audience ? { source, label: 'Audience', value: `${ext.rt_audience}%` } : null;
    case 'metacritic':
      return ext?.metacritic ? { source, label: 'Metacritic', value: String(ext.metacritic) } : null;
    default:
      return rating ? { source, label: 'TMDB', value: rating.toFixed(1) } : null;
  }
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
  // Same logo marks as the inline badges, on the frosted backing the other poster pills use (and
  // the same height, so it lines up with them).
  let mark: React.ReactNode;
  let value: string;
  let title: string;
  if (source === 'imdb') {
    mark = <ImdbMark />;
    value = ext?.imdb?.toFixed(1) ?? '';
    title = `IMDb ${value}`;
  } else if (source === 'rt_critic') {
    const score = ext?.rt_critic ?? 0;
    mark = (
      <>
        <SourceMark label="RT" onPoster />
        <span aria-hidden="true" className={`w-1.5 h-1.5 rounded-full ${score >= 60 ? 'bg-[#FA320A]' : 'bg-[#6CC24A]'}`} />
      </>
    );
    value = `${score}%`;
    title = `Rotten Tomatoes Critics: ${value}`;
  } else if (source === 'rt_audience') {
    const score = ext?.rt_audience ?? 0;
    mark = <SourceMark label="Audience" onPoster />;
    value = `${score}%`;
    title = `Rotten Tomatoes Audience: ${value}`;
  } else if (source === 'metacritic') {
    const score = ext?.metacritic ?? 0;
    mark = (
      <>
        <SourceMark label="MC" onPoster />
        <span aria-hidden="true" className={`w-1.5 h-1.5 rounded-full ${metacriticDot(score)}`} />
      </>
    );
    value = String(score);
    title = `Metacritic: ${value}`;
  } else {
    mark = <TmdbMark />;
    value = rating?.toFixed(1) ?? '';
    title = `TMDB ${value}`;
  }
  return (
    <span
      title={title}
      className="inline-flex items-center gap-1 pl-0.5 pr-1.5 py-0.5 rounded-md bg-black/60 backdrop-blur-md border border-white/15 tabular-nums text-[11px] font-semibold text-white"
    >
      {mark}
      <span>{value}</span>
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
            <ImdbMark />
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
            <SourceMark label="RT" />
            <span
              aria-hidden="true"
              className={`w-1.5 h-1.5 rounded-full ${fresh ? 'bg-[#FA320A]' : 'bg-[#6CC24A]'}`}
            />
            <span className="font-semibold">{externalRatings.rt_critic}%</span>
          </span>
        ),
      });
    } else if (src === 'rt_audience' && externalRatings?.rt_audience != null && externalRatings.rt_audience > 0) {
      items.push({
        key: 'rt_audience',
        node: (
          <span
            className="inline-flex items-center gap-1 text-ink tabular-nums"
            title={`Rotten Tomatoes Audience: ${externalRatings.rt_audience}%`}
          >
            <SourceMark label="Audience" />
            <span className="font-semibold">{externalRatings.rt_audience}%</span>
          </span>
        ),
      });
    } else if (src === 'metacritic' && externalRatings?.metacritic != null && externalRatings.metacritic > 0) {
      const score = externalRatings.metacritic;
      items.push({
        key: 'metacritic',
        node: (
          <span className="inline-flex items-center gap-1 text-ink tabular-nums" title={`Metacritic: ${score}`}>
            <SourceMark label="MC" />
            <span aria-hidden="true" className={`w-1.5 h-1.5 rounded-full ${metacriticDot(score)}`} />
            <span className="font-semibold">{score}</span>
          </span>
        ),
      });
    } else if (src === 'tmdb' && rating && rating > 0) {
      items.push({
        key: 'tmdb',
        node: (
          <span className="inline-flex items-center gap-1.5 text-ink tabular-nums" title={`TMDB ${rating.toFixed(1)}`}>
            <TmdbMark />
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
