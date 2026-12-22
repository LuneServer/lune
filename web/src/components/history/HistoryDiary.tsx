import { useMemo, useState } from 'react';
import { Check, Play } from 'lucide-react';
import type { InsightSubject, PlaybackHistoryEntry } from '../../lib/api';
import { diaryDays, outcomeOf, type DiaryRow } from '../../lib/historyDiary';
import { MODE_LABEL, episodeLabel, formatWatched, mbps, videoSummary } from '../../lib/playbackFormat';
import { artworkSrcSet, artworkThumbUrl, prefetchPlayer } from '../../lib/prefetch';
import { AppLink, itemPath } from '../AppLink';
import { FadeInImg } from '../FadeInImg';
import { LuneMark } from '../LuneMark';
import { BAR_PILL } from '../detail/DetailTabs';

interface Actions {
  onOpen: (e: PlaybackHistoryEntry) => void;
  /** `fromMS` is set when the server has no resume point of its own. */
  onResume: (e: PlaybackHistoryEntry, fromMS?: number) => void;
  /** Every play of one title. */
  onOpenPlays: (e: PlaybackHistoryEntry) => void;
}

/**
 * Plays grouped by day, each with its picture and what to do next. On a title's own page (`subject`)
 * every play has its own row, with the device and stream it used.
 */
export function HistoryDiary({
  entries,
  daily,
  subject,
  ...actions
}: {
  entries: PlaybackHistoryEntry[];
  /** Watch time per day over the whole range: a day may have more plays than have loaded. */
  daily: Map<string, number>;
  subject?: InsightSubject;
} & Actions) {
  const days = useMemo(() => diaryDays(entries, !subject), [entries, subject]);
  return (
    <div className="space-y-9">
      {days.map(({ key: day, label, items: rows }) => (
        <section key={day} aria-labelledby={`day-${day}`}>
          <h2 id={`day-${day}`} className="flex items-baseline gap-2.5 text-lg font-semibold tracking-[-0.02em] text-ink">
            {label}
            <span className="text-[13px] font-normal tracking-normal text-ink-secondary tabular-nums">
              {formatWatched(daily.get(day) || rows.reduce((n, r) => n + r.watched_ms, 0))}
            </span>
          </h2>
          <ul className="mt-1.5">
            {rows.map((row) => (
              <Row key={row.key} row={row} subject={subject} {...actions} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function Row({ row, subject, onOpen, onResume, onOpenPlays }: { row: DiaryRow; subject?: InsightSubject } & Actions) {
  const { entry: e, plays } = row;
  const outcome = outcomeOf(e);
  const isEpisode = e.kind === 'episode' && Boolean(e.series_title);
  const inSeries = subject?.kind === 'series';
  const title = isEpisode && !inSeries ? e.series_title! : e.title;
  const stream = [e.client_name, e.mode ? (MODE_LABEL[e.mode] ?? e.mode) : '', videoSummary({ ...e, mode: undefined }), mbps(e.bitrate)]
    .filter((part): part is string => Boolean(part))
    // Lines break between the parts, not inside "25.0 Mbps".
    .map((part) => part.replace(/ /g, '\u00A0'))
    .join(' · ');
  const episode = isEpisode
    ? [episodeLabel(e.season_number, e.episode_number), inSeries ? '' : e.title].filter(Boolean).join(' · ')
    : '';
  const second = subject?.kind === 'item' ? stream : inSeries ? [episode, stream].filter(Boolean).join(' · ') : episode || (e.year ? String(e.year) : '');
  const time = new Date(e.started_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const gone = outcome.kind === 'gone';
  // A title's own page lists each play in full.
  const address = subject ? e.client_ip || (e.network === 'local' ? 'Local' : e.network === 'remote' ? 'Remote' : '') : '';

  // Diary rows are all the same height, so rows the browser skips drawing still measure right and Back
  // lands on the same one. A title's own page has more to say about each play, so its rows grow to fit.
  return (
    <li
      className={`group relative grid grid-cols-[124px_minmax(0,1fr)_auto] sm:grid-cols-[176px_minmax(0,1fr)_auto] items-center gap-3.5 sm:gap-[18px] border-b border-tone/[0.07] last:border-b-0 ${
        subject ? 'min-h-24 sm:min-h-[124px] py-2' : 'h-24 sm:h-[124px] [content-visibility:auto] [overflow-clip-margin:24px]'
      }`}
    >
      <Still e={e} pct={outcome.kind === 'resume' ? outcome.pct : 0} />
      <div className="min-w-0">
        <h3 className="text-[15px] sm:text-[17px] font-semibold tracking-[-0.01em] text-ink truncate">
          {gone ? (
            title
          ) : (
            // The link covers the whole row; the buttons sit above it.
            <AppLink
              href={itemPath(e.item_id)}
              onNavigate={() => onOpen(e)}
              className="group-hover:underline underline-offset-4 decoration-tone/40 focus-visible:outline-none after:absolute after:inset-0 after:rounded-2xl focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ink/60"
            >
              {title}
            </AppLink>
          )}
        </h3>
        {second && <p className={`mt-0.5 text-[13px] sm:text-[15px] text-ink-secondary ${subject ? 'leading-snug' : 'truncate'}`}>{second}</p>}
        <p className={`mt-1 sm:mt-1.5 text-[13px] text-ink-secondary tabular-nums ${subject ? 'leading-snug' : 'truncate'}`}>
          {time} ·{' '}
          {plays > 1 && (
            <>
              <button
                type="button"
                onClick={() => onOpenPlays(e)}
                className="relative z-10 underline underline-offset-[3px] decoration-tone/30 hover:text-ink hover:decoration-current cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/60"
              >
                {plays} plays
              </button>
              ,{' '}
            </>
          )}
          {formatWatched(row.watched_ms)}
          {address && (
            <>
              {' · '}
              <span className="inline-block">{address}</span>
            </>
          )}
        </p>
        {gone && <p className="mt-0.5 text-[13px] text-ink-secondary truncate">No longer in your library</p>}
      </div>
      {outcome.kind === 'finished' && (
        <span className="flex items-center gap-1.5 pr-1 text-[13px] text-ink-secondary">
          <Check className="w-[15px] h-[15px]" aria-hidden="true" />
          <span className="sr-only sm:not-sr-only">Finished</span>
        </span>
      )}
      {outcome.kind === 'resume' && (
        <button
          type="button"
          onPointerEnter={() => prefetchPlayer()}
          onFocus={() => prefetchPlayer()}
          onClick={() => onResume(e, outcome.fromMS)}
          aria-label={`Resume ${title}${isEpisode && !inSeries ? ` ${episodeLabel(e.season_number, e.episode_number)}` : ''}`}
          className={`${BAR_PILL} z-10 !h-11 !w-11 !px-0 justify-center sm:!w-auto sm:!px-5`}
        >
          <Play className="w-[15px] h-[15px] fill-current" aria-hidden="true" />
          <span className="sr-only sm:not-sr-only">Resume</span>
        </button>
      )}
    </li>
  );
}

/** The title's own picture; without one, its poster over a blur of itself. */
function Still({ e, pct }: { e: PlaybackHistoryEntry; pct: number }) {
  // An address can outlive its picture (artwork cleared, or never fetched): try the poster then.
  const [broken, setBroken] = useState(false);
  const still = broken ? undefined : e.item?.backdrop_url;
  const poster = e.item?.poster_url;
  return (
    <div className="relative aspect-video overflow-hidden rounded-[14px] bg-tone/[0.07]" aria-hidden="true">
      {!still && !poster && (
        <span className="absolute inset-0 grid place-items-center">
          <LuneMark alt="" className="w-7 h-7 opacity-25" />
        </span>
      )}
      {!still && poster && (
        <img
          src={artworkThumbUrl(poster, 160)}
          alt=""
          loading="lazy"
          className="absolute inset-0 w-full h-full object-cover scale-125 blur-xl opacity-70"
        />
      )}
      {(still || poster) && (
        <FadeInImg
          key={still ? 'still' : 'poster'}
          onError={() => still && setBroken(true)}
          src={artworkThumbUrl((still || poster)!, 360)}
          srcSet={artworkSrcSet((still || poster)!, [360, 720])}
          sizes="(min-width: 640px) 176px, 124px"
          alt=""
          loading="lazy"
          decoding="async"
          className={`relative w-full h-full ${still ? 'object-cover' : 'object-contain'}`}
        />
      )}
      {pct > 0 && (
        <span className="absolute inset-x-2.5 bottom-2.5 h-1 rounded-full bg-white/30 overflow-hidden">
          <span className="block h-full rounded-full bg-white" style={{ width: `${pct}%` }} />
        </span>
      )}
    </div>
  );
}
