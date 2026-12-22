import { useRef } from 'react';
import { Layers, Sparkles } from 'lucide-react';
import { CARD_TITLE, POSTER_PILL, PosterCaption, WALL_TITLE, WatchedBadge } from './MediaCard';
import { formatResolution, type PosterBadge, type SeriesSummary } from '../lib/api';
import { formatHDRLabel } from '../lib/hdr';
import { usePosterBadges } from '../lib/posterBadges';
import { newEpisodesCaption, seriesCaption } from '../lib/posterCaption';
import { artworkThumbUrl, prefetchSeriesDetail, scheduleHoverPrefetch } from '../lib/prefetch';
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
  /** Library wall: the pointer or keyboard focus rested on this card (shows it in the preview). */
  onPreview?: (series: SeriesSummary) => void;
  /** Library wall: this card is the one in the preview. */
  selected?: boolean;
  /** Library wall: the title may take two lines. */
  wall?: boolean;
}

export function SeriesCard({ series, posterBadges, newEpisodeCount, watched, onSelect, onPreview, selected, wall }: Props) {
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
  const meta = newEpisodeCount ? newEpisodesCaption(newEpisodeCount) : seriesCaption(series);

  const cancelPrefetchRef = useRef<(() => void) | null>(null);
  const startPrefetch = () => {
    cancelPrefetchRef.current?.();
    cancelPrefetchRef.current = scheduleHoverPrefetch(
      () => void prefetchSeriesDetail(series.library_id, series.title),
      90,
    );
  };
  const stopPrefetch = () => {
    cancelPrefetchRef.current?.();
    cancelPrefetchRef.current = null;
  };

  return (
    <AppLink
      href={seriesPath(series.library_id, series.title)}
      onNavigate={() => {
        stopPrefetch();
        onSelect(series);
      }}
      onPointerEnter={(e) => {
        if (e.pointerType !== 'mouse') return;
        onPreview?.(series);
        startPrefetch();
      }}
      onPointerLeave={stopPrefetch}
      onFocus={() => {
        onPreview?.(series);
        startPrefetch();
      }}
      onBlur={stopPrefetch}
      data-selected={selected || undefined}
      className="group block w-full min-w-0 text-left rounded-2xl focus-visible:outline-none cursor-pointer"
    >
      <div className="lune-poster">
        {series.poster_url ? (
          <FadeInImg
            src={artworkThumbUrl(series.poster_url, 360)}
            alt=""
            loading="lazy"
            decoding="async"
            className="w-full h-full object-cover"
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
              <span className={`${POSTER_PILL} inline-flex items-center gap-1`}>
                {isAnime ? <Sparkles className="w-2.5 h-2.5" /> : <Layers className="w-2.5 h-2.5" />}
                {series.season_count} {series.season_count === 1 ? 'Season' : 'Seasons'}
              </span>
            )}
            {resBadge && <span className={POSTER_PILL}>{resBadge}</span>}
            {hdrBadge && <span className={POSTER_PILL}>{hdrBadge}</span>}
            {showDual && <span className={`${POSTER_PILL} !text-[#64D2FF]`}>DUAL</span>}
            {showRating && (
              <PosterRatingBadge
                rating={series.rating}
                externalRatings={series.external_ratings}
                ratingVotes={series.rating_votes}
              />
            )}
          </div>
        )}

        {watched && <WatchedBadge />}
      </div>

      <div className="pt-2.5 px-0.5 min-w-0">
        <div className={wall ? WALL_TITLE : CARD_TITLE}>{series.title}</div>
        <PosterCaption meta={meta} tone={newEpisodeCount ? 'primary' : 'secondary'} />
      </div>
    </AppLink>
  );
}
