import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ExternalLink } from 'lucide-react';
import { api, subjectFilters, type InsightSubject, type PlaybackHistoryEntry } from '../lib/api';
import { episodeLabel } from '../lib/playbackFormat';
import { Poster } from './Poster';
import { ProfileAvatar } from './ProfileAvatar';
import { WatchInsights } from './WatchInsights';

interface Props {
  scope: 'admin' | 'me';
  subject: InsightSubject;
  /** Label of the page Back returns to, e.g. "Insights". */
  backLabel: string;
  onBack: () => void;
  onOpenUser?: (userId: string) => void;
  onOpenTitle: (subject: InsightSubject) => void;
  /** Opens the subject's library page (item or series). */
  onOpenInLibrary?: (subject: InsightSubject, entry: PlaybackHistoryEntry) => void;
}

function shortDate(iso?: string): string {
  return iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
}

/** Insights for one user or one title: a header naming the subject, then the shared insights view
 * pinned to it. */
export function InsightsDetail({ scope, subject, backLabel, onBack, onOpenUser, onOpenTitle, onOpenInLibrary }: Props) {
  // The first and latest sessions (all time) name the subject and bound its history. History rows
  // keep their titles and names after an item or user is removed, so this works for both.
  const [bounds, setBounds] = useState<{ first?: PlaybackHistoryEntry; last?: PlaybackHistoryEntry } | null>(null);
  // Callers rebuild subject on every render; key the loads on its value instead.
  const subjectKey = JSON.stringify(subject);
  const stable = useMemo(() => JSON.parse(subjectKey) as InsightSubject, [subjectKey]);

  useEffect(() => {
    let cancelled = false;
    setBounds(null);
    const list = scope === 'admin' ? api.adminListPlaybackHistory : api.listPlaybackHistory;
    const f = subjectFilters(stable);
    Promise.all([list(f, { limit: 1, sort: 'date', order: 'asc' }), list(f, { limit: 1, sort: 'date', order: 'desc' })])
      .then(([a, b]) => !cancelled && setBounds({ first: a.entries[0], last: b.entries[0] }))
      .catch(() => !cancelled && setBounds({}));
    return () => {
      cancelled = true;
    };
  }, [scope, stable]);

  const sample = bounds?.last ?? bounds?.first;
  const since = shortDate(bounds?.first?.started_at);
  const lastSeen = shortDate(bounds?.last?.ended_at);
  const span = since ? `First played ${since}${lastSeen && lastSeen !== since ? ` · last played ${lastSeen}` : ''}` : '';

  let header = null;
  if (subject.kind === 'user') {
    const name = sample?.display_name || sample?.username || (bounds ? 'Unknown user' : '');
    header = (
      <div className="flex items-center gap-4 min-w-0">
        <ProfileAvatar
          displayName={sample?.display_name}
          username={sample?.username}
          avatarUrl={sample?.avatar_url}
          avatarIcon={sample?.avatar_icon}
          size="lg"
        />
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold text-ink tracking-tight truncate">{name || ' '}</h1>
          <p className="text-sm text-ink-secondary mt-0.5 truncate">
            {[sample?.username && sample.display_name ? `@${sample.username}` : '', span].filter(Boolean).join(' · ') || ' '}
          </p>
        </div>
      </div>
    );
  } else {
    const isSeries = subject.kind === 'series';
    const isEpisode = !isSeries && sample?.kind === 'episode';
    const title = isSeries ? subject.title : isEpisode ? sample?.title : sample?.title;
    const context = isSeries
      ? 'Series'
      : isEpisode
        ? [sample?.series_title, episodeLabel(sample?.season_number, sample?.episode_number)].filter(Boolean).join(' · ')
        : sample?.year
          ? String(sample.year)
          : '';
    header = (
      <div className="flex items-center gap-4 min-w-0">
        <Poster itemId={sample?.item_id ?? (subject.kind === 'item' ? subject.itemId : '')} className="w-14 aspect-[2/3]" />
        <div className="min-w-0">
          {context && <div className="text-[13px] font-medium text-ink-secondary truncate">{context}</div>}
          <h1 className="text-2xl font-semibold text-ink tracking-tight truncate">{title || (bounds ? 'Unknown title' : ' ')}</h1>
          <p className="text-sm text-ink-secondary mt-0.5 truncate">{span || ' '}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="space-y-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-sm text-ink-secondary hover:text-ink cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          {backLabel}
        </button>
        <div className="flex flex-wrap items-center justify-between gap-4">
          {header}
          {subject.kind !== 'user' && onOpenInLibrary && sample && (
            <button
              type="button"
              onClick={() => onOpenInLibrary(subject, sample)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-surface hover:bg-elevated border border-hairline text-sm font-medium text-ink h-9 px-3 transition-colors cursor-pointer"
            >
              <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              {subject.kind === 'series' ? 'Open series' : 'Open title'}
            </button>
          )}
        </div>
      </div>
      <WatchInsights key={subjectKey} scope={scope} subject={stable} onOpenUser={onOpenUser} onOpenTitle={onOpenTitle} />
    </div>
  );
}
