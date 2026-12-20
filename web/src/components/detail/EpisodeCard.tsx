import { useState, type MouseEvent } from 'react';
import { Check, Play } from 'lucide-react';
import { formatTimeLeft, type MediaItemSummary, type PlaybackProgress } from '../../lib/api';
import { artworkSrcSet, artworkThumbUrl } from '../../lib/artworkUrl';
import { LuneMark } from '../LuneMark';

/**
 * A 16:9 episode card for the title pages' Episodes tab. The picture plays the episode; the text
 * opens its page. Watched episodes dim with a check, the next one carries a glass tag.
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
  showOverview?: boolean;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const watched = Boolean(progress?.completed);
  const pct =
    progress && !watched && progress.duration_ms > 0
      ? Math.min(100, Math.round((progress.position_ms / progress.duration_ms) * 100))
      : 0;
  const label = ep.episode_number != null ? `${ep.episode_number} · ${ep.title}` : ep.title;
  const runtime = ep.duration_ms >= 60_000 ? `${Math.round(ep.duration_ms / 60_000)}m` : '';
  const left = pct > 0 && progress ? formatTimeLeft(Math.max(0, progress.duration_ms - progress.position_ms)) : '';
  const meta = [
    runtime,
    watched ? 'Watched' : left,
    ep.absolute_episode_number != null && ep.absolute_episode_number !== ep.episode_number ? `#${ep.absolute_episode_number}` : '',
  ].filter(Boolean);

  return (
    <div className="group relative min-w-0">
      <button
        type="button"
        onClick={onPlay}
        aria-label={`Play ${label}`}
        className={`relative block w-full aspect-video rounded-[20px] overflow-hidden bg-tone/[0.06] shadow-[0_18px_36px_-16px_rgba(0,0,0,0.55)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/60 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas ${
          current ? 'ring-2 ring-ink/70 ring-offset-2 ring-offset-canvas' : ''
        }`}
      >
        {ep.backdrop_url && !imgFailed ? (
          <img
            src={artworkThumbUrl(ep.backdrop_url, 720)}
            srcSet={artworkSrcSet(ep.backdrop_url, [360, 720])}
            sizes="(max-width: 640px) calc(100vw - 32px), 340px"
            alt=""
            onError={() => setImgFailed(true)}
            loading="lazy"
            decoding="async"
            className={`w-full h-full object-cover transition-[transform,opacity] duration-300 group-hover:scale-[1.03] motion-reduce:transition-none motion-reduce:group-hover:scale-100 ${
              watched ? 'opacity-55' : ''
            }`}
          />
        ) : (
          <span className="w-full h-full grid place-items-center">
            <LuneMark alt="" className="w-9 h-9 opacity-30" />
          </span>
        )}
        <span data-theme="dark" className="absolute inset-0 text-ink">
          {tag && (
            <span className="lune-glass absolute left-3 top-3 px-2.5 py-1 rounded-full text-xs font-semibold">{tag}</span>
          )}
          <span
            aria-hidden="true"
            className="absolute inset-0 m-auto w-12 h-12 rounded-full bg-white text-[#0c0d12] grid place-items-center opacity-0 scale-90 group-hover:opacity-100 group-hover:scale-100 group-focus-within:opacity-100 group-focus-within:scale-100 transition-[opacity,transform] duration-200 motion-reduce:transition-none shadow-[0_8px_24px_-6px_rgba(0,0,0,0.5)]"
          >
            <Play className="w-5 h-5 fill-current ml-0.5" />
          </span>
          {pct > 0 && (
            <span className="absolute left-3.5 right-3.5 bottom-3 h-1 rounded-full bg-white/30 overflow-hidden">
              <span className="block h-full rounded-full bg-white" style={{ width: `${pct}%` }} />
            </span>
          )}
        </span>
      </button>

      {(onToggleWatched || watched) && (
        <div data-theme="dark" className="absolute right-3 top-3 text-ink">
          {onToggleWatched ? (
            <button
              type="button"
              onClick={onToggleWatched}
              disabled={toggling}
              aria-pressed={watched}
              aria-label={watched ? `Mark ${label} unwatched` : `Mark ${label} watched`}
              title={watched ? 'Mark unwatched' : 'Mark watched'}
              className={`lune-glass w-8 h-8 grid place-items-center rounded-full transition-opacity cursor-pointer hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 disabled:opacity-50 ${
                watched ? '' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100'
              }`}
            >
              <Check className="w-4 h-4" strokeWidth={watched ? 3 : 2} aria-hidden="true" />
            </button>
          ) : (
            <span title="Watched" className="lune-glass w-8 h-8 grid place-items-center rounded-full">
              <Check className="w-4 h-4" strokeWidth={3} aria-label="Watched" />
            </span>
          )}
        </div>
      )}

      {current ? (
        <div aria-current="page" className="mt-3">
        <span className={`block text-[15px] font-semibold truncate ${watched ? 'text-ink-secondary' : 'text-ink'} group-hover:underline underline-offset-4 decoration-1`}>
          {label}
        </span>
        {meta.length > 0 && <span className="block mt-0.5 text-[13px] tabular-nums text-ink-muted">{meta.join(' · ')}</span>}
        {showOverview && ep.overview && <EpisodeOverview text={ep.overview} />}
        </div>
      ) : (
        <button
          type="button"
          onClick={onOpen}
          className="mt-3 block w-full text-left rounded-lg cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50"
        >
        <span className={`block text-[15px] font-semibold truncate ${watched ? 'text-ink-secondary' : 'text-ink'} group-hover:underline underline-offset-4 decoration-1`}>
          {label}
        </span>
        {meta.length > 0 && <span className="block mt-0.5 text-[13px] tabular-nums text-ink-muted">{meta.join(' · ')}</span>}
        {showOverview && ep.overview && <EpisodeOverview text={ep.overview} />}
        </button>
      )}
    </div>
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
      className="mt-1.5 text-[13px] leading-relaxed text-ink-secondary line-clamp-3"
      onMouseEnter={syncTooltip}
      onMouseLeave={clearTooltip}
    >
      {text}
    </span>
  );
}

/** Grid the Episodes tab lays its cards in: about four across at 1440, one and a bit on phones. */
export const EPISODE_GRID = 'grid gap-x-5 gap-y-7 grid-cols-[repeat(auto-fill,minmax(min(100%,240px),1fr))]';
