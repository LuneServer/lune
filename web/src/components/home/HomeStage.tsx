import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { ChevronLeft, ChevronRight, Info, Play, X } from 'lucide-react';
import {
  formatDuration,
  type ExternalRatings,
  type Library,
  type MediaItemSummary,
  type PlaybackProgress,
  type RecentlyAddedEntry,
  type SeriesSummary,
} from '../../lib/api';
import { AppLink, itemPath, seriesPath } from '../AppLink';
import { LuneMark } from '../LuneMark';
import { MetaLine } from '../MetaLine';
import { RatingBadges, hasVisibleRating } from '../RatingBadges';
import { useActiveRatingSources } from '../../lib/ratingSources';
import { episodeCode, timeLabelFor } from './BackdropCard';
import { itemTitleKeys, seriesTitleKeys } from './titleKeys';
import { HoverAmbient, clearTint } from '../HoverAmbient';
import {
  artworkSrcSet,
  artworkThumbUrl,
  prefetchItemDetail,
  prefetchPlayer,
  prefetchSeriesDetail,
} from '../../lib/prefetch';

export interface StageUpNext {
  item: MediaItemSummary;
  progress?: PlaybackProgress;
  isNextUp: boolean;
}

export interface StageShelf {
  library: Library;
  entries: RecentlyAddedEntry[];
}

type StageEntry =
  | {
      key: string;
      kind: 'item';
      item: MediaItemSummary;
      progress?: PlaybackProgress;
      reason: string;
      resumable: boolean;
      /** From Continue Watching / Next Up, so the card offers to remove it. */
      upNext?: boolean;
    }
  | { key: string; kind: 'series'; series: SeriesSummary; reason: string };

/** The carousel holds the whole Continue Watching / Next Up queue, up to this many. */
const MAX_CARDS = 12;

interface Props {
  /** Continue Watching and Next Up, in the user's order. The carousel's cards. */
  upNext: StageUpNext[];
  /** Highly rated unwatched films: the carousel's cards when nothing is in progress. */
  unwatched: MediaItemSummary[];
  /** Whether `unwatched` has finished loading. */
  discoverySettled: boolean;
  shelves: StageShelf[];
  onPlay: (item: MediaItemSummary) => void;
  onOpenItem: (item: MediaItemSummary) => void;
  onOpenSeries: (series: SeriesSummary) => void;
  onRemoveUpNext?: (item: MediaItemSummary) => void;
}

function seriesKey(item: MediaItemSummary): string | null {
  return item.kind === 'episode' && item.series_title ? `${item.library_id}::${item.series_title.toLowerCase()}` : null;
}

function fromUpNext(e: StageUpNext): StageEntry {
  const resumable = Boolean(e.progress && e.progress.position_ms > 0 && !e.progress.completed);
  const reason = resumable ? 'Continue watching' : e.item.kind === 'episode' ? 'Next episode' : 'Up next';
  return { key: `item:${e.item.id}`, kind: 'item', item: e.item, progress: e.progress, reason, resumable, upNext: true };
}

function fromRecent(entry: RecentlyAddedEntry, library: Library): StageEntry {
  if (entry.type === 'series') {
    const n = entry.new_episode_count;
    const reason = n > 1 ? `${n} new episodes` : n === 1 ? 'New episode' : `New in ${library.name}`;
    return { key: `series:${entry.series.library_id}:${entry.series.title}`, kind: 'series', series: entry.series, reason };
  }
  return { key: `item:${entry.item.id}`, kind: 'item', item: entry.item, reason: `New in ${library.name}`, resumable: false };
}

/** Newest arrivals across libraries, taking one from each library in turn so no library floods the shelf. */
function interleaveRecent(shelves: StageShelf[], limit: number): StageEntry[] {
  const out: StageEntry[] = [];
  const depth = Math.max(0, ...shelves.map((s) => s.entries.length));
  for (let i = 0; i < depth && out.length < limit; i++) {
    for (const shelf of shelves) {
      const entry = shelf.entries[i];
      if (entry && !entry.watched) out.push(fromRecent(entry, shelf.library));
      if (out.length >= limit) break;
    }
  }
  return out;
}

/** Drops repeats, and a series already represented by one of its episodes (or vice versa). */
function dedupe(entries: StageEntry[]): StageEntry[] {
  const keys = new Set<string>();
  const series = new Set<string>();
  return entries.filter((e) => {
    const sk = e.kind === 'series' ? `${e.series.library_id}::${e.series.title.toLowerCase()}` : seriesKey(e.item);
    if (keys.has(e.key) || (sk && series.has(sk))) return false;
    keys.add(e.key);
    if (sk) series.add(sk);
    return true;
  });
}

interface CardContent {
  title: string;
  meta: string[];
  rating?: string;
  tmdbRating?: number;
  tmdbVotes?: number;
  episode?: boolean;
  externalRatings?: ExternalRatings;
  art?: string;
  /** Backdrop, then poster: the card falls back down this list when an image fails to load. */
  sources: string[];
  progress: number;
}

// Stage container width is viewport minus the sticky sidebar rail (0px < md, 88px md, 256px lg).
// Card --W follows @container rules: calc(100cqw - 64px) <= 640, 76cqw <= 900, min(900px, 64cqw) above.
const STAGE_FRONT_SIZES =
  '(max-width: 640px) calc(100vw - 64px), (max-width: 767px) 76vw, (max-width: 988px) calc(76vw - 67px), (max-width: 1023px) calc(64vw - 56px), (max-width: 1156px) calc(76vw - 195px), min(900px, calc(64vw - 164px))';
const STAGE_NEIGHBOR_SIZES =
  '(max-width: 640px) calc(60vw - 38px), (max-width: 767px) 46vw, (max-width: 988px) calc(46vw - 40px), (max-width: 1023px) calc(38vw - 34px), (max-width: 1156px) calc(46vw - 117px), min(540px, calc(38vw - 98px))';

/** Card artwork that never shows a broken image: backdrop, else poster, else the Lune placeholder. */
function StageArt({ sources, priority, lazy }: { sources: string[]; priority?: boolean; lazy?: boolean }) {
  const [failed, setFailed] = useState(0);
  const src = sources[failed];
  if (!src) {
    return (
      <div className="absolute inset-0 grid place-items-center bg-gradient-to-br from-elevated via-surface to-canvas">
        <LuneMark alt="" className="w-16 h-16 opacity-30" />
      </div>
    );
  }
  // Neighbour cards sit dimmed and scaled to 0.6 (~540px CSS), so capping them at 1280w with
  // low fetch priority keeps them from competing with the front hero on high-DPI screens.
  return (
    <img
      key={src}
      src={artworkThumbUrl(src, 1280)}
      srcSet={artworkSrcSet(src, priority ? [720, 1280, 1920] : [720, 1280])}
      sizes={priority ? STAGE_FRONT_SIZES : STAGE_NEIGHBOR_SIZES}
      alt=""
      loading={lazy ? 'lazy' : 'eager'}
      fetchPriority={priority ? 'high' : 'low'}
      decoding={priority ? 'sync' : 'async'}
      onError={() => setFailed((n) => n + 1)}
      className="absolute inset-0 w-full h-full object-cover bg-elevated"
    />
  );
}

/**
 * The carousel's cards: the Continue Watching / Next Up queue; with nothing in progress, highly rated films not
 * yet watched; failing those, the newest arrivals.
 */
function buildStageEntries(
  upNext: StageUpNext[],
  unwatched: MediaItemSummary[],
  discoverySettled: boolean,
  shelves: StageShelf[],
): StageEntry[] {
  if (upNext.length > 0) return dedupe(upNext.map(fromUpNext)).slice(0, MAX_CARDS);
  const picks = unwatched
    .slice(0, 8)
    .map((item): StageEntry => ({ key: `item:${item.id}`, kind: 'item', item, reason: 'Not watched yet', resumable: false }));
  if (picks.length > 0 || !discoverySettled) return picks;
  return dedupe(interleaveRecent(shelves, 6));
}

/** Title keys (see titleKeys.ts) of every card the carousel shows, so the rows below can leave them out. */
export function stageTitleKeys(
  upNext: StageUpNext[],
  unwatched: MediaItemSummary[],
  discoverySettled: boolean,
  shelves: StageShelf[],
): string[] {
  return buildStageEntries(upNext, unwatched, discoverySettled, shelves).flatMap((e) =>
    e.kind === 'series' ? seriesTitleKeys(e.series) : itemTitleKeys(e.item),
  );
}

function contentFor(e: StageEntry): CardContent {
  if (e.kind === 'series') {
    const s = e.series;
    return {
      title: s.title,
      meta: [
        s.year ? String(s.year) : '',
        s.season_count > 0 ? (s.season_count === 1 ? '1 season' : `${s.season_count} seasons`) : '',
      ].filter(Boolean),
      rating: s.content_rating,
      tmdbRating: s.rating,
      tmdbVotes: s.rating_votes,
      externalRatings: s.external_ratings,
      art: s.backdrop_url || s.poster_url,
      sources: [s.backdrop_url, s.poster_url].filter((u): u is string => Boolean(u)),
      progress: 0,
    };
  }
  const { item, progress } = e;
  const isEpisode = item.kind === 'episode';
  const title = isEpisode ? item.series_title || item.title : item.title;
  const code = isEpisode ? episodeCode(item) : '';
  const total = progress && progress.duration_ms > 0 ? progress.duration_ms : item.duration_ms;
  return {
    title,
    meta: [
      code,
      isEpisode && item.title && item.title !== title && item.title.toUpperCase() !== code ? item.title : '',
      !isEpisode && item.year ? String(item.year) : '',
      e.resumable ? timeLabelFor(item, progress) : item.duration_ms > 0 ? formatDuration(item.duration_ms) : '',
    ].filter(Boolean),
    rating: item.content_rating,
    tmdbRating: item.rating,
    tmdbVotes: item.rating_votes,
    episode: isEpisode,
    externalRatings: item.external_ratings,
    art: item.backdrop_url || item.poster_url,
    sources: [item.backdrop_url, item.poster_url].filter((u): u is string => Boolean(u)),
    progress: e.resumable && total > 0 ? Math.min(1, (progress?.position_ms ?? 0) / total) : 0,
  };
}

/**
 * Distance from the focused card, wrapped so the shelf is a loop: with three or more cards the last
 * one waits on the left of the first. Two cards stay a plain pair.
 */
function wrapOffset(raw: number, count: number): number {
  if (count < 3) return raw;
  const half = Math.floor(count / 2);
  return ((((raw + half) % count) + count) % count) - half;
}

/**
 * Position of a card relative to the focused one, in units of the focused card's width. `--o` is the
 * neighbours' opacity over a dark canvas, `--ol` over a light one (where dimming reads as milky, not deep).
 */
function placement(offset: number): CSSProperties {
  const d = Math.abs(offset);
  const side = Math.sign(offset);
  if (d === 0) return { '--x': 0, '--ry': '0deg', '--s': 1, '--o': 1, '--ol': 1 } as CSSProperties;
  if (d === 1)
    return { '--x': side * 0.84, '--ry': `${-side * 18}deg`, '--s': 0.6, '--o': 0.55, '--ol': 0.85 } as CSSProperties;
  return { '--x': side * 1.5, '--ry': `${-side * 24}deg`, '--s': 0.5, '--o': 0, '--ol': 0 } as CSSProperties;
}

/** How long a removed card can be brought back before the removal is sent to the server. */
const UNDO_MS = 5000;

/**
 * Home's one big shelf: the Continue Watching / Next Up queue as a single row of large artwork. The
 * middle card is the one in front of you, its neighbours recede to either side, and the page behind
 * takes its colour. With nothing in progress (a new account, a Kids profile) it shows highly rated
 * films you haven't watched instead, then the newest arrivals, so the top of Home is never empty.
 */
export function HomeStage({
  upNext,
  unwatched,
  discoverySettled,
  shelves,
  onPlay,
  onOpenItem,
  onOpenSeries,
  onRemoveUpNext,
}: Props) {
  // Removing a card hides it at once and offers Undo; the removal reaches the server once the toast times
  // out, another card is removed, Home unmounts, or the tab is hidden or unloaded (so a reload can't lose it).
  const [pending, setPending] = useState<{ key: string; item: MediaItemSummary; title: string } | null>(null);
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const removeRef = useRef(onRemoveUpNext);
  removeRef.current = onRemoveUpNext;
  const commitPending = () => {
    const p = pendingRef.current;
    if (!p) return;
    pendingRef.current = null;
    setPending(null);
    removeRef.current?.(p.item);
  };
  useEffect(() => {
    if (!pending) return;
    const t = window.setTimeout(commitPending, UNDO_MS);
    return () => window.clearTimeout(t);
  }, [pending]);
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') commitPending();
    };
    window.addEventListener('pagehide', commitPending);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.removeEventListener('pagehide', commitPending);
      document.removeEventListener('visibilitychange', onHide);
      commitPending();
    };
  }, []);

  // The queue as it will be once the pending removal lands, so removing the last card falls straight
  // through to the fallback picks instead of leaving an empty shelf for the Undo window.
  const queue = useMemo(
    () => (pending ? upNext.filter((u) => u.item.id !== pending.item.id) : upNext),
    [upNext, pending],
  );
  const settled = queue.length > 0 || discoverySettled;
  const entries = useMemo(
    () => buildStageEntries(queue, unwatched, discoverySettled, shelves),
    [queue, unwatched, discoverySettled, shelves],
  );
  const requestRemove = (entry: StageEntry, item: MediaItemSummary, title: string) => {
    commitPending();
    const i = entries.findIndex((e) => e.key === entry.key);
    const next = entries[i + 1] ?? entries[i - 1];
    if (next) setFocusKey(next.key);
    setPending({ key: entry.key, item, title });
  };
  const undoRemove = () => {
    const p = pendingRef.current;
    if (!p) return;
    pendingRef.current = null;
    setPending(null);
    setFocusKey(p.key);
  };

  // Focus follows the entry, not the index, so a refetch that reorders the shelf keeps the same card in front.
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const found = entries.findIndex((e) => e.key === focusKey);
  const focus = found >= 0 ? found : 0;
  const focused = entries[focus];

  const go = (index: number) => {
    const next = entries[(index + entries.length) % entries.length];
    if (next) setFocusKey(next.key);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      go(focus + 1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      go(focus - 1);
    }
  };

  // Trackpad (and shift + wheel): one horizontal swipe moves one card. A swipe's events, momentum included,
  // keep arriving for a while after the fingers lift, so after a step the rest of that gesture is ignored
  // until the events pause. Mostly-vertical scrolling is left alone, so the page still scrolls past.
  const trackRef = useRef<HTMLDivElement>(null);
  const stepRef = useRef((_dir: 1 | -1) => {});
  stepRef.current = (dir) => go(focus + dir);
  const hasTrack = Boolean(focused);
  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    let acc = 0;
    let locked = false;
    let idle = 0;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
      // Also stops the browser's swipe-to-go-back while the gesture is over the carousel.
      e.preventDefault();
      window.clearTimeout(idle);
      idle = window.setTimeout(() => {
        acc = 0;
        locked = false;
      }, 160);
      if (locked) return;
      acc += e.deltaX;
      if (Math.abs(acc) >= 40) {
        stepRef.current(acc > 0 ? 1 : -1);
        acc = 0;
        locked = true;
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
      window.clearTimeout(idle);
    };
  }, [hasTrack]);

  // Touch swipe; mouse users have the arrows and can click a neighbour.
  const swipeRef = useRef<{ x: number; y: number } | null>(null);
  const onPointerDown = (e: PointerEvent) => {
    swipeRef.current = e.pointerType === 'mouse' ? null : { x: e.clientX, y: e.clientY };
  };
  const onPointerUp = (e: PointerEvent) => {
    const start = swipeRef.current;
    swipeRef.current = null;
    if (!start) return;
    const dx = e.clientX - start.x;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(e.clientY - start.y)) go(focus + (dx < 0 ? 1 : -1));
  };

  const activeRatingSources = useActiveRatingSources();
  // Names what the carousel holds: the queue, or the fallbacks when nothing is in progress.
  const title = queue.length > 0 ? 'Continue Watching' : unwatched.length > 0 ? 'Start something new' : 'Just added';
  const header = (
    <div className="max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-12 pt-5 sm:pt-8 flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
      <h1
        id="lune-stage-title"
        className={`text-[26px] sm:text-[32px] font-bold tracking-[-0.025em] leading-tight text-ink ${settled ? '' : 'invisible'}`}
      >
        {title}
      </h1>
    </div>
  );

  const undoToast = pending && (
    <div
      role="status"
      className="lune-glass lune-rail fixed z-50 left-1/2 -translate-x-1/2 bottom-[calc(5.75rem+env(safe-area-inset-bottom))] md:bottom-6 flex items-center gap-3 h-12 pl-5 pr-1.5 rounded-full max-w-[calc(100vw-2rem)]"
    >
      <span className="text-sm text-ink truncate">
        Removed <span className="font-semibold">{pending.title}</span>
      </span>
      <button
        type="button"
        onClick={undoRemove}
        className="shrink-0 h-9 px-4 rounded-full bg-tone/[0.12] hover:bg-tone/20 text-sm font-semibold text-ink transition-colors cursor-pointer"
      >
        Undo
      </button>
    </div>
  );

  if (!focused) {
    // Nothing to show at all (no queue, no picks, no new arrivals): leave the rows to start the page.
    if (settled) return undoToast || null;
    return (
      <section aria-label="Home" className="relative">
        {header}
        {undoToast}
        {!settled && (
          // Holds the shelf's place while picks load, so the rows below don't jump when it fills.
          <div className="lune-stage overflow-x-clip pt-6 sm:pt-8 pb-11" aria-busy="true" aria-label="Loading">
            <div className="lune-stage-track">
              <div className="lune-stage-card bg-elevated animate-pulse" style={placement(0)} />
            </div>
          </div>
        )}
      </section>
    );
  }
  const focusedArt = contentFor(focused).art;

  return (
    <section aria-label="Home" className="relative" onPointerEnter={(e) => e.pointerType === 'mouse' && clearTint()}>
      {/* The focused stage card tints the page until a shelf poster below is hovered; moving the
          stage, or pointing back at it, hands the tint back. */}
      <HoverAmbient fallback={focusedArt} resetKey={focusedArt} />
      {header}
      {undoToast}

      <div className="lune-stage overflow-x-clip pt-6 sm:pt-8">
        <div
          ref={trackRef}
          id="lune-stage"
          role="region"
          aria-roledescription="carousel"
          aria-labelledby="lune-stage-title"
          tabIndex={0}
          onKeyDown={onKeyDown}
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
          className="lune-stage-track focus-visible:outline-none"
        >
          {entries.map((entry, i) => {
            const offset = wrapOffset(i - focus, entries.length);
            if (Math.abs(offset) > 2) return null;
            const c = contentFor(entry);
            const isFront = offset === 0;
            return (
              <article
                key={entry.key}
                aria-roledescription="slide"
                aria-label={`${i + 1} of ${entries.length}: ${c.title}`}
                aria-hidden={!isFront || undefined}
                data-front={isFront || undefined}
                className="lune-stage-card"
                style={placement(offset)}
              >
                <div className="lune-stage-clip">
                  <StageArt
                    sources={c.sources}
                    priority={isFront}
                    lazy={Math.abs(offset) > 1}
                  />
                  {isFront ? (
                    <StageCardInfo
                      entry={entry}
                      content={c}
                      activeRatingSources={activeRatingSources}
                      onPlay={onPlay}
                      onOpenItem={onOpenItem}
                      onOpenSeries={onOpenSeries}
                      onRemove={
                        entry.kind === 'item' && entry.upNext && onRemoveUpNext
                          ? () => requestRemove(entry, entry.item, c.title)
                          : undefined
                      }
                    />
                  ) : (
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={() => go(i)}
                      className="absolute inset-0 cursor-pointer"
                      aria-label={`Show ${c.title}`}
                    />
                  )}
                </div>
              </article>
            );
          })}

          {entries.length > 1 && (
            <>
              <button type="button" aria-label="Previous" onClick={() => go(focus - 1)} className="lune-stage-arrow lune-glass" data-side="prev">
                <ChevronLeft className="w-5 h-5" aria-hidden="true" />
              </button>
              <button type="button" aria-label="Next" onClick={() => go(focus + 1)} className="lune-stage-arrow lune-glass" data-side="next">
                <ChevronRight className="w-5 h-5" aria-hidden="true" />
              </button>
            </>
          )}
        </div>

        {entries.length > 1 && (
          <div className="flex justify-center gap-1.5 pt-5">
            {entries.map((entry, i) => (
              <button
                key={entry.key}
                type="button"
                aria-label={`Show ${i + 1} of ${entries.length}`}
                aria-current={i === focus || undefined}
                onClick={() => go(i)}
                className="group h-6 px-0.5 grid place-items-center cursor-pointer focus-visible:outline-none"
              >
                <span
                  className={`block h-[7px] rounded-full transition-all duration-300 motion-reduce:transition-none group-focus-visible:ring-2 group-focus-visible:ring-tone/60 ${
                    i === focus ? 'w-6 bg-ink' : 'w-[7px] bg-tone/30 group-hover:bg-tone/50'
                  }`}
                />
              </button>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

function StageCardInfo({
  entry,
  content: c,
  activeRatingSources,
  onPlay,
  onOpenItem,
  onOpenSeries,
  onRemove,
}: {
  entry: StageEntry;
  content: CardContent;
  activeRatingSources: ReturnType<typeof useActiveRatingSources>;
  onPlay: (item: MediaItemSummary) => void;
  onOpenItem: (item: MediaItemSummary) => void;
  onOpenSeries: (series: SeriesSummary) => void;
  onRemove?: () => void;
}) {
  const showRatings = hasVisibleRating(c.tmdbRating, c.externalRatings, activeRatingSources, {
    votes: c.tmdbVotes,
    episode: c.episode,
  });
  const detailsHref = entry.kind === 'series' ? seriesPath(entry.series.library_id, entry.series.title) : itemPath(entry.item.id);
  const openDetails = () => (entry.kind === 'series' ? onOpenSeries(entry.series) : onOpenItem(entry.item));
  const primaryClass =
    'relative overflow-hidden inline-flex items-center gap-2.5 h-11 sm:h-12 rounded-full bg-white hover:bg-[#e5e5ea] text-[#0c0d12] text-[15px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:ring-offset-2 focus-visible:ring-offset-black/40';

  return (
    // Artwork is always dark-graded under the scrim, so the copy is cinema-light in both themes.
    <div data-theme="dark" className="absolute inset-0 text-ink">
      <div aria-hidden="true" className="lune-stage-scrim" />
      <div className="lune-stage-info absolute left-5 right-5 bottom-5 sm:left-9 sm:right-9 sm:bottom-8 flex flex-col gap-2.5 sm:gap-3 max-w-[560px]">
        <h2 className="text-3xl sm:text-5xl lg:text-[54px] font-bold tracking-[-0.035em] leading-[1.04] pb-[0.16em] line-clamp-2">
          {c.title}
        </h2>
        <MetaLine
          className="text-sm text-white/80 tabular-nums"
          items={[
            <span className="font-semibold text-ink">{entry.reason}</span>,
            ...c.meta,
            showRatings && (
              <RatingBadges
                rating={c.tmdbRating}
                ratingVotes={c.tmdbVotes}
                episode={c.episode}
                externalRatings={c.externalRatings}
                sources={activeRatingSources}
              />
            ),
            c.rating && (
              <span className="px-1.5 py-0.5 rounded bg-black/30 border border-white/20 text-[11px] font-semibold text-ink tracking-wide">
                {c.rating}
              </span>
            ),
          ]}
        />
        <div className="flex flex-wrap items-center gap-2.5 mt-1.5 sm:mt-2">
          {entry.kind === 'series' ? (
            <AppLink
              href={detailsHref}
              onNavigate={openDetails}
              onPointerEnter={() => void prefetchSeriesDetail(entry.series.library_id, entry.series.title)}
              onFocus={() => void prefetchSeriesDetail(entry.series.library_id, entry.series.title)}
              className={`${primaryClass} pl-6 pr-5`}
            >
              View series
              <ChevronRight className="w-[18px] h-[18px]" aria-hidden="true" />
            </AppLink>
          ) : (
            <>
              <button
                type="button"
                onPointerEnter={() => prefetchPlayer()}
                onFocus={() => prefetchPlayer()}
                onClick={() => onPlay(entry.item)}
                className={`${primaryClass} pl-5 pr-6 cursor-pointer`}
              >
                <Play className="w-[17px] h-[17px] fill-current" aria-hidden="true" />
                {entry.resumable ? 'Resume' : 'Play'}
                {c.progress > 0 && (
                  <span aria-hidden="true" className="absolute left-5 right-6 bottom-[7px] h-[3px] rounded-full bg-black/15 overflow-hidden">
                    <span className="block h-full rounded-full bg-[#0c0d12]/70" style={{ width: `${c.progress * 100}%` }} />
                  </span>
                )}
              </button>
              <AppLink
                href={detailsHref}
                onNavigate={openDetails}
                onPointerEnter={() => void prefetchItemDetail(entry.item.id)}
                onFocus={() => void prefetchItemDetail(entry.item.id)}
                aria-label="Details"
                className="lune-glass inline-flex items-center justify-center gap-2 w-11 sm:w-auto h-11 sm:h-12 sm:px-5 rounded-full text-ink text-[15px] font-semibold hover:bg-white/20 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
              >
                <Info className="w-[18px] h-[18px]" aria-hidden="true" />
                {/* Phones show the icon alone so Resume, Details and remove share one line. */}
                <span className="hidden sm:inline">Details</span>
              </AppLink>
              {onRemove && (
                <button
                  type="button"
                  onClick={onRemove}
                  aria-label="Remove from Continue Watching"
                  title="Remove from Continue Watching"
                  className="lune-glass w-11 h-11 sm:w-12 sm:h-12 grid place-items-center rounded-full text-ink hover:bg-white/20 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
                >
                  <X className="w-[18px] h-[18px]" aria-hidden="true" />
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
