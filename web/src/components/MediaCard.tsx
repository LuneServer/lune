import { useRef, type MouseEvent } from 'react';
import { Check, X } from 'lucide-react';
import {
  formatResolution,
  type MediaItemSummary,
  type PlaybackProgress,
  type PosterBadge,
} from '../lib/api';
import { itemCaption } from '../lib/posterCaption';
import { formatHDRLabel } from '../lib/hdr';
import { usePosterBadges } from '../lib/posterBadges';
import { artworkThumbUrl, prefetchItemDetail, scheduleHoverPrefetch } from '../lib/prefetch';
import { isEpisodeItem, useActiveRatingSources } from '../lib/ratingSources';
import { hasVisibleRating, PosterRatingBadge } from './RatingBadges';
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
  /** Library wall: the title may take two lines. */
  wall?: boolean;
  /** Recently Added: an episode reads "S01E05 · Title" under its poster. */
  recent?: boolean;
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
  wall,
  recent,
}: Props) {
  const badges = usePosterBadges(posterBadges);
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
  const hasBadges = Boolean(resBadge || hdrBadge || showDual || showRating);
  const meta = itemCaption(item, recent);

  const pct =
    progress && progress.duration_ms > 0
      ? Math.min(100, Math.round((progress.position_ms / progress.duration_ms) * 100))
      : 0;

  const cancelPrefetchRef = useRef<(() => void) | null>(null);
  const startPrefetch = () => {
    cancelPrefetchRef.current?.();
    cancelPrefetchRef.current = scheduleHoverPrefetch(() => void prefetchItemDetail(item.id), 90);
  };
  const stopPrefetch = () => {
    cancelPrefetchRef.current?.();
    cancelPrefetchRef.current = null;
  };

  return (
    <div
      className="relative group/card w-full min-w-0"
      onPointerEnter={(e) => {
        if (e.pointerType !== 'mouse') return;
        onPreview?.(item);
        startPrefetch();
      }}
      onPointerLeave={stopPrefetch}
      onFocus={() => {
        onPreview?.(item);
        startPrefetch();
      }}
      onBlur={stopPrefetch}
    >
      <AppLink
        href={itemPath(item.id)}
        onNavigate={() => {
          stopPrefetch();
          onSelect(item);
        }}
        data-selected={selected || undefined}
        className="group block w-full text-left rounded-2xl focus-visible:outline-none cursor-pointer"
      >
        <div className="lune-poster">
          {item.poster_url ? (
            <FadeInImg
              src={artworkThumbUrl(item.poster_url, 360)}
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
              {showRating && (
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
          <div className={wall ? WALL_TITLE : CARD_TITLE}>{item.series_title ? item.series_title : item.title}</div>
          <PosterCaption meta={meta} />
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
          className="lune-hit absolute top-2.5 right-2.5 z-10 w-7 h-7 rounded-full bg-black/65 hover:bg-danger text-white/85 hover:text-white border border-white/20 hover:border-danger backdrop-blur-md flex items-center justify-center opacity-100 sm:opacity-0 sm:group-hover/card:opacity-100 sm:focus-visible:opacity-100 transition-all duration-150 cursor-pointer shadow-md"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );
}

/** A card's title: one line, or up to two on the library wall. */
export const CARD_TITLE = 'text-[13.5px] font-semibold tracking-[-0.01em] text-ink truncate';
export const WALL_TITLE = 'text-sm leading-[1.3] font-semibold tracking-[-0.01em] text-ink line-clamp-2';

/** Small dark pill on a poster (resolution, HDR, dual audio). */
export const POSTER_PILL =
  'px-1.5 py-0.5 rounded-md bg-black/75 border border-white/15 tabular-nums text-[10px] font-semibold tracking-wide text-white';

export function WatchedBadge() {
  return (
    <span
      title="Watched"
      aria-label="Watched"
      className="absolute top-2.5 right-2.5 w-6 h-6 rounded-full bg-black/75 border border-white/20 text-white flex items-center justify-center"
    >
      <Check className="w-3.5 h-3.5" strokeWidth={2.75} aria-hidden="true" />
    </span>
  );
}

/** Single-line poster card caption; the full text shows as a tooltip when it is cut off. */
export function PosterCaption({
  meta,
  tone = 'secondary',
}: {
  meta: string;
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
      className={`mt-0.5 min-w-0 min-h-4 text-xs tabular-nums ${
        tone === 'primary' ? 'text-ink' : 'text-ink-secondary'
      }`}
    >
      <span className="block truncate" onMouseEnter={syncTooltip} onMouseLeave={clearTooltip}>
        {meta}
      </span>
    </div>
  );
}
