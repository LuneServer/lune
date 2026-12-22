import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type Ref,
} from 'react';
import { ChevronLeft, ChevronRight, Info, Play, X } from 'lucide-react';
import {
  formatRuntime,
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
import { formatEpisodeCode, isDuplicateEpisodeTitle } from '../../lib/episodeFormat';
import { timeLabelFor } from './BackdropCard';
import { indexOfTitle, itemTitleKeys, seriesTitleKeys } from './titleKeys';
import { HoverAmbient, clearTint } from '../HoverAmbient';
import { useArtShade } from '../detail/Ambient';
import {
  cardPose,
  createSwipeGate,
  dragIntent,
  dragPosition,
  easeOutQuart,
  modulo,
  releaseStep,
  releaseVelocity,
  stepTarget,
  wrapDistance,
} from '../../lib/stageMotion';
import {
  artworkSrcSet,
  artworkThumbUrl,
  prefetchItemDetail,
  prefetchPlayer,
  prefetchSeriesDetail,
} from '../../lib/prefetch';
import { sharperArtworkUrl } from '../../lib/artworkUrl';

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
      /** Why it is here, when the button and heading don't already say so. */
      reason?: string;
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
  /** Title keys of the card to start on, when coming back to Home. */
  startAt?: string[];
  /** The person brought another card to the front; its title keys are what `startAt` takes. */
  onFront?: (keys: string[]) => void;
}

function seriesKey(item: MediaItemSummary): string | null {
  return item.kind === 'episode' && item.series_title ? `${item.library_id}::${item.series_title.toLowerCase()}` : null;
}

function fromUpNext(e: StageUpNext): StageEntry {
  const resumable = Boolean(e.progress && e.progress.position_ms > 0 && !e.progress.completed);
  const reason = resumable ? undefined : e.item.kind === 'episode' ? 'Next episode' : 'Up next';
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
  episodeCode?: string;
  /** Follows the code in the details line; cut short rather than wrapped. */
  episodeTitle?: string;
  tmdbRating?: number;
  tmdbVotes?: number;
  episode?: boolean;
  externalRatings?: ExternalRatings;
  /** Backdrop, then poster: the card falls back down this list when an image fails to load. */
  sources: string[];
  progress: number;
}

// Rendered width of the picture. The stage is the viewport minus the sidebar rail (0px < md, 88px md, 208px lg, 256px xl) and
// the card's --W follows index.css. On phones the picture is taller than the card is wide, so it is cropped at the sides.
const STAGE_ART_SIZES =
  '(max-width: 640px) calc(181vw - 108px), (max-width: 767px) max(560px, 78vw), (max-width: 1023px) max(560px, calc(78vw - 69px)), (max-width: 1279px) max(560px, calc(78vw - 162px)), min(1080px, calc(78vw - 200px))';

/** How long a card has to stay in front before its sharper picture is fetched; longer than a step takes. */
const SHARPEN_AFTER_MS = 900;

/** One card picture, or the Lune placeholder when there is none (left). Remount it (`key`) for a new `src`. */
function StageArt({ src, front, onError }: { src?: string; front: boolean; onError: () => void }) {
  const picture = useRef<HTMLImageElement>(null);
  const [loaded, setLoaded] = useState<'wide' | 'tall' | null>(null);
  /** The 1920w copy's address once wanted; null after it failed, so it isn't tried again. */
  const [sharp, setSharp] = useState<string | null>();
  const [sharpReady, setSharpReady] = useState(false);

  // Every card shows a 1280w copy first, so Home appears as fast as before and passing cards cost no more.
  // On a high-resolution desktop the open card then gets a 1920w one over it. That is cheap for the server:
  // scans keep the original backdrop, and where one is missing (an older library, an episode still) the
  // server answers with the 1280w copy at once and fetches the original in the background, once per title,
  // as title pages already make it do. A poster only stands in for a missing backdrop, so it stays at 1280w.
  useEffect(() => {
    if (!front || loaded !== 'wide' || sharp !== undefined) return;
    const t = window.setTimeout(
      () => setSharp(sharperArtworkUrl(src, picture.current?.offsetWidth ?? 0, window.devicePixelRatio)),
      SHARPEN_AFTER_MS,
    );
    return () => window.clearTimeout(t);
  }, [front, loaded, sharp, src]);

  if (!src) {
    return (
      <div className="absolute inset-0 grid place-items-center bg-gradient-to-br from-elevated via-surface to-canvas">
        <LuneMark alt="" className="w-16 h-16 opacity-30" />
      </div>
    );
  }
  return (
    <>
      <img
        ref={picture}
        src={artworkThumbUrl(src, 1280)}
        srcSet={artworkSrcSet(src, [720, 1280])}
        sizes={STAGE_ART_SIZES}
        alt=""
        draggable={false}
        fetchPriority={front ? 'high' : 'low'}
        decoding={front ? 'sync' : 'async'}
        onLoad={(e) => setLoaded(e.currentTarget.naturalHeight > e.currentTarget.naturalWidth ? 'tall' : 'wide')}
        onError={onError}
        data-tall={loaded === 'tall' || undefined}
        className="lune-stage-picture"
      />
      {sharp && (
        <img
          src={sharp}
          alt=""
          draggable={false}
          fetchPriority="low"
          decoding="async"
          onLoad={() => setSharpReady(true)}
          // The copy underneath stays, so a failure shows nothing.
          onError={() => setSharp(null)}
          className={`lune-stage-picture transition-opacity duration-300 motion-reduce:transition-none ${sharpReady ? '' : 'opacity-0'}`}
        />
      )}
    </>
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
  return buildStageEntries(upNext, unwatched, discoverySettled, shelves).flatMap(entryTitleKeys);
}

function entryTitleKeys(e: StageEntry): string[] {
  return e.kind === 'series' ? seriesTitleKeys(e.series) : itemTitleKeys(e.item);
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
      tmdbRating: s.rating,
      tmdbVotes: s.rating_votes,
      externalRatings: s.external_ratings,
      sources: [s.backdrop_url, s.poster_url].filter((u): u is string => Boolean(u)),
      progress: 0,
    };
  }
  const { item, progress } = e;
  const isEpisode = item.kind === 'episode';
  const title = isEpisode ? item.series_title || item.title : item.title;
  const code = isEpisode ? formatEpisodeCode(item) : '';
  const total = progress && progress.duration_ms > 0 ? progress.duration_ms : item.duration_ms;
  return {
    title,
    episodeCode: code,
    episodeTitle: isEpisode && item.title && item.title !== title && !isDuplicateEpisodeTitle(item.title, code) ? item.title : undefined,
    meta: [
      !isEpisode && item.year ? String(item.year) : '',
      e.resumable ? timeLabelFor(item, progress) : item.duration_ms > 0 ? formatRuntime(item.duration_ms) : '',
    ].filter(Boolean),
    tmdbRating: item.rating,
    tmdbVotes: item.rating_votes,
    episode: isEpisode,
    externalRatings: item.external_ratings,
    sources: [item.backdrop_url, item.poster_url].filter((u): u is string => Boolean(u)),
    progress: e.resumable && total > 0 ? Math.min(1, (progress?.position_ms ?? 0) / total) : 0,
  };
}

/** Length of the settle after a step or a released drag. */
const SETTLE_MS = 620;

/** Cards further from the front than this are off the screen, so they aren't drawn. */
const DRAW_DISTANCE = 2.2;

/** Where the shelf is and what it is doing. Kept out of React: it changes every frame. */
interface Motion {
  /** Position in cards; see lib/stageMotion.ts. */
  pos: number;
  /** The card it is on or heading for. Runs past the ends while the loop turns. */
  current: number;
  /** Position the settle started from. */
  from: number;
  /** After a removal: how far the cards on `gapSide` still are from closing the gap, 1 to 0. */
  gap: number;
  gapSide: 1 | -1;
  raf: number;
  /** Pixels between two cards, and the neighbours' scale. */
  step: number;
  neighbourScale: number;
  drag: { id: number; x: number; y: number; pos: number; lastX: number; lastT: number; velocity: number } | null;
  /** The pointer has moved far enough to be dragging, so the click that ends it isn't one. */
  dragged: boolean;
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
  startAt,
  onFront,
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
    motion.current.gapSide = entries[i + 1] ? 1 : -1;
    closingGap.current = true;
    // The button goes with its card; leave the keyboard on the carousel.
    carryFocus.current = 'track';
    setPending({ key: entry.key, item, title });
  };
  const undoRemove = () => {
    const p = pendingRef.current;
    if (!p) return;
    pendingRef.current = null;
    setPending(null);
    setFocusKey(p.key);
    carryFocus.current = 'track';
  };

  // Focus follows the entry, not the index, so a refetch that reorders the shelf keeps the same card in front.
  const [focusKey, setFocusKey] = useState<string | null>(() => {
    const at = startAt ? indexOfTitle(entries.map(entryTitleKeys), startAt) : -1;
    return at >= 0 ? entries[at].key : null;
  });
  const found = entries.findIndex((e) => e.key === focusKey);
  const focus = found >= 0 ? found : 0;
  const focused = entries[focus];
  useEffect(() => {
    // Not before they have moved the shelf: an untouched one should keep starting on the first card.
    if (focusKey && focused) onFront?.(entryTitleKeys(focused));
  }, [focusKey]);

  const trackRef = useRef<HTMLDivElement>(null);
  const cardEls = useRef(new Map<string, HTMLElement>());
  const motion = useRef<Motion>({
    pos: 0,
    current: 0,
    from: 0,
    gap: 0,
    gapSide: 1,
    raf: 0,
    step: 0,
    neighbourScale: 0.9,
    drag: null,
    dragged: false,
  });
  /** The entry the shelf is centred on, to find it again when the queue changes. */
  const frontKey = useRef<string | undefined>(undefined);
  const closingGap = useRef(false);
  /** The control to focus once the next card is in front: the same one, or the carousel itself. */
  const carryFocus = useRef<string | null>(null);
  /** Cards whose picture has been asked for; it stays loaded when they move away. */
  const pictured = useRef(new Set<string>());
  const [announced, setAnnounced] = useState('');
  const [peeked, setPeeked] = useState<{ key: string; left: number } | null>(null);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;

  const measure = () => {
    const track = trackRef.current;
    const card = track?.querySelector<HTMLElement>('.lune-stage-card');
    if (!track || !card) return;
    const css = getComputedStyle(track);
    const m = motion.current;
    m.neighbourScale = Number(css.getPropertyValue('--ns')) || 0.9;
    m.step = (card.offsetWidth * (1 + m.neighbourScale)) / 2 + (parseFloat(css.getPropertyValue('--gap')) || 0);
  };

  const draw = () => {
    const m = motion.current;
    const list = entriesRef.current;
    const front = modulo(m.current, list.length);
    list.forEach((entry, i) => {
      const el = cardEls.current.get(entry.key);
      if (!el) return;
      let d = wrapDistance(i - m.pos, list.length);
      if (m.gap > 0 && d * m.gapSide > -0.01) d += m.gap * m.gapSide;
      const drawn = Math.abs(d) <= DRAW_DISTANCE || i === front;
      el.style.visibility = drawn ? 'visible' : 'hidden';
      if (!drawn) return;
      const pose = cardPose(d, m.neighbourScale);
      const part = (name: string) => el.querySelector<HTMLElement>(`.lune-stage-${name}`)!.style;
      el.style.transform = `translate3d(${d * m.step}px, 0, 0) scale(${pose.scale})`;
      el.style.zIndex = Math.abs(d) < 0.5 ? '2' : '1';
      part('art').transform = `translate3d(${pose.artShift}%, 0, 0) scale(${pose.artScale})`;
      part('shade').opacity = String(pose.shade);
      part('dim').opacity = String(pose.dim);
      const info = part('info');
      info.opacity = String(pose.info);
      info.transform = `translate3d(${pose.infoShift}px, 0, 0)`;
    });
  };

  /** Ease the shelf from where it is to `current`, closing any gap on the way. */
  const settle = () => {
    const m = motion.current;
    cancelAnimationFrame(m.raf);
    const finish = () => {
      m.current = modulo(m.current, entriesRef.current.length || 1);
      m.pos = m.current;
      m.gap = 0;
      draw();
    };
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      finish();
      return;
    }
    m.from = m.pos;
    const gap = m.gap;
    const start = performance.now();
    const frame = (now: number) => {
      const x = Math.min(1, Math.max(0, (now - start) / SETTLE_MS));
      if (x >= 1) {
        finish();
        return;
      }
      m.pos = m.from + (m.current - m.from) * easeOutQuart(x);
      m.gap = gap * (1 - easeOutQuart(x));
      draw();
      m.raf = requestAnimationFrame(frame);
    };
    m.raf = requestAnimationFrame(frame);
  };

  /** Move to a position (see `Motion.current`) and bring its card to the front. */
  const goTo = (target: number) => {
    const m = motion.current;
    const list = entriesRef.current;
    const next = list[modulo(target, list.length)];
    if (!next) return;
    m.drag = null;
    if (next.key !== frontKey.current) {
      const active = document.activeElement;
      const old = frontKey.current ? cardEls.current.get(frontKey.current) : undefined;
      if (active instanceof HTMLElement && old?.contains(active)) {
        carryFocus.current = active.dataset.stageControl ?? 'track';
      }
      // Every card the shelf passes on the way needs its picture.
      const dir = Math.sign(target - m.current);
      for (let i = m.current; i !== target; i += dir) pictured.current.add(list[modulo(i, list.length)].key);
      frontKey.current = next.key;
      setFocusKey(next.key);
      setAnnounced(contentFor(next).title);
    }
    m.current = target;
    settle();
  };
  const step = (dir: 1 | -1) => goTo(stepTarget(motion.current.current, dir, entries.length));
  const showCard = (i: number) => {
    const { current } = motion.current;
    goTo(current + Math.round(wrapDistance(i - modulo(current, entries.length), entries.length)));
  };

  // The queue changed (a refetch, a removal, Undo): keep the shelf on its card, or carry it to the new one.
  useLayoutEffect(() => {
    if (entries.length === 0) {
      frontKey.current = undefined;
      return;
    }
    const m = motion.current;
    measure();
    const at = entries.findIndex((e) => e.key === frontKey.current);
    frontKey.current = entries[focus].key;
    if (at === focus) {
      // Same card, perhaps at a new index: shift the numbers under any movement in progress.
      const by = focus - m.current;
      m.current += by;
      m.pos += by;
      m.from += by;
      if (m.drag) m.drag.pos += by;
      draw();
    } else {
      cancelAnimationFrame(m.raf);
      m.drag = null;
      m.pos = at >= 0 ? at : focus;
      m.current = at >= 0 ? at + Math.round(wrapDistance(focus - at, entries.length)) : focus;
      m.gap = at < 0 && closingGap.current ? 1 : 0;
      draw();
      if (m.pos !== m.current || m.gap > 0) settle();
    }
    closingGap.current = false;
  }, [entries]);

  // Runs after the new front card's controls are usable again.
  useLayoutEffect(() => {
    entries.forEach((e, i) => {
      if (Math.abs(wrapDistance(i - focus, entries.length)) <= 2) pictured.current.add(e.key);
    });
    const name = carryFocus.current;
    if (!name || !focused) return;
    carryFocus.current = null;
    draw();
    const control = cardEls.current.get(focused.key)?.querySelector<HTMLElement>(`[data-stage-control="${name}"]`);
    (control ?? trackRef.current)?.focus({ preventScroll: true });
  }, [entries, focused?.key]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      step(1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      step(-1);
    }
  };

  // Trackpad (and shift + wheel): one horizontal swipe moves one card. Mostly-vertical scrolling is left
  // alone, so the page still scrolls past.
  const stepRef = useRef(step);
  stepRef.current = step;
  const hasTrack = Boolean(focused);
  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const gate = createSwipeGate();
    let idle = 0;
    const onWheel = (e: WheelEvent) => {
      // One title has nowhere to go: leave the swipe to the browser.
      if (entriesRef.current.length < 2) return;
      const sideways = e.shiftKey && !e.deltaX;
      const dx = sideways ? e.deltaY : e.deltaX;
      if (Math.abs(dx) <= (sideways ? 0 : Math.abs(e.deltaY))) return;
      // Also stops the browser's swipe-to-go-back while the gesture is over the carousel.
      e.preventDefault();
      window.clearTimeout(idle);
      idle = window.setTimeout(gate.reset, 140);
      const dir = gate.push(dx, performance.now());
      if (dir !== 0) stepRef.current(dir);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    const resized = new ResizeObserver(() => {
      measure();
      draw();
    });
    resized.observe(el);
    return () => {
      el.removeEventListener('wheel', onWheel);
      window.clearTimeout(idle);
      resized.disconnect();
      cancelAnimationFrame(motion.current.raf);
    };
  }, [hasTrack]);

  // The cards stay under the finger or mouse and settle on release.
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !e.isPrimary) return;
    const m = motion.current;
    m.dragged = false;
    if (entries.length < 2 || (e.target as Element).closest('.lune-stage-arrow')) return;
    m.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, pos: m.pos, lastX: e.clientX, lastT: e.timeStamp, velocity: 0 };
  };
  /** The hold ended without a release here: go back to the card it started on. */
  const cancelDrag = () => {
    const m = motion.current;
    const held = m.drag;
    m.drag = null;
    // `dragged` stays set, so a click from the button still being held doesn't open anything.
    if (held && m.dragged) goTo(m.current);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const m = motion.current;
    if (!(e.buttons & 1)) {
      // Released somewhere that never told us, such as outside the shelf before the drag began.
      cancelDrag();
      if (e.isPrimary) m.dragged = false;
      return;
    }
    const drag = m.drag;
    if (!drag || drag.id !== e.pointerId) return;
    if (!m.dragged) {
      const intent = dragIntent(e.clientX - drag.x, e.clientY - drag.y, e.pointerType === 'touch');
      if (intent === 'drop') m.drag = null;
      if (intent !== 'start') return;
      m.dragged = true;
      e.currentTarget.setPointerCapture(drag.id);
      cancelAnimationFrame(m.raf);
      m.gap = 0;
      drag.x = e.clientX;
      drag.pos = m.pos;
    }
    drag.velocity = (0.7 * (e.clientX - drag.lastX)) / Math.max(1, e.timeStamp - drag.lastT) + 0.3 * drag.velocity;
    drag.lastX = e.clientX;
    drag.lastT = e.timeStamp;
    m.pos = dragPosition(drag.pos - (e.clientX - drag.x) / m.step, m.current, entries.length);
    draw();
  };
  const onPointerEnd = (e: PointerEvent<HTMLDivElement>) => {
    if (!e.isPrimary) return;
    const m = motion.current;
    const drag = m.drag;
    m.drag = null;
    if (!m.dragged) return;
    // After the click that follows. Also when an arrow key or a refetch ended the drag early.
    window.setTimeout(() => {
      m.dragged = false;
    }, 0);
    if (!drag) return;
    const velocity = releaseVelocity(drag.velocity, e.timeStamp - drag.lastT);
    goTo(m.current + (e.type === 'pointerup' ? releaseStep(m.pos - m.current, velocity, m.current, entries.length) : 0));
  };
  const onClickCapture = (e: MouseEvent) => {
    // `detail` is 0 for a click made with the keyboard, which never ends a drag.
    if (!motion.current.dragged || e.detail === 0) return;
    e.preventDefault();
    e.stopPropagation();
  };

  const cancelDragRef = useRef(cancelDrag);
  cancelDragRef.current = cancelDrag;
  useEffect(() => {
    const onBlur = () => cancelDragRef.current();
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, []);

  // Escape puts the still above a dot away however it was called up.
  const peeking = peeked !== null;
  useEffect(() => {
    if (!peeking) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setPeeked(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [peeking]);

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
          <div className="lune-stage overflow-x-clip pt-6 pb-11" aria-busy="true" aria-label="Loading">
            <div className="lune-stage-track">
              <div className="lune-stage-card bg-elevated animate-pulse" />
            </div>
          </div>
        )}
      </section>
    );
  }
  const focusedArt = contentFor(focused).sources;
  const peekedAt = peeked ? entries.findIndex((e) => e.key === peeked.key) : -1;
  const peek = (entry: StageEntry, dot: HTMLElement) => {
    // Likely the next stop: have its picture ready.
    pictured.current.add(entry.key);
    setPeeked({ key: entry.key, left: dot.offsetLeft + dot.offsetWidth / 2 });
  };

  return (
    <section aria-label="Home" className="relative" onPointerEnter={(e) => e.pointerType === 'mouse' && clearTint()}>
      {/* The focused stage card tints the page until a shelf poster below is hovered; moving the
          stage, or pointing back at it, hands the tint back. */}
      <HoverAmbient fallback={focusedArt} resetKey={focusedArt[0]} />
      {header}
      {undoToast}

      <div className="lune-stage overflow-x-clip pt-6">
        <div
          ref={trackRef}
          id="lune-stage"
          role="region"
          aria-roledescription="carousel"
          aria-labelledby="lune-stage-title"
          tabIndex={0}
          onKeyDown={onKeyDown}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
          // Not the capture a touch gives its own target, which ends as the track takes over.
          onLostPointerCapture={(e) => e.target === e.currentTarget && cancelDrag()}
          onContextMenu={cancelDrag}
          onClickCapture={onClickCapture}
          onDragStart={(e) => e.preventDefault()}
          className="lune-stage-track"
        >
          {entries.map((entry, i) => {
            const c = contentFor(entry);
            const near = Math.abs(wrapDistance(i - focus, entries.length)) <= 2;
            return (
              <StageCard
                key={entry.key}
                ref={(el) => {
                  if (el) cardEls.current.set(entry.key, el);
                  else cardEls.current.delete(entry.key);
                }}
                label={`${i + 1} of ${entries.length}: ${c.title}`}
                front={i === focus}
                showArt={near || pictured.current.has(entry.key)}
                entry={entry}
                content={c}
                activeRatingSources={activeRatingSources}
                onShow={() => showCard(i)}
                onPlay={onPlay}
                onOpenItem={onOpenItem}
                onOpenSeries={onOpenSeries}
                onRemove={
                  entry.kind === 'item' && entry.upNext && onRemoveUpNext
                    ? () => requestRemove(entry, entry.item, c.title)
                    : undefined
                }
              />
            );
          })}

          {entries.length > 1 && (
            <>
              <button type="button" aria-label="Previous" onClick={() => step(-1)} className="lune-stage-arrow lune-glass" data-side="prev">
                <ChevronLeft className="w-5 h-5" aria-hidden="true" />
              </button>
              <button type="button" aria-label="Next" onClick={() => step(1)} className="lune-stage-arrow lune-glass" data-side="next">
                <ChevronRight className="w-5 h-5" aria-hidden="true" />
              </button>
            </>
          )}
        </div>

        {entries.length > 1 && (
          <div className="relative flex justify-center gap-1.5 pt-4 sm:pt-5" onPointerLeave={() => setPeeked(null)}>
            {entries.map((entry, i) => (
              <button
                key={entry.key}
                type="button"
                aria-label={`Show ${contentFor(entry).title} (${i + 1} of ${entries.length})`}
                aria-current={i === focus || undefined}
                onClick={() => showCard(i)}
                // Pointing or keyboard focus only: a tap just moves the shelf.
                onPointerEnter={(e) => e.pointerType === 'mouse' && peek(entry, e.currentTarget)}
                onFocus={(e) => e.currentTarget.matches(':focus-visible') && peek(entry, e.currentTarget)}
                onBlur={() => setPeeked(null)}
                className="group h-6 px-0.5 grid place-items-center cursor-pointer focus-visible:outline-none"
              >
                <span
                  className={`block h-[7px] rounded-full transition-all duration-300 motion-reduce:transition-none group-focus-visible:ring-2 group-focus-visible:ring-tone/60 ${
                    i === focus ? 'w-6 bg-ink' : 'w-[7px] bg-tone/30 group-hover:bg-tone/50'
                  }`}
                />
              </button>
            ))}
            {peeked && peekedAt >= 0 && <DotStill content={contentFor(entries[peekedAt])} left={peeked.left} />}
          </div>
        )}
        <p className="sr-only" aria-live="polite">
          {announced}
        </p>
      </div>
    </section>
  );
}

/** What a dot leads to: a small still and its title, above the dot. The dot's own label says the same to screen readers. */
function DotStill({ content: c, left }: { content: CardContent; left: number }) {
  const [failed, setFailed] = useState({ title: c.title, count: 0 });
  const src = c.sources[failed.title === c.title ? failed.count : 0];
  return (
    <div aria-hidden="true" className="lune-stage-still lune-popover" style={{ left }}>
      <div className="relative aspect-video overflow-hidden rounded-[10px] bg-elevated">
        {src ? (
          <img
            key={src}
            src={artworkThumbUrl(src, 360)}
            alt=""
            onError={() => setFailed({ title: c.title, count: c.sources.indexOf(src) + 1 })}
            className="w-full h-full object-cover"
          />
        ) : (
          <div className="w-full h-full grid place-items-center">
            <LuneMark alt="" className="w-7 h-7 opacity-30" />
          </div>
        )}
      </div>
      <span className="block px-1 pt-1.5 pb-0.5 text-[13px] leading-[18px] font-semibold text-ink text-center truncate">{c.title}</span>
    </div>
  );
}

function StageCard({
  ref,
  label,
  front,
  showArt,
  entry,
  content: c,
  activeRatingSources,
  onShow,
  onPlay,
  onOpenItem,
  onOpenSeries,
  onRemove,
}: {
  ref: Ref<HTMLElement>;
  label: string;
  front: boolean;
  showArt: boolean;
  entry: StageEntry;
  content: CardContent;
  activeRatingSources: ReturnType<typeof useActiveRatingSources>;
  onShow: () => void;
  onPlay: (item: MediaItemSummary) => void;
  onOpenItem: (item: MediaItemSummary) => void;
  onOpenSeries: (series: SeriesSummary) => void;
  onRemove?: () => void;
}) {
  const [failed, setFailed] = useState(0);
  const src = c.sources[failed];
  const shade = useArtShade(showArt ? src : undefined);
  const showRatings = hasVisibleRating(c.tmdbRating, c.externalRatings, activeRatingSources, {
    votes: c.tmdbVotes,
    episode: c.episode,
  });
  const detailsHref = entry.kind === 'series' ? seriesPath(entry.series.library_id, entry.series.title) : itemPath(entry.item.id);
  const openDetails = () => (entry.kind === 'series' ? onOpenSeries(entry.series) : onOpenItem(entry.item));

  return (
    <article
      ref={ref}
      aria-roledescription="slide"
      aria-label={label}
      aria-hidden={!front || undefined}
      data-front={front || undefined}
      className="lune-stage-card"
      style={
        shade
          ? ({ '--shade-h': shade.hue, '--shade-s': `${(shade.saturation * 100).toFixed(1)}%` } as CSSProperties)
          : undefined
      }
    >
      {/* Artwork is always dark-graded under the shading, so the copy is cinema-light in both themes. */}
      <div data-theme="dark" className="lune-stage-clip text-ink">
        <div className="lune-stage-art">
          {showArt && <StageArt key={src} src={src} front={front} onError={() => setFailed((n) => n + 1)} />}
        </div>
        <div aria-hidden="true" className="lune-stage-shade" />
        <div aria-hidden="true" className="lune-stage-dim" />
        <div className="lune-stage-info" inert={!front}>
          <h2 data-long={c.title.length > 22 || undefined}>{c.title}</h2>
          <MetaLine
            className="lune-stage-meta"
            items={[
              entry.reason && <span className="font-semibold text-ink">{entry.reason}</span>,
              c.episodeCode,
              c.episodeTitle && <span className="lune-stage-episode truncate">{c.episodeTitle}</span>,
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
            ]}
          />
          <div className="lune-stage-actions">
            {entry.kind === 'series' ? (
              <AppLink
                href={detailsHref}
                onNavigate={openDetails}
                onPointerEnter={() => void prefetchSeriesDetail(entry.series.library_id, entry.series.title)}
                onFocus={() => void prefetchSeriesDetail(entry.series.library_id, entry.series.title)}
                data-stage-control="play"
                className="lune-stage-play pl-6 pr-5"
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
                  data-stage-control="play"
                  className="lune-stage-play pl-5 pr-6"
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
                  data-stage-control="details"
                  className="lune-stage-details"
                >
                  <Info className="w-[18px] h-[18px]" aria-hidden="true" />
                  Details
                </AppLink>
              </>
            )}
          </div>
        </div>
        {front && onRemove && (
          <button
            type="button"
            onClick={onRemove}
            aria-label={`Remove ${c.title} from Continue watching`}
            title="Remove from Continue watching"
            data-stage-control="remove"
            className="lune-stage-remove"
          >
            <span>
              <X className="w-4 h-4" aria-hidden="true" />
            </span>
          </button>
        )}
        {!front && (
          // Pointer only, and not a button: the card is hidden from screen readers, so nothing in it may
          // take focus. The arrows, arrow keys and dots do the same.
          <div onClick={onShow} className="lune-stage-peek" />
        )}
      </div>
    </article>
  );
}
