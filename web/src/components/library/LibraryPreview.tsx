import { useEffect, useState } from 'react';
import { Check, ChevronRight, Play, Plus } from 'lucide-react';
import {
  api,
  formatDuration,
  formatTimeLeft,
  type MediaItemDetail,
  type MediaItemSummary,
  type SeriesDetail,
  type SeriesSummary,
} from '../../lib/api';
import { viewCache } from '../../lib/cache';
import { formatEpisodeCode } from '../../lib/episodeFormat';
import {
  artworkSrcSet,
  artworkThumbUrl,
  prefetchItemDetail,
  prefetchPlayer,
  prefetchSeriesDetail,
} from '../../lib/prefetch';
import { RatingBadges } from '../RatingBadges';
import { MetaLine } from '../MetaLine';
import { LuneMark } from '../LuneMark';
import { AppLink, itemPath, seriesPath } from '../AppLink';
import { PRIMARY_PILL, PillProgress } from '../detail/DetailHero';
import { BAR_PILL } from '../detail/DetailTabs';
import { seriesPlayTarget } from '../detail/seriesPlay';

/** One title in a library grid: a film/other item or a series. */
export type LibraryEntry =
  | { type: 'item'; item: MediaItemSummary }
  | { type: 'series'; series: SeriesSummary };

export function entryKey(e: LibraryEntry): string {
  return e.type === 'item' ? e.item.id : `${e.series.library_id}:${e.series.title}`;
}

/** The page tint: the poster (every title has one; backdrops are often missing), blurred far past recognition. */
export function entryArt(e: LibraryEntry | null): string | undefined {
  if (!e) return undefined;
  const t = e.type === 'item' ? e.item : e.series;
  return t.poster_url || t.backdrop_url;
}

/**
 * The big card beside the poster wall: whatever the pointer (or keyboard focus) last rested on,
 * with enough to decide from (artwork, rating, synopsis) and Play right there. The summary the
 * grid already has fills it at once; the title's detail (resume point, watchlist, credits, a
 * series' next episode) arrives a beat later, once the pointer has settled.
 */
export function LibraryPreview({
  entry,
  onOpen,
  onPlay,
}: {
  entry: LibraryEntry;
  onOpen: (e: LibraryEntry) => void;
  onPlay: (item: MediaItemSummary) => void;
}) {
  const key = entryKey(entry);
  const [itemDetail, setItemDetail] = useState<MediaItemDetail | null>(null);
  const [seriesDetail, setSeriesDetail] = useState<SeriesDetail | null>(null);
  const [toggling, setToggling] = useState(false);
  const [error, setError] = useState('');
  const [artKind, setArtKind] = useState<'backdrop' | 'poster' | 'none'>('backdrop');

  useEffect(() => {
    setError('');
    const cachedItem = entry.type === 'item' ? viewCache.getItemDetail(entry.item.id) ?? null : null;
    const cachedSeries =
      entry.type === 'series' ? viewCache.getSeriesDetail(entry.series.library_id, entry.series.title) ?? null : null;
    setItemDetail(cachedItem);
    setSeriesDetail(cachedSeries);
    if (cachedItem || cachedSeries) return;
    let active = true;
    // Wait for the pointer to settle so sweeping across the wall doesn't fire a request per poster.
    const t = window.setTimeout(() => {
      if (entry.type === 'item') {
        void prefetchItemDetail(entry.item.id).then((d) => {
          if (active && d) setItemDetail(d);
        });
      } else {
        void prefetchSeriesDetail(entry.series.library_id, entry.series.title).then((d) => {
          if (active && d) setSeriesDetail(d);
        });
      }
    }, 220);
    return () => {
      active = false;
      window.clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const s = entry.type === 'item' ? entry.item : entry.series;
  const href = entry.type === 'item' ? itemPath(entry.item.id) : seriesPath(entry.series.library_id, entry.series.title);

  // Play target and resume state.
  let playItem: MediaItemSummary | null = null;
  let playLabel = 'Play';
  let pct = 0;
  let left = '';
  if (entry.type === 'item') {
    playItem = entry.item;
    const p = itemDetail?.progress;
    if (p && p.position_ms > 0 && !p.completed && p.duration_ms > 0) {
      playLabel = 'Resume';
      pct = Math.min(100, Math.round((p.position_ms / p.duration_ms) * 100));
      left = formatTimeLeft(p.duration_ms - p.position_ms);
    }
  } else if (seriesDetail) {
    const { target: next, progress: prog, resuming } = seriesPlayTarget(seriesDetail);
    playItem = next;
    if (resuming && prog && prog.duration_ms > 0) {
      pct = Math.min(100, Math.round((prog.position_ms / prog.duration_ms) * 100));
      left = formatTimeLeft(Math.max(0, prog.duration_ms - prog.position_ms));
    }
    const nextCode = formatEpisodeCode(next);
    if (nextCode) {
      playLabel = `${resuming ? 'Resume' : 'Play'} ${nextCode}`;
    }
  }

  const inWatchlist = entry.type === 'item' ? itemDetail?.in_watchlist : seriesDetail?.in_watchlist;
  const watchlistId = entry.type === 'item' ? entry.item.id : seriesDetail?.representative_item_id;

  async function toggleWatchlist() {
    if (!watchlistId || toggling) return;
    setToggling(true);
    setError('');
    try {
      if (inWatchlist) await api.removeFromWatchlist(watchlistId);
      else await api.addToWatchlist(watchlistId);
      if (entry.type === 'item' && itemDetail) {
        const next = { ...itemDetail, in_watchlist: !inWatchlist };
        viewCache.setItemDetail(next.id, next);
        setItemDetail(next);
      } else if (entry.type === 'series' && seriesDetail) {
        const next = { ...seriesDetail, in_watchlist: !inWatchlist };
        viewCache.setSeriesDetail(entry.series.library_id, entry.series.title, next);
        setSeriesDetail(next);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t update your watchlist');
    } finally {
      setToggling(false);
    }
  }

  const genres = (s.genres ?? []).slice(0, 2).join(', ');
  const runtime = entry.type === 'item' && entry.item.duration_ms >= 60_000 ? formatDuration(entry.item.duration_ms) : '';
  const seasons =
    entry.type === 'series' && entry.series.season_count > 0
      ? `${entry.series.season_count} ${entry.series.season_count === 1 ? 'season' : 'seasons'}`
      : '';
  const credits =
    entry.type === 'item'
      ? [itemDetail?.directors?.[0], itemDetail?.cast?.slice(0, 3).map((c) => c.name).join(', ')]
      : [undefined, seriesDetail?.cast?.slice(0, 3).map((c) => c.name).join(', ')];

  return (
    <section aria-label={`Preview: ${s.title}`} className="lune-glass rounded-[28px] h-full flex flex-col min-h-0 overflow-hidden">
      <AppLink
        href={href}
        onNavigate={() => onOpen(entry)}
        className="lune-preview-art relative block shrink-0 h-[44%] min-h-[200px] max-h-[420px] overflow-hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ink/60"
      >
        <PreviewArt
          backdrop={s.backdrop_url}
          poster={s.poster_url}
          onKind={setArtKind}
        />
        <h2
          key={key}
          className={`lune-preview-in lune-preview-title absolute left-6 bottom-1.5 text-ink font-bold tracking-[-0.04em] leading-[1.16] [text-wrap:balance] ${
            artKind === 'poster'
              ? 'right-[calc(var(--poster-w)+2.5rem)] text-[28px] line-clamp-3'
              : 'right-6 text-[34px] 2xl:text-[40px] line-clamp-2'
          }`}
        >
          {s.title}
        </h2>
      </AppLink>

      <div key={key} className="lune-preview-in px-6 pt-5 pb-6 flex flex-col gap-3.5 flex-1 min-h-0 overflow-y-auto">
        <MetaLine
          className="text-[13.5px] text-ink-secondary"
          items={[
            <RatingBadges
              key="r"
              rating={s.rating}
              externalRatings={s.external_ratings}
              ratingVotes={s.rating_votes}
            />,
            s.year ? String(s.year) : null,
            s.content_rating ? (
              <span key="c" className="px-1.5 py-px rounded border border-tone/30 text-[12px] font-semibold text-ink tracking-wide">
                {s.content_rating}
              </span>
            ) : null,
            genres || null,
            runtime || seasons || null,
          ]}
        />
        {s.overview && <p className="text-[15px] leading-[1.5] text-ink/85 line-clamp-6">{s.overview}</p>}

        <div className="flex items-center gap-2 pt-1">
          <button
            type="button"
            disabled={!playItem}
            onPointerEnter={() => prefetchPlayer()}
            onFocus={() => prefetchPlayer()}
            onClick={() => playItem && onPlay(playItem)}
            aria-describedby={left ? 'lune-preview-left' : undefined}
            className={`${PRIMARY_PILL} !h-11 !pl-4 !pr-5 !text-[14.5px] shrink-0 whitespace-nowrap disabled:opacity-60 disabled:cursor-default`}
          >
            <Play className="w-4 h-4 fill-current" aria-hidden="true" />
            {playLabel}
            {pct > 0 && <PillProgress pct={pct} />}
          </button>
          <AppLink href={href} onNavigate={() => onOpen(entry)} className={BAR_PILL + ' !h-11 !pr-3 min-w-0'}>
            Details
            <ChevronRight className="w-4 h-4 -ml-0.5" aria-hidden="true" />
          </AppLink>
          <button
            type="button"
            onClick={toggleWatchlist}
            disabled={!watchlistId || toggling}
            aria-pressed={Boolean(inWatchlist)}
            aria-label={inWatchlist ? 'In Watchlist' : 'Add to Watchlist'}
            title={inWatchlist ? 'In Watchlist' : 'Add to Watchlist'}
            className="lune-glass grid place-items-center w-11 h-11 shrink-0 rounded-full text-ink hover:bg-tone/10 disabled:opacity-50 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50"
          >
            {inWatchlist ? <Check className="w-[18px] h-[18px]" aria-hidden="true" /> : <Plus className="w-[18px] h-[18px]" aria-hidden="true" />}
          </button>
        </div>
        {left && (
          <p id="lune-preview-left" className="-mt-1.5 pl-1 text-[13px] text-ink-secondary tabular-nums">
            {left}
          </p>
        )}
        {error && (
          <p role="alert" className="text-[13px] text-[#ff8a80]">
            {error}
          </p>
        )}
        {(credits[0] || credits[1]) && (
          <p className="mt-auto pt-2 text-[13px] leading-[1.6] text-ink-secondary line-clamp-2">
            {credits[0] && <span className="text-ink font-medium">{credits[0]}</span>}
            {credits[0] && credits[1] ? ' · ' : ''}
            {credits[1]}
          </p>
        )}
      </div>
    </section>
  );
}

/* Backdrop first; with no backdrop (or a broken one) the poster stands on the right over a blur of
   itself, so its own lettering never collides with the title; then the mark. */
type ArtLayer = { id: number; src: string; poster: boolean; ready: boolean; leaving: boolean };

let artLayerId = 0;

/**
 * The preview picture. A new title's art loads hidden; once it has loaded it fades in while the
 * previous picture fades out at the same time (a true crossfade: a backdrop dissolves to transparent
 * at its foot, so nothing may linger beneath it). The card's title layout follows the picture that is
 * actually showing, not the one still loading, so text never sits over the wrong kind of art.
 */
function PreviewArt({
  backdrop,
  poster,
  onKind,
}: {
  backdrop?: string;
  poster?: string;
  onKind: (kind: 'backdrop' | 'poster' | 'none') => void;
}) {
  const [failed, setFailed] = useState<Set<string>>(() => new Set());
  const src = [backdrop, poster].find((u): u is string => Boolean(u) && !failed.has(u!));
  const isPoster = Boolean(src) && src === poster && src !== backdrop;
  const [layers, setLayers] = useState<ArtLayer[]>([]);

  useEffect(() => {
    if (!src) {
      setLayers([]);
      return;
    }
    setLayers((prev) => {
      const top = prev[prev.length - 1];
      if (top?.src === src && !top.leaving) return prev;
      // A picture still loading was never seen: replace it rather than queue behind it.
      const kept = prev.filter((l) => l.ready);
      return [...kept, { id: ++artLayerId, src, poster: isPoster, ready: false, leaving: false }];
    });
  }, [src, isPoster]);

  const showing = [...layers].reverse().find((l) => l.ready && !l.leaving);
  const shownKind = showing ? (showing.poster ? 'poster' : 'backdrop') : src ? null : 'none';
  useEffect(() => {
    if (shownKind) onKind(shownKind);
  }, [shownKind, onKind]);

  const drop = (ids: number[]) => setLayers((prev) => prev.filter((l) => !ids.includes(l.id)));
  const ready = (id: number) => {
    let leaving: number[] = [];
    setLayers((prev) => {
      leaving = prev.filter((l) => l.id !== id).map((l) => l.id);
      return prev.map((l) => (l.id === id ? { ...l, ready: true } : { ...l, leaving: true }));
    });
    // Each outgoing layer removes itself when its fade ends (below); this only catches the case where
    // no transitionend arrives (card hidden, tab in the background).
    window.setTimeout(() => drop(leaving), 1200);
  };
  const fail = (l: { id: number; src: string }) => {
    setFailed((f) => new Set(f).add(l.src));
    drop([l.id]);
  };

  if (!src && layers.length === 0) {
    return (
      <div className="lune-preview-fade absolute inset-0 grid place-items-center bg-tone/[0.08]">
        <LuneMark alt="" className="w-12 h-12 opacity-25 -mt-8" />
      </div>
    );
  }
  return (
    <>
      {layers.map((l) => (
        <div
          key={l.id}
          data-ready={(l.ready && !l.leaving) || undefined}
          data-leaving={l.leaving || undefined}
          onTransitionEnd={(e) => {
            if (l.leaving && e.target === e.currentTarget && e.propertyName === 'opacity') drop([l.id]);
          }}
          className="lune-preview-layer absolute inset-0"
        >
          {l.poster ? (
            <>
              <img src={artworkThumbUrl(l.src, 360)} alt="" aria-hidden="true" className="lune-preview-fade absolute inset-0 w-full h-full object-cover scale-125 blur-2xl saturate-150 opacity-70" />
              <img
                src={artworkThumbUrl(l.src, 720)}
                srcSet={artworkSrcSet(l.src, [360, 720])}
                sizes="260px"
                alt=""
                fetchPriority="high"
                onLoad={() => ready(l.id)}
                onError={() => fail(l)}
                className="absolute right-4 top-4 bottom-4 w-[var(--poster-w)] object-cover rounded-[14px] shadow-[0_18px_36px_-14px_rgba(0,0,0,0.8)]"
              />
            </>
          ) : (
            <img
              src={artworkThumbUrl(l.src, 1280)}
              srcSet={artworkSrcSet(l.src, [720, 1280])}
              sizes="(min-width: 1536px) 440px, 400px"
              alt=""
              fetchPriority="high"
              onLoad={() => ready(l.id)}
              onError={() => fail(l)}
              className="lune-preview-fade absolute inset-0 w-full h-full object-cover"
            />
          )}
        </div>
      ))}
    </>
  );
}
