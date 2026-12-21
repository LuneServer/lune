import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import {
  formatDuration,
  formatResolution,
  type MediaItemSummary,
  type PlaybackProgress,
  type SeriesSummary,
} from '../lib/api';
import { formatHDRLabel } from '../lib/hdr';
import { formatEpisodeCode } from '../lib/episodeFormat';
import { artworkThumbUrl, prefetchItemDetail, prefetchSeriesDetail } from '../lib/prefetch';
import { AppLink, itemPath, seriesPath } from './AppLink';
import { LuneMark } from './LuneMark';
import { isEpisodeItem } from '../lib/ratingSources';
import { RatingBadges } from './RatingBadges';

/*
 * List view: one row per title, like a track list rather than a table. A small poster, the title
 * with its year, one line of facts and one of synopsis; the score and age rating on the right. Only
 * marks that set a title apart (4K, HDR, dual audio) are shown; ordinary 720p/1080p are not.
 * Rows have no box: a tint on hover and an inset hairline between them.
 */

const ROW =
  "group/row relative flex items-center gap-4 rounded-2xl px-2.5 py-2.5 hover:bg-tone/[0.06] focus-within:bg-tone/[0.06] transition-colors after:absolute after:left-[78px] after:right-3 after:bottom-0 after:h-px after:bg-tone/[0.08] last:after:hidden";

const MARK = 'px-1.5 py-0.5 rounded-md border text-[10px] font-semibold tracking-wide whitespace-nowrap';

function Thumb({ src, pct }: { src?: string; pct?: number }) {
  return (
    <div className="relative w-12 h-[72px] shrink-0 rounded-[10px] overflow-hidden bg-tone/[0.07] shadow-[0_8px_16px_-10px_rgba(0,0,0,0.6)]">
      {src ? (
        <img src={artworkThumbUrl(src, 160)} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
      ) : (
        <div className="w-full h-full flex items-center justify-center">
          <LuneMark alt="" className="w-5 h-5 opacity-30" />
        </div>
      )}
      {pct != null && pct > 0 && (
        <div className="absolute left-1 right-1 bottom-1 h-[3px] rounded-full bg-white/30 overflow-hidden">
          <div className="h-full bg-white" style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  );
}

function Marks({ width, height, hdr, dual }: { width?: number; height?: number; hdr?: string; dual?: boolean }) {
  const res = formatResolution(width, height);
  const hdrLabel = formatHDRLabel(hdr);
  const marks: ReactNode[] = [];
  if (res === '4K') marks.push(<span key="4k" className={`${MARK} border-tone/20 text-ink-secondary`}>4K</span>);
  if (hdrLabel) marks.push(<span key="hdr" className={`${MARK} border-tone/20 text-ink-secondary`}>{hdrLabel}</span>);
  if (dual) marks.push(<span key="dual" className={`${MARK} border-[#64D2FF]/35 text-telemetry`}>DUAL</span>);
  if (marks.length === 0) return null;
  return <span className="inline-flex items-center gap-1">{marks}</span>;
}

function Cert({ value }: { value?: string }) {
  if (!value) return null;
  return (
    <span className="px-1.5 py-px rounded border border-tone/25 text-[11px] font-semibold tabular-nums whitespace-nowrap text-ink-secondary">
      {value}
    </span>
  );
}

function RowBody({
  title,
  year,
  facts,
  summary,
  right,
}: {
  title: string;
  year?: number;
  facts: string;
  summary?: string;
  right: ReactNode;
}) {
  return (
    <>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2 min-w-0">
          <span className="text-[15px] font-semibold tracking-[-0.01em] text-ink truncate">{title}</span>
          {year && <span className="text-[13px] tabular-nums text-ink-secondary shrink-0">{year}</span>}
        </div>
        {facts && <div className="mt-0.5 text-[13px] tabular-nums text-ink-secondary truncate">{facts}</div>}
        {summary && <p className="hidden md:block mt-1 text-[13px] text-ink-muted truncate max-w-[72ch]">{summary}</p>}
      </div>
      <div className="hidden sm:flex items-center gap-3 shrink-0 tabular-nums">{right}</div>
    </>
  );
}

interface MediaListRowProps {
  item: MediaItemSummary;
  progress?: PlaybackProgress;
  progressPct?: number;
  onSelect: (item: MediaItemSummary) => void;
  onRemove?: (item: MediaItemSummary) => void;
  removeLabel?: string;
  /** Mouse rest or keyboard focus on the row: lets the page tint itself from this title's poster. */
  onPreview?: (item: MediaItemSummary) => void;
}

export function MediaListRow({
  item,
  progress,
  progressPct,
  onSelect,
  onRemove,
  removeLabel = 'Remove',
  onPreview,
}: MediaListRowProps) {
  const pct =
    progressPct !== undefined
      ? Math.min(100, Math.max(0, Math.round(progressPct)))
      : progress && progress.duration_ms > 0
        ? Math.min(100, Math.round((progress.position_ms / progress.duration_ms) * 100))
        : 0;

  const title = item.series_title ? item.series_title : item.title;
  const epCode = item.series_title ? formatEpisodeCode(item) : '';
  const episodeTag = item.series_title && epCode ? `${epCode} · ${item.title}` : '';
  const facts = [
    episodeTag || (item.genres ?? []).slice(0, 2).join(', '),
    item.duration_ms >= 60_000 ? formatDuration(item.duration_ms) : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div
      className={ROW}
      onPointerEnter={(e) => {
        if (e.pointerType !== 'mouse') return;
        onPreview?.(item);
        void prefetchItemDetail(item.id);
      }}
      onFocus={() => {
        onPreview?.(item);
        void prefetchItemDetail(item.id);
      }}
    >
      <AppLink
        href={itemPath(item.id)}
        onNavigate={() => onSelect(item)}
        className="flex flex-1 items-center gap-4 min-w-0 text-left cursor-pointer focus-visible:outline-none"
      >
        <Thumb src={item.poster_url} pct={pct} />
        <RowBody
          title={title}
          year={item.series_title ? undefined : item.year}
          facts={facts}
          summary={episodeTag ? undefined : item.overview}
          right={
            <>
              <Marks width={item.video_width} height={item.video_height} hdr={item.video_hdr} dual={item.dual_audio} />
              <Cert value={item.content_rating} />
              <span className="min-w-[88px] flex justify-end">
                <RatingBadges
                  rating={item.rating}
                  externalRatings={item.external_ratings}
                  ratingVotes={item.rating_votes}
                  episode={isEpisodeItem(item)}
                />
              </span>
            </>
          }
        />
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
          className="shrink-0 w-8 h-8 rounded-full text-ink-secondary hover:text-white hover:bg-danger flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50"
        >
          <X className="w-4 h-4" />
        </button>
      )}
    </div>
  );
}

interface SeriesListRowProps {
  series: SeriesSummary;
  onSelect: (series: SeriesSummary) => void;
  /** Mouse rest or keyboard focus on the row: lets the page tint itself from this series' poster. */
  onPreview?: (series: SeriesSummary) => void;
}

export function SeriesListRow({ series, onSelect, onPreview }: SeriesListRowProps) {
  const facts = [
    (series.genres ?? []).slice(0, 2).join(', '),
    series.season_count > 1
      ? `${series.season_count} seasons`
      : `${series.episode_count} ${series.episode_count === 1 ? 'episode' : 'episodes'}`,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div
      className={ROW}
      onPointerEnter={(e) => {
        if (e.pointerType !== 'mouse') return;
        onPreview?.(series);
        void prefetchSeriesDetail(series.library_id, series.title);
      }}
      onFocus={() => {
        onPreview?.(series);
        void prefetchSeriesDetail(series.library_id, series.title);
      }}
    >
      <AppLink
        href={seriesPath(series.library_id, series.title)}
        onNavigate={() => onSelect(series)}
        className="flex flex-1 items-center gap-4 min-w-0 text-left cursor-pointer focus-visible:outline-none"
      >
        <Thumb src={series.poster_url} />
        <RowBody
          title={series.title}
          year={series.year}
          facts={facts}
          summary={series.overview}
          right={
            <>
              <Marks width={series.video_width} height={series.video_height} hdr={series.video_hdr} dual={series.dual_audio} />
              <Cert value={series.content_rating} />
              <span className="min-w-[88px] flex justify-end">
                <RatingBadges rating={series.rating} externalRatings={series.external_ratings} ratingVotes={series.rating_votes} />
              </span>
            </>
          }
        />
      </AppLink>
    </div>
  );
}
