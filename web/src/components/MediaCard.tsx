import type { MouseEvent } from 'react';
import { Check, Star, X } from 'lucide-react';
import {
  formatDuration,
  formatResolution,
  formatTimeLeft,
  type MediaItemSummary,
  type PlaybackProgress,
  type PosterBadge,
  type RatingSource,
} from '../lib/api';
import { formatHDRLabel } from '../lib/hdr';
import { usePosterBadges } from '../lib/posterBadges';
import { isEpisodeItem, useActiveRatingSources } from '../lib/ratingSources';
import {
  hasVisibleRating,
  PosterRatingBadge,
  sourceStarClass,
  usePrimaryScore,
} from './RatingBadges';
import { AppLink, itemPath } from './AppLink';
import { LuneMark } from './LuneMark';
import { FadeInImg } from './FadeInImg';

interface Props {
  item: MediaItemSummary;
  progress?: PlaybackProgress;
  posterBadges?: PosterBadge[];
  watched?: boolean;
  onSelect: (item: MediaItemSummary) => void;
  onRemove?: (item: MediaItemSummary) => void;
  removeLabel?: string;
  /** Library wall: the pointer or keyboard focus rested on this card (shows it in the preview). */
  onPreview?: (item: MediaItemSummary) => void;
  /** Library wall: this card is the one in the preview. */
  selected?: boolean;
  /** What follows the year under the poster: the score (default) or the runtime. */
  caption?: 'runtime' | 'rating';
}

export function MediaCard({
  item,
  progress,
  posterBadges,
  watched,
  onSelect,
  onRemove,
  removeLabel = 'Remove',
  onPreview,
  selected,
  caption = 'rating',
}: Props) {
  const badges = usePosterBadges(posterBadges);
  // Continue Watching shows the time left rather than the full runtime.
  const totalMS = progress && progress.duration_ms > 0 ? progress.duration_ms : item.duration_ms;
  const remainingMS =
    progress && progress.position_ms > 0 && !progress.completed
      ? Math.max(0, totalMS - progress.position_ms)
      : 0;
  const timeLabel =
    remainingMS > 0
      ? formatTimeLeft(remainingMS)
      : item.duration_ms > 0
        ? formatDuration(item.duration_ms)
        : '';
  const resBadge = badges.has('resolution')
    ? formatResolution(item.video_width, item.video_height)
    : '';
  const hdrBadge =
    badges.has('hdr') ? formatHDRLabel(item.video_hdr) : '';
  const showDual = badges.has('dual_audio') && Boolean(item.dual_audio);
  const activeSources = useActiveRatingSources();
  const showRating =
    badges.has('rating') && hasVisibleRating(item.rating, item.external_ratings, activeSources, {
      votes: item.rating_votes,
      episode: isEpisodeItem(item),
    });
  const hasBadges = Boolean(resBadge || hdrBadge || showDual || (showRating && caption !== 'rating'));
  const score = usePrimaryScore(item.rating, item.external_ratings, {
    votes: item.rating_votes,
    episode: isEpisodeItem(item),
  });

  // "S01E05 · Title"; just the code when the title is only a placeholder copy of it.
  const code =
    item.series_title && item.season_number != null && item.episode_number != null
      ? `S${String(item.season_number).padStart(2, '0')}E${String(item.episode_number).padStart(2, '0')}`
      : '';
  const episodeLine = code
    ? item.title && item.title.toUpperCase() !== code
      ? `${code} · ${item.title}`
      : code
    : '';

  const meta = [
    episodeLine ||
      [
        item.year ?? item.container?.toUpperCase() ?? 'Media',
        item.version_count && item.version_count > 1 ? `${item.version_count} versions` : null,
      ]
        .filter(Boolean)
        .join(' · '),
    caption === 'runtime' ? timeLabel || null : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const pct =
    progress && progress.duration_ms > 0
      ? Math.min(100, Math.round((progress.position_ms / progress.duration_ms) * 100))
      : 0;

  return (
    <div
      className="relative group/card w-full min-w-0"
      onPointerEnter={onPreview ? (e) => e.pointerType === 'mouse' && onPreview(item) : undefined}
      onFocus={onPreview ? () => onPreview(item) : undefined}
    >
      <AppLink
        href={itemPath(item.id)}
        onNavigate={() => onSelect(item)}
        data-selected={selected || undefined}
        className="group block w-full text-left rounded-2xl focus-visible:outline-none cursor-pointer"
      >
        <div className="lune-poster">
          {item.poster_url ? (
            <FadeInImg
              src={item.poster_url}
              alt=""
              loading="lazy"
              decoding="async"
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="w-full h-full flex flex-col items-center justify-center p-5 text-center relative">
              <LuneMark alt="" className="w-10 h-10 opacity-30 mb-3" />
              <span className="text-xs font-medium text-ink-secondary line-clamp-3">{item.title}</span>
            </div>
          )}

          {/* Configurable poster metadata pills (default: none) */}
          {hasBadges && (
            <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5 flex-wrap pr-8">
              {resBadge && <span className={POSTER_PILL}>{resBadge}</span>}
              {hdrBadge && <span className={POSTER_PILL}>{hdrBadge}</span>}
              {showDual && <span className={`${POSTER_PILL} !text-[#64D2FF]`}>DUAL</span>}
              {showRating && caption !== 'rating' && (
                <PosterRatingBadge
                  rating={item.rating}
                  externalRatings={item.external_ratings}
                  ratingVotes={item.rating_votes}
                  episode={isEpisodeItem(item)}
                />
              )}
            </div>
          )}

          {watched && !onRemove && <WatchedBadge />}

          {pct > 0 && (
            <div className="absolute left-2.5 right-2.5 bottom-2.5 h-1 rounded-full bg-white/30 overflow-hidden">
              <div className="h-full rounded-full bg-white" style={{ width: `${pct}%` }} />
            </div>
          )}
        </div>

        <div className="pt-2.5 px-0.5 min-w-0">
          <div className="text-[13.5px] font-semibold tracking-[-0.01em] text-ink truncate">
            {item.series_title ? item.series_title : item.title}
          </div>
          <PosterCaption meta={meta} score={caption === 'rating' ? score : null} />
        </div>
      </AppLink>

      {onRemove && (
        <button
          type="button"
          title={removeLabel}
          aria-label={removeLabel}
          onClick={(e) => {
            e.stopPropagation();
            onRemove(item);
          }}
          className="absolute top-2.5 right-2.5 z-10 w-7 h-7 rounded-full bg-black/65 hover:bg-danger text-white/85 hover:text-white border border-white/20 hover:border-danger backdrop-blur-md flex items-center justify-center opacity-100 sm:opacity-0 sm:group-hover/card:opacity-100 sm:focus-visible:opacity-100 transition-all duration-150 cursor-pointer shadow-md"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );
}

/** Small dark pill on a poster (resolution, HDR, dual audio). */
export const POSTER_PILL =
  'px-1.5 py-0.5 rounded-md bg-black/60 backdrop-blur-md border border-white/15 tabular-nums text-[10px] font-semibold tracking-wide text-white';

export function WatchedBadge() {
  return (
    <span
      title="Watched"
      aria-label="Watched"
      className="absolute top-2.5 right-2.5 w-6 h-6 rounded-full bg-black/55 backdrop-blur-md border border-white/20 text-white flex items-center justify-center"
    >
      <Check className="w-3.5 h-3.5" strokeWidth={2.75} aria-hidden="true" />
    </span>
  );
}

/** Single-line poster card caption with an optional rating pinned to the right edge. */
export function PosterCaption({
  meta,
  score,
  tone = 'secondary',
}: {
  meta: string;
  score?: { label: string; value: string } | null;
  tone?: 'primary' | 'secondary';
}) {
  const syncTooltip = (e: MouseEvent<HTMLSpanElement>) => {
    const el = e.currentTarget;
    if (el.scrollWidth > el.clientWidth) {
      el.title = meta;
    } else {
      el.removeAttribute('title');
    }
  };
  const clearTooltip = (e: MouseEvent<HTMLSpanElement>) => {
    e.currentTarget.removeAttribute('title');
  };

  return (
    <div
      className={`mt-0.5 flex items-baseline justify-between gap-2 min-w-0 min-h-4 text-xs tabular-nums ${
        tone === 'primary' ? 'text-ink' : 'text-ink-secondary'
      }`}
    >
      <span
        className="min-w-0 truncate"
        onMouseEnter={syncTooltip}
        onMouseLeave={clearTooltip}
      >
        {meta}
      </span>
      {score && <CaptionScore {...score} />}
    </div>
  );
}

/** "★ 7.9" pinned to the right edge of a poster card caption; the source is exposed to screen readers. */
export function CaptionScore({
  source,
  label,
  value,
}: {
  source?: RatingSource;
  label: string;
  value: string;
}) {
  return (
    <span className="relative shrink-0 whitespace-nowrap">
      <span className="sr-only">
        {', rated '}
        {label} {value}
      </span>
      <span aria-hidden="true">
        <Star
          className={`inline w-3 h-3 -mt-0.5 mr-0.5 fill-current ${source ? sourceStarClass(source) : ''}`}
        />
        {value}
      </span>
    </span>
  );
}
