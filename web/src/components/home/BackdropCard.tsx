import { Check, Play, X } from 'lucide-react';
import { formatDuration, formatTimeLeft, type MediaItemSummary, type PlaybackProgress } from '../../lib/api';
import { artworkSrcSet, artworkThumbUrl } from '../../lib/artworkUrl';
import { AppLink, itemPath } from '../AppLink';
import { LuneMark } from '../LuneMark';
import { FadeInImg } from '../FadeInImg';

/** Width of a 16:9 card in a horizontal shelf. */
export const BACKDROP_CARD_CLASS = 'w-[248px] sm:w-[288px] lg:w-[320px] shrink-0 snap-start';

/** "S01E05", "E05" or "EP 05", the same codes as the Apple TV client (`LuneShellFormat.episodeCode`). */
export function episodeCode(item: Pick<MediaItemSummary, 'season_number' | 'episode_number' | 'absolute_episode_number'>): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  if (item.season_number != null && item.episode_number != null) {
    return `S${pad(item.season_number)}E${pad(item.episode_number)}`;
  }
  if (item.episode_number != null) return `E${pad(item.episode_number)}`;
  if (item.absolute_episode_number != null) return `EP ${pad(item.absolute_episode_number)}`;
  return '';
}

/** "42m left" while in progress, else the runtime; empty when neither is known. */
export function timeLabelFor(item: MediaItemSummary, progress?: PlaybackProgress): string {
  if (progress && progress.position_ms > 0 && !progress.completed) {
    const total = progress.duration_ms > 0 ? progress.duration_ms : item.duration_ms;
    if (total > progress.position_ms) return formatTimeLeft(total - progress.position_ms);
  }
  return item.duration_ms > 0 ? formatDuration(item.duration_ms) : '';
}

interface Props {
  item: MediaItemSummary;
  progress?: PlaybackProgress;
  /** Next Up entry (no saved progress): shows a "Next up" badge instead of the time. */
  isNextUp?: boolean;
  isWatched?: boolean;
  onSelect: (item: MediaItemSummary) => void;
  /** Hover or keyboard focus, used by Home to feature this card in the hero. */
  onFeature?: (item: MediaItemSummary) => void;
  onRemove?: (item: MediaItemSummary) => void;
  removeLabel?: string;
}

/**
 * 16:9 still card for Continue Watching and Next Up, the web twin of Apple TV's `LuneBackdropCard`:
 * episode still (or backdrop), inset white progress bar, a top-right time-left / "Next up" /
 * "Watched" badge, and the title with "S01E05 · Episode title" underneath.
 */
export function BackdropCard({
  item,
  progress,
  isNextUp = false,
  isWatched = false,
  onSelect,
  onFeature,
  onRemove,
  removeLabel = 'Remove',
}: Props) {
  const isEpisode = item.kind === 'episode';
  const title = isEpisode ? item.series_title || item.title : item.title;
  const timeLabel = timeLabelFor(item, progress);
  const code = isEpisode ? episodeCode(item) : '';
  // An episode whose title is only a placeholder copy of its code shows the code once.
  const sub = isEpisode
    ? item.title && item.title.toUpperCase() !== code
      ? item.title
      : ''
    : item.year
      ? String(item.year)
      : '';
  const subtitle = [code, sub].filter(Boolean).join(' · ');
  const art = item.backdrop_url || item.poster_url;

  const total = progress && progress.duration_ms > 0 ? progress.duration_ms : item.duration_ms;
  const fraction =
    progress && !progress.completed && progress.position_ms > 0 && total > 0
      ? Math.min(1, progress.position_ms / total)
      : 0;

  return (
    <div className="relative group/card w-full">
      <AppLink
        href={itemPath(item.id)}
        onNavigate={() => onSelect(item)}
        onMouseEnter={onFeature ? () => onFeature(item) : undefined}
        onFocus={onFeature ? () => onFeature(item) : undefined}
        className="group flex flex-col gap-2.5 text-left rounded-xl focus-visible:outline-none"
      >
        <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-elevated border border-tone/[0.08] transition-all duration-200 group-hover:-translate-y-0.5 group-hover:shadow-[0_10px_24px_-8px_rgba(0,0,0,0.35)] group-hover:border-tone/25 group-focus-visible:ring-2 group-focus-visible:ring-tone/60">
          {art ? (
            <FadeInImg
              src={artworkThumbUrl(art, 720)}
              srcSet={artworkSrcSet(art, [360, 720])}
              sizes="(max-width: 640px) 248px, (max-width: 1024px) 288px, 320px"
              alt=""
              loading="lazy"
              decoding="async"
              className="w-full h-full object-cover object-top group-hover:scale-[1.03] transition-transform duration-300"
            />
          ) : (
            <div className="w-full h-full grid place-items-center">
              <LuneMark alt="" className="w-10 h-10 opacity-30" />
            </div>
          )}

          {/* Play affordance on hover */}
          <div className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 transition-opacity grid place-items-center">
            <span className="w-11 h-11 rounded-full bg-white text-[#09090B] grid place-items-center shadow-lg">
              <Play className="w-5 h-5 fill-current ml-0.5" aria-hidden="true" />
            </span>
          </div>

          {/* Top-right badge: Next up, Watched, or time left */}
          <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5">
            {isWatched ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-black/65 border border-white/20 text-[11px] font-semibold text-white backdrop-blur-md">
                <Check className="w-3 h-3" strokeWidth={3} aria-hidden="true" />
                Watched
              </span>
            ) : isNextUp ? (
              <span className="px-2 py-0.5 rounded-full bg-black/65 border border-white/20 text-xs font-semibold text-white backdrop-blur-md">
                Next up
              </span>
            ) : timeLabel ? (
              <span className="px-2 py-0.5 rounded-md bg-black/65 border border-white/15 text-[11px] font-semibold tabular-nums text-white backdrop-blur-md">
                {timeLabel}
              </span>
            ) : null}
          </div>

          {/* Bottom scrim + inset capsule progress bar */}
          {fraction > 0 && (
            <>
              <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-1/3 bg-gradient-to-b from-transparent to-black/60" />
              <div
                role="progressbar"
                aria-label="Watched so far"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(fraction * 100)}
                className="absolute inset-x-3 bottom-2.5 h-1 rounded-full bg-white/30 overflow-hidden"
              >
                <div className="h-full rounded-full bg-white" style={{ width: `max(${fraction * 100}%, 6px)` }} />
              </div>
            </>
          )}
        </div>

        <div className="flex flex-col gap-0.5 px-0.5 min-w-0">
          <span className="text-sm font-semibold tracking-[-0.01em] text-ink truncate">{title}</span>
          {subtitle && <span className="text-[13px] text-ink-secondary tabular-nums truncate">{subtitle}</span>}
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
          className="absolute top-2.5 left-2.5 z-10 w-7 h-7 rounded-full bg-black/65 hover:bg-danger text-white/85 hover:text-white border border-white/20 hover:border-danger backdrop-blur-md grid place-items-center opacity-100 sm:opacity-0 sm:group-hover/card:opacity-100 sm:focus-visible:opacity-100 transition-all duration-150 cursor-pointer shadow-md"
        >
          <X className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
