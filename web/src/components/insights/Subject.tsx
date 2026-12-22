import { useEffect, useMemo, useState } from 'react';
import { api, subjectFilters, type InsightSubject, type PlaybackHistoryEntry } from '../../lib/api';
import { episodeLabel } from '../../lib/playbackFormat';
import { Poster } from '../Poster';

/*
 * What the drill-down pages of Console › Insights and History have in common: naming the user or
 * title they are about.
 */

/** Callers rebuild the subject on every render; this keeps one object for as long as it means the same. */
export function useStableSubject<T extends InsightSubject | undefined>(subject: T): T {
  const key = JSON.stringify(subject);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => subject, [key]);
}

export interface SubjectBounds {
  first?: PlaybackHistoryEntry;
  last?: PlaybackHistoryEntry;
}

/**
 * The subject's first and latest sessions ever, which name it and bound its history; null while they
 * load. History rows keep their titles and names after an item or user is removed, so this works for
 * those too.
 */
export function useSubjectBounds(admin: boolean, subject: InsightSubject | undefined): SubjectBounds | null {
  const [bounds, setBounds] = useState<SubjectBounds | null>(null);
  useEffect(() => {
    let cancelled = false;
    setBounds(null);
    if (!subject) return;
    const list = admin ? api.adminListPlaybackHistory : api.listPlaybackHistory;
    const f = subjectFilters(subject);
    Promise.all([list(f, { limit: 1, sort: 'date', order: 'asc' }), list(f, { limit: 1, sort: 'date', order: 'desc' })])
      .then(([a, b]) => !cancelled && setBounds({ first: a.entries[0], last: b.entries[0] }))
      .catch(() => !cancelled && setBounds({}));
    return () => {
      cancelled = true;
    };
  }, [admin, subject]);
  return bounds;
}

function shortDate(iso?: string): string {
  return iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
}

/** "First played 4 Dec 2026 · last played 19 Dec 2026" */
export function playedSpan(bounds: SubjectBounds | null): string {
  const since = shortDate(bounds?.first?.started_at);
  const last = shortDate(bounds?.last?.ended_at);
  return since ? `First played ${since}${last && last !== since ? ` · last played ${last}` : ''}` : '';
}

/** The item whose poster stands for a title. */
export function subjectPosterItem(subject: InsightSubject, bounds: SubjectBounds | null): string {
  if (subject.kind === 'user') return '';
  return bounds?.last?.item_id ?? bounds?.first?.item_id ?? (subject.kind === 'item' ? subject.itemId : '');
}

/** Heading for a film, episode or series: poster, name, and when it was first and last played. */
export function TitleHeading({
  subject,
  bounds,
}: {
  subject: Exclude<InsightSubject, { kind: 'user' }>;
  bounds: SubjectBounds | null;
}) {
  const sample = bounds?.last ?? bounds?.first;
  const isSeries = subject.kind === 'series';
  const title = isSeries ? subject.title : sample?.title;
  const context = isSeries
    ? 'Series'
    : sample?.kind === 'episode'
      ? [sample.series_title, episodeLabel(sample.season_number, sample.episode_number)].filter(Boolean).join(' · ')
      : sample?.year
        ? String(sample.year)
        : '';
  return (
    <div className="flex items-center gap-4 min-w-0">
      <Poster itemId={subjectPosterItem(subject, bounds)} className="w-16 aspect-[2/3] !rounded-xl shadow-[0_14px_28px_-14px_rgba(0,0,0,0.55)]" />
      <div className="min-w-0">
        <h1 className="text-[28px] sm:text-[36px] font-bold tracking-[-0.035em] leading-[1.05] text-ink truncate">
          {title || (bounds ? 'Unknown title' : '\u00A0')}
        </h1>
        <p className="text-[15px] leading-snug text-ink-secondary mt-1 text-pretty">
          {[context, playedSpan(bounds)].filter(Boolean).join(' · ') || '\u00A0'}
        </p>
      </div>
    </div>
  );
}
