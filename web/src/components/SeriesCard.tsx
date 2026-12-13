import { Check, Layers, Sparkles } from 'lucide-react';
import { formatResolution, type PosterBadge, type SeriesSummary } from '../lib/api';
import { formatHDRLabel } from '../lib/hdr';
import { usePosterBadges } from '../lib/posterBadges';
import { useActiveRatingSources } from '../lib/ratingSources';
import { hasVisibleRating, PosterRatingBadge } from './RatingBadges';
import { AppLink, seriesPath } from './AppLink';
import { LuneMark } from './LuneMark';
import { FadeInImg } from './FadeInImg';

interface Props {
  series: SeriesSummary;
  posterBadges?: PosterBadge[];
  /** Recently Added: how many episodes arrived in the series' latest batch, shown instead of its episode count. */
  newEpisodeCount?: number;
  watched?: boolean;
  onSelect: (series: SeriesSummary) => void;
}

export function SeriesCard({ series, posterBadges, newEpisodeCount, watched, onSelect }: Props) {
  const isAnime = series.library_kind === 'anime';
  const badges = usePosterBadges(posterBadges);
  const showSeasons = badges.has('seasons');
  const resBadge = badges.has('resolution')
    ? formatResolution(series.video_width, series.video_height)
    : '';
  const hdrBadge =
    badges.has('hdr') ? formatHDRLabel(series.video_hdr) : '';
  const showDual = badges.has('dual_audio') && Boolean(series.dual_audio);
  const activeSources = useActiveRatingSources();
  const showRating =
    badges.has('rating') && hasVisibleRating(series.rating, series.external_ratings, activeSources, {
      votes: series.rating_votes,
    });
  const hasBadges = Boolean(showSeasons || resBadge || hdrBadge || showDual || showRating);

  return (
    <AppLink
      href={seriesPath(series.library_id, series.title)}
      onNavigate={() => onSelect(series)}
      className="group w-full text-left flex flex-col rounded-xl bg-surface border border-tone/[0.08] hover:border-tone/25 overflow-hidden transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[0_12px_24px_-8px_rgba(0,0,0,0.28)] cursor-pointer"
    >
      <div className="relative aspect-[2/3] w-full bg-elevated overflow-hidden">
        {series.poster_url ? (
          <FadeInImg
            src={series.poster_url}
            alt={series.title}
            loading="lazy"
            decoding="async"
            className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center p-5 text-center">
            <LuneMark alt="" className="w-10 h-10 opacity-30 mb-3" />
            <span className="text-xs font-medium text-ink-secondary line-clamp-3">{series.title}</span>
          </div>
        )}

        {hasBadges && (
          <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5 flex-wrap pr-8">
            {showSeasons && (
              <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-black/60 backdrop-blur-md border border-white/15 tabular-nums text-[10px] font-semibold tracking-wide text-white">
                {isAnime ? <Sparkles className="w-2.5 h-2.5" /> : <Layers className="w-2.5 h-2.5" />}
                {series.season_count} {series.season_count === 1 ? 'Season' : 'Seasons'}
              </div>
            )}
            {resBadge && (
              <span className="px-1.5 py-0.5 rounded bg-black/60 backdrop-blur-md border border-white/15 tabular-nums text-[10px] font-semibold tracking-wide text-white">
                {resBadge}
              </span>
            )}
            {hdrBadge && (
              <span className="px-1.5 py-0.5 rounded bg-black/60 backdrop-blur-md border border-white/25 tabular-nums text-[10px] font-semibold tracking-wide text-white">
                {hdrBadge}
              </span>
            )}
            {showDual && (
              <span className="px-1.5 py-0.5 rounded bg-black/60 backdrop-blur-md border border-[#64D2FF]/40 tabular-nums text-[10px] font-semibold tracking-wide text-[#64D2FF]">
                DUAL
              </span>
            )}
            {showRating && (
              <PosterRatingBadge
                rating={series.rating}
                externalRatings={series.external_ratings}
                ratingVotes={series.rating_votes}
              />
            )}
          </div>
        )}

        {watched && (
          <span
            title="Watched"
            aria-label="Watched"
            className="absolute top-2.5 right-2.5 w-6 h-6 rounded-full bg-black/65 backdrop-blur-md border border-white/20 text-white flex items-center justify-center shadow-sm"
          >
            <Check className="w-3.5 h-3.5" strokeWidth={2.75} aria-hidden="true" />
          </span>
        )}
      </div>

      <div className="p-3 flex flex-col gap-0.5">
        <div className="text-sm font-medium tracking-[-0.01em] text-ink truncate">{series.title}</div>
        <div className="flex items-center justify-between text-[11px] text-ink-secondary tabular-nums">
          {/* No year: the season count, not the library name, so the line still says something. */}
          <span>
            {series.year ??
              (series.season_count > 0
                ? `${series.season_count} ${series.season_count === 1 ? 'season' : 'seasons'}`
                : '')}
          </span>
          {newEpisodeCount ? (
            <span className="tabular-nums text-[10.5px] font-medium text-ink">
              {newEpisodeCount} new
            </span>
          ) : (
            <span className="tabular-nums text-[10.5px] text-ink-muted">
              {series.episode_count} {series.episode_count === 1 ? 'ep' : 'eps'}
            </span>
          )}
        </div>
      </div>
    </AppLink>
  );
}
