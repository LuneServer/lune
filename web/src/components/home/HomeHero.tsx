import { useEffect, useState } from 'react';
import { ChevronRight, Info, Play } from 'lucide-react';
import {
  formatDuration,
  formatResolution,
  type ExternalRatings,
  type MediaItemSummary,
  type PlaybackProgress,
  type SeriesSummary,
} from '../../lib/api';
import { formatHDRLabel } from '../../lib/hdr';
import { AppLink, itemPath, seriesPath } from '../AppLink';
import { RatingBadges, hasVisibleRating } from '../RatingBadges';
import { MetaLine } from '../MetaLine';
import { useActiveRatingSources } from '../../lib/ratingSources';
import { episodeCode, timeLabelFor } from './BackdropCard';

/** What the Home hero features: an up-next entry, or a recently added title when there is none. */
export type HeroFeature =
  | { kind: 'item'; item: MediaItemSummary; progress?: PlaybackProgress; isNextUp?: boolean; eyebrow?: string }
  | { kind: 'series'; series: SeriesSummary; eyebrow?: string };

interface Props {
  feature: HeroFeature;
  onPlay: (item: MediaItemSummary) => void;
  onOpenItem: (item: MediaItemSummary) => void;
  onOpenSeries: (series: SeriesSummary) => void;
}

interface HeroContent {
  key: string;
  eyebrow: string;
  title: string;
  meta: string[];
  /** Age rating, shown boxed right after the ratings, like the detail pages. */
  rating?: string;
  tmdbRating?: number;
  /** TMDB vote count, gating the TMDB fallback score. */
  tmdbVotes?: number;
  episode?: boolean;
  externalRatings?: ExternalRatings;
  pills: string[];
  dualAudio: boolean;
  overview?: string;
  backdrop?: string;
  primaryLabel: string;
  progress: number;
}

function contentFor(feature: HeroFeature): HeroContent {
  if (feature.kind === 'series') {
    const s = feature.series;
    const meta = [
      s.year ? String(s.year) : '',
      s.season_count > 0 ? (s.season_count === 1 ? '1 season' : `${s.season_count} seasons`) : '',
    ].filter(Boolean);
    return {
      key: `series:${s.library_id}:${s.title}`,
      eyebrow: feature.eyebrow ?? 'Recently added',
      title: s.title,
      meta,
      rating: s.content_rating,
      tmdbRating: s.rating,
      tmdbVotes: s.rating_votes,
      externalRatings: s.external_ratings,
      pills: [formatResolution(s.video_width, s.video_height), formatHDRLabel(s.video_hdr)].filter(Boolean),
      dualAudio: Boolean(s.dual_audio),
      overview: s.overview,
      backdrop: s.backdrop_url || s.poster_url,
      primaryLabel: 'View series',
      progress: 0,
    };
  }
  const { item, progress } = feature;
  const isEpisode = item.kind === 'episode';
  const title = isEpisode ? item.series_title || item.title : item.title;
  const code = isEpisode ? episodeCode(item) : '';
  const resuming = Boolean(progress && progress.position_ms > 0 && !progress.completed);
  const total = progress && progress.duration_ms > 0 ? progress.duration_ms : item.duration_ms;
  const meta = [
    code,
    isEpisode && item.title !== title ? item.title : '',
    !isEpisode && item.year ? String(item.year) : '',
    resuming ? timeLabelFor(item, progress) : item.duration_ms > 0 ? formatDuration(item.duration_ms) : '',
  ].filter(Boolean);
  return {
    key: `item:${item.id}`,
    eyebrow: feature.eyebrow ?? (feature.isNextUp ? 'Next up' : resuming ? 'Continue watching' : 'Recently added'),
    title,
    meta,
    rating: item.content_rating,
    tmdbRating: item.rating,
    tmdbVotes: item.rating_votes,
    episode: isEpisode,
    externalRatings: item.external_ratings,
    pills: [formatResolution(item.video_width, item.video_height), formatHDRLabel(item.video_hdr)].filter(Boolean),
    dualAudio: Boolean(item.dual_audio),
    overview: item.overview,
    backdrop: item.backdrop_url || item.poster_url,
    primaryLabel: resuming ? 'Resume' : 'Play',
    progress: resuming && total > 0 ? Math.min(1, (progress?.position_ms ?? 0) / total) : 0,
  };
}

interface BackdropLayer {
  id: number;
  key: string;
  src?: string;
  ready: boolean;
  failed: boolean;
}

/**
 * Full-width Home backdrop with the featured title, the web twin of Apple TV's `HeroBannerView`.
 * The backdrop cross-fades when the feature changes; it fades to the page colour on the left and
 * at the bottom so the sidebar edge and the shelves below sit on plain canvas in both themes.
 */
export function HomeHero({ feature, onPlay, onOpenItem, onOpenSeries }: Props) {
  const c = contentFor(feature);
  const activeRatingSources = useActiveRatingSources();
  const showRatings = hasVisibleRating(c.tmdbRating, c.externalRatings, activeRatingSources, {
    votes: c.tmdbVotes,
    episode: c.episode,
  });

  // Keep the last visible backdrop underneath while the new one loads, then fade it in.
  // Each swap gets a fresh monotonic `id` as its React key so bouncing A -> B -> A always
  // mounts a new <img> (reusing an existing DOM node with the same src never re-fires onLoad).
  const [layers, setLayers] = useState<BackdropLayer[]>(() => [
    { id: 1, key: c.key, src: c.backdrop, ready: true, failed: false },
  ]);
  useEffect(() => {
    setLayers((prev) => {
      const top = prev[prev.length - 1];
      if (top && top.key === c.key && top.src === c.backdrop) return prev;
      const base = [...prev].reverse().find((l) => l.ready);
      const next: BackdropLayer = {
        id: (top?.id ?? 0) + 1,
        key: c.key,
        src: c.backdrop,
        ready: !c.backdrop,
        failed: false,
      };
      return base ? [base, next] : [next];
    });
  }, [c.key, c.backdrop]);

  const detailsHref = feature.kind === 'series' ? seriesPath(feature.series.library_id, feature.series.title) : itemPath(feature.item.id);
  const openDetails = () => (feature.kind === 'series' ? onOpenSeries(feature.series) : onOpenItem(feature.item));
  const isSeries = feature.kind === 'series';
  const primary = () => {
    if (feature.kind === 'item') onPlay(feature.item);
  };
  const primaryClass =
    'relative overflow-hidden inline-flex items-center gap-2.5 h-12 rounded-full bg-accent hover:bg-accent-hover text-on-accent text-[15px] font-semibold transition-colors';

  return (
    <section
      aria-label="Featured"
      // Cinema-dark in both themes: a light fade over dark artwork turns it a muddy grey.
      data-theme="dark"
      className="relative w-full h-[min(62vh,560px)] min-h-[380px] sm:min-h-[440px] overflow-hidden bg-canvas text-ink"
    >
      {layers.map((layer, i) => (
        <div
          key={layer.id}
          aria-hidden="true"
          className={`absolute inset-0 transition-opacity duration-500 ${layer.ready ? 'opacity-100' : 'opacity-0'}`}
          style={{ zIndex: i }}
        >
          {layer.src && !layer.failed ? (
            <img
              src={layer.src}
              alt=""
              decoding="async"
              onLoad={() =>
                setLayers((prev) => prev.map((l) => (l.id === layer.id ? { ...l, ready: true } : l)))
              }
              onError={() =>
                setLayers((prev) => prev.map((l) => (l.id === layer.id ? { ...l, ready: true, failed: true } : l)))
              }
              className="w-full h-full object-cover object-top"
            />
          ) : (
            <div className="w-full h-full bg-gradient-to-br from-elevated via-surface to-canvas" />
          )}
        </div>
      ))}
      {/* Phones stack the text at the bottom, so they swap the left fade for a second, denser
          pass of the bottom one, which keeps the small eyebrow legible over bright artwork. */}
      <div aria-hidden="true" className="absolute inset-0 z-10 hidden sm:block lune-scrim-left" />
      <div aria-hidden="true" className="absolute inset-0 z-10 lune-scrim-bottom" />
      <div aria-hidden="true" className="absolute inset-0 z-10 sm:hidden lune-scrim-bottom" />

      <div className="relative z-20 h-full max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-12 pb-10 sm:pb-14 flex flex-col justify-end">
        <div className="max-w-[640px] flex flex-col gap-3 sm:gap-4">
          <div className="text-xs font-semibold uppercase tracking-[0.06em] text-ink-secondary">{c.eyebrow}</div>
          <h1 className="text-4xl sm:text-5xl lg:text-6xl font-bold tracking-[-0.03em] leading-[1.08] pb-[0.06em] text-ink line-clamp-2">
            {c.title}
          </h1>
          <MetaLine
            className="text-sm text-ink-secondary tabular-nums"
            items={[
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
                <span className="px-1.5 py-0.5 rounded bg-surface/90 border border-tone/18 text-[11px] font-semibold text-ink tracking-wide">
                  {c.rating}
                </span>
              ),
              ...c.meta,
              ...c.pills.map((p) => (
                <span className="px-1.5 py-0.5 rounded-md border border-tone/25 text-[11px] font-semibold text-ink">{p}</span>
              )),
              c.dualAudio && (
                <span className="px-1.5 py-0.5 rounded-md border border-telemetry/40 text-[11px] font-semibold text-telemetry">
                  DUAL
                </span>
              ),
            ]}
          />
          {c.overview && (
            // max-sm:hidden, not "hidden sm:block": a display utility would override line-clamp's -webkit-box.
            <p className="max-sm:hidden text-base leading-relaxed text-ink-secondary line-clamp-3 max-w-[560px]">
              {c.overview}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2.5 mt-1">
            {isSeries ? (
              // A series has nothing to play from here, so its one button opens the series page.
              <AppLink href={detailsHref} onNavigate={openDetails} className={`${primaryClass} pl-6 pr-5`}>
                {c.primaryLabel}
                <ChevronRight className="w-[18px] h-[18px]" aria-hidden="true" />
              </AppLink>
            ) : (
              <>
                <button type="button" onClick={primary} className={`${primaryClass} pl-5 pr-6 cursor-pointer`}>
                  <Play className="w-[18px] h-[18px] fill-current" aria-hidden="true" />
                  {c.primaryLabel}
                  {c.progress > 0 && (
                    // Inset so the bar never meets the pill's rounded ends.
                    <span
                      aria-hidden="true"
                      className="absolute left-5 right-6 bottom-[7px] h-[3px] rounded-full bg-on-accent/15 overflow-hidden"
                    >
                      <span className="block h-full rounded-full bg-on-accent/55" style={{ width: `${c.progress * 100}%` }} />
                    </span>
                  )}
                </button>
                <AppLink
                  href={detailsHref}
                  onNavigate={openDetails}
                  className="inline-flex items-center gap-2 h-12 px-5 rounded-full bg-tone/[0.12] hover:bg-tone/[0.18] text-ink text-[15px] font-semibold transition-colors"
                >
                  <Info className="w-[18px] h-[18px]" aria-hidden="true" />
                  Details
                </AppLink>
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
