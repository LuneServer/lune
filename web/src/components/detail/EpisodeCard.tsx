import { useState, type MouseEvent } from 'react';
import { Check, Play } from 'lucide-react';
import { formatTimeLeft, type MediaItemSummary, type PlaybackProgress } from '../../lib/api';
import { artworkSrcSet, artworkThumbUrl } from '../../lib/artworkUrl';
import { LuneMark } from '../LuneMark';

/**
 * An episode on the title pages' Episodes tab: a 16:9 card, or on phones a compact row with a small
 * picture, so a season fits on the screen. The picture plays the episode; the text opens its page.
 * Watched episodes dim with a check, the next one carries a tag. Without a still the picture shows
 * the episode's number.
 */
export function EpisodeCard({
  ep,
  progress,
  tag,
  current = false,
  onPlay,
  onOpen,
  onToggleWatched,
  toggling = false,
  error,
  showOverview = true,
}: {
  ep: MediaItemSummary;
  progress?: PlaybackProgress;
  tag?: string;
  /** The episode whose page this is: the card is framed and its text doesn't navigate. */
  current?: boolean;
  onPlay: () => void;
  onOpen: () => void;
  onToggleWatched?: () => void;
  toggling?: boolean;
  /** Why marking it watched didn't work. */
  error?: string;
  showOverview?: boolean;
}) {
  const [failedStill, setFailedStill] = useState('');
  const still = ep.backdrop_url && failedStill !== ep.backdrop_url ? ep.backdrop_url : undefined;
  const watched = Boolean(progress?.completed);
  const pct =
    progress && !watched && progress.duration_ms > 0
      ? Math.min(100, Math.round((progress.position_ms / progress.duration_ms) * 100))
      : 0;
  const number = ep.episode_number ?? ep.absolute_episode_number;
  const label = ep.episode_number != null ? `${ep.episode_number} · ${ep.title}` : ep.title;
  const runtime = ep.duration_ms >= 60_000 ? `${Math.round(ep.duration_ms / 60_000)}m` : '';
  const left = pct > 0 && progress ? formatTimeLeft(Math.max(0, progress.duration_ms - progress.position_ms)) : '';
  const meta = [
    runtime,
    watched ? 'Watched' : left,
    ep.absolute_episode_number != null && ep.absolute_episode_number !== ep.episode_number ? `#${ep.absolute_episode_number}` : '',
  ].filter(Boolean);

  // A row already says how much is left, so "Continue" would only repeat it.
  const rowTag = left && tag === 'Continue' ? undefined : tag;

  const text = (
    <>
      <span
        className={`block text-[15px] font-semibold max-sm:leading-snug max-sm:line-clamp-2 sm:truncate ${watched ? 'text-ink-secondary' : 'text-ink'} group-hover:underline underline-offset-4 decoration-1`}
      >
        {label}
      </span>
      {(meta.length > 0 || rowTag) && (
        <span className="block mt-0.5 text-[13px] tabular-nums text-ink-secondary sm:text-ink-muted">
          {meta.join(' · ')}
          {/* Cards show the tag on the picture, which is too small for it in a row. */}
          {rowTag && <span className="sm:hidden">{`${meta.length > 0 ? ' · ' : ''}${rowTag}`}</span>}
        </span>
      )}
      {showOverview && ep.overview && <EpisodeOverview text={ep.overview} />}
    </>
  );

  return (
    <div
      className={`group relative min-w-0 max-sm:flex max-sm:flex-wrap max-sm:items-center max-sm:gap-3.5 max-sm:p-2.5 max-sm:rounded-[18px] ${
        tag ? 'max-sm:bg-tone/[0.08]' : ''
      }`}
    >
      <button
        type="button"
        onClick={onPlay}
        aria-label={`Play ${label}`}
        className={`relative block w-full max-sm:w-[124px] max-sm:shrink-0 aspect-video rounded-xl sm:rounded-[20px] overflow-hidden bg-tone/[0.06] sm:shadow-[0_18px_36px_-16px_rgba(0,0,0,0.55)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/60 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas ${
          current ? 'sm:ring-2 sm:ring-ink/70 sm:ring-offset-2 sm:ring-offset-canvas' : ''
        }`}
      >
        {still ? (
          <img
            src={artworkThumbUrl(still, 720)}
            srcSet={artworkSrcSet(still, [360, 720])}
            sizes="(max-width: 639px) 124px, 340px"
            alt=""
            onError={() => setFailedStill(still)}
            loading="lazy"
            decoding="async"
            className={`w-full h-full object-cover transition-[transform,opacity] duration-300 group-hover:scale-[1.03] motion-reduce:transition-none motion-reduce:group-hover:scale-100 ${
              watched ? 'opacity-55' : ''
            }`}
          />
        ) : (
          <span
            aria-hidden="true"
            className={`w-full h-full grid place-items-center rounded-[inherit] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--lune-tone)_9%,transparent)] text-2xl sm:text-[44px] font-bold tracking-[-0.04em] tabular-nums ${
              watched ? 'text-ink/40' : 'text-ink/70'
            }`}
          >
            {number ?? <LuneMark alt="" className="w-9 h-9 opacity-30" />}
          </span>
        )}
        <span data-theme="dark" className="absolute inset-0 text-ink">
          {tag && (
            <span className="max-sm:hidden lune-glass absolute left-3 top-3 px-2.5 py-1 rounded-full text-xs font-semibold">{tag}</span>
          )}
          <span
            aria-hidden="true"
            className="max-sm:hidden absolute inset-0 m-auto w-12 h-12 rounded-full bg-white text-[#0c0d12] grid place-items-center opacity-0 scale-90 group-hover:opacity-100 group-hover:scale-100 group-focus-within:opacity-100 group-focus-within:scale-100 transition-[opacity,transform] duration-200 motion-reduce:transition-none shadow-[0_8px_24px_-6px_rgba(0,0,0,0.5)]"
          >
            <Play className="w-5 h-5 fill-current ml-0.5" />
          </span>
        </span>
        {pct > 0 && (
          // White over a picture; the page's own ink over a number tile, which is pale in light.
          <span
            data-theme={still ? 'dark' : undefined}
            className="absolute left-2 right-2 bottom-1.5 sm:left-3.5 sm:right-3.5 sm:bottom-3 h-[3px] sm:h-1 rounded-full bg-tone/30 overflow-hidden"
          >
            <span className="block h-full rounded-full bg-tone" style={{ width: `${pct}%` }} />
          </span>
        )}
      </button>

      {current ? (
        <div aria-current="page" className="sm:mt-3 min-w-0 max-sm:flex-1">
          {text}
        </div>
      ) : (
        <button
          type="button"
          onClick={onOpen}
          className="sm:mt-3 block w-full min-w-0 max-sm:flex-1 max-sm:py-2 text-left rounded-lg cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50"
        >
          {text}
        </button>
      )}

      {onToggleWatched ? (
        <button
          type="button"
          // Not `disabled`: that would drop keyboard focus while the mark saves.
          onClick={() => {
            if (!toggling) onToggleWatched();
          }}
          aria-disabled={toggling || undefined}
          aria-label={watched ? `Mark ${label} unwatched` : `Mark ${label} watched`}
          title={watched ? 'Mark unwatched' : 'Mark watched'}
          className={`group/mark grid place-items-center shrink-0 w-11 h-11 max-sm:-mr-1.5 sm:absolute sm:right-3 sm:top-3 sm:w-8 sm:h-8 rounded-full transition-opacity cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/60 sm:focus-visible:ring-white/70 aria-disabled:opacity-50 ${
            watched ? '' : 'sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100 sm:[@media(hover:none)]:opacity-100'
          }`}
        >
          <WatchedMark watched={watched} />
        </button>
      ) : (
        watched && (
          <span
            title="Watched"
            // Over the picture's corner from `sm` up, where clicks belong to Play.
            className="grid place-items-center shrink-0 w-11 h-11 max-sm:-mr-1.5 sm:pointer-events-none sm:absolute sm:right-3 sm:top-3 sm:w-8 sm:h-8"
          >
            <WatchedMark watched />
            <span className="sr-only">Watched</span>
          </span>
        )
      )}

      {error && (
        <p role="alert" className="max-sm:basis-full sm:mt-1.5 text-[13px] font-medium text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** On a card, a check in glass over the picture. In a phone row, a plain check, or an empty ring still to tick. */
function WatchedMark({ watched }: { watched: boolean }) {
  return (
    <>
      <span
        data-theme="dark"
        aria-hidden="true"
        className="max-sm:hidden lune-glass w-8 h-8 grid place-items-center rounded-full text-ink group-hover/mark:bg-white/20"
      >
        <Check className="w-4 h-4" strokeWidth={watched ? 3 : 2} />
      </span>
      {watched ? (
        <Check className="sm:hidden w-[18px] h-[18px] text-ink" strokeWidth={2.5} aria-hidden="true" />
      ) : (
        <span aria-hidden="true" className="sm:hidden w-5 h-5 rounded-full border-[1.5px] border-ink-muted" />
      )}
    </>
  );
}

/** Three-line clamped episode description with a native tooltip only when truncated. */
function EpisodeOverview({ text }: { text: string }) {
  const syncTooltip = (e: MouseEvent<HTMLSpanElement>) => {
    const el = e.currentTarget;
    if (el.scrollHeight > el.clientHeight) {
      el.title = text;
    } else {
      el.removeAttribute('title');
    }
  };
  const clearTooltip = (e: MouseEvent<HTMLSpanElement>) => {
    e.currentTarget.removeAttribute('title');
  };

  return (
    <span
      className="max-sm:hidden mt-1.5 text-[13px] leading-relaxed text-ink-secondary line-clamp-3"
      onMouseEnter={syncTooltip}
      onMouseLeave={clearTooltip}
    >
      {text}
    </span>
  );
}

/** Grid the Episodes tab lays its cards in: about four across at 1440, one row per episode on phones. */
export const EPISODE_GRID =
  'grid sm:gap-x-5 sm:gap-y-7 max-sm:-mx-2.5 max-sm:-mt-2.5 sm:grid-cols-[repeat(auto-fill,minmax(min(100%,240px),1fr))]';

/** Stand-in for an `EpisodeCard` while the season loads. */
export function EpisodeCardSkeleton() {
  return (
    <div className="max-sm:flex max-sm:items-center max-sm:gap-3.5 max-sm:p-2.5">
      <div className="aspect-video max-sm:w-[124px] shrink-0 rounded-xl sm:rounded-[20px] bg-tone/[0.06] animate-pulse" />
      <div className="sm:mt-3 h-4 w-2/3 max-sm:w-32 rounded-full bg-tone/[0.06] animate-pulse" />
    </div>
  );
}
