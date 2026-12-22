import { ArrowLeft, ExternalLink } from 'lucide-react';
import type { InsightSubject, PlaybackHistoryEntry } from '../lib/api';
import { BAR_PILL } from './detail/DetailTabs';
import { TitleHeading, playedSpan, useStableSubject, useSubjectBounds } from './insights/Subject';
import { ProfileAvatar } from './ProfileAvatar';
import { WatchInsights } from './WatchInsights';

interface Props {
  subject: InsightSubject;
  /** Label of the page Back returns to. */
  backLabel: string;
  onBack: () => void;
  onOpenUser?: (userId: string) => void;
  onOpenTitle: (subject: InsightSubject) => void;
  /** Opens the subject's library page (item or series). */
  onOpenInLibrary?: (subject: InsightSubject, entry: PlaybackHistoryEntry) => void;
}

/**
 * Console insights for one user or one title: a header naming the subject, then the insights view
 * pinned to it.
 */
export function InsightsDetail({ subject, backLabel, onBack, onOpenUser, onOpenTitle, onOpenInLibrary }: Props) {
  const stable = useStableSubject(subject);
  const bounds = useSubjectBounds(true, stable);
  const sample = bounds?.last ?? bounds?.first;

  return (
    <div className="relative space-y-7">
      <div className="relative space-y-5">
        <button type="button" onClick={onBack} className={`${BAR_PILL} !h-9 !px-3.5 !text-sm !font-medium`}>
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          {backLabel}
        </button>
        <div className="flex flex-wrap items-center justify-between gap-4">
          {stable.kind === 'user' ? (
            <div className="flex items-center gap-4 min-w-0">
              <ProfileAvatar
                displayName={sample?.display_name}
                username={sample?.username}
                avatarUrl={sample?.avatar_url}
                avatarIcon={sample?.avatar_icon}
                size="lg"
              />
              <div className="min-w-0">
                <h1 className="text-[28px] sm:text-[36px] font-bold tracking-[-0.035em] leading-[1.05] text-ink truncate">
                  {sample?.display_name || sample?.username || (bounds ? 'Unknown user' : '\u00A0')}
                </h1>
                <p className="text-[15px] text-ink-secondary mt-1 leading-snug text-pretty">
                  {[sample?.username && sample.display_name ? `@${sample.username}` : '', playedSpan(bounds)]
                    .filter(Boolean)
                    .join(' · ') || '\u00A0'}
                </p>
              </div>
            </div>
          ) : (
            <TitleHeading subject={stable} bounds={bounds} />
          )}
          {stable.kind !== 'user' && onOpenInLibrary && sample && (
            <button type="button" onClick={() => onOpenInLibrary(stable, sample)} className={BAR_PILL}>
              <ExternalLink className="w-4 h-4" aria-hidden="true" />
              {stable.kind === 'series' ? 'Open series' : 'Open title'}
            </button>
          )}
        </div>
      </div>
      <WatchInsights key={JSON.stringify(stable)} subject={stable} onOpenUser={onOpenUser} onOpenTitle={onOpenTitle} />
    </div>
  );
}
