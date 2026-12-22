import { useState, type ReactNode } from 'react';
import type { InsightSubject, PlaybackStats } from '../../lib/api';
import { formatWatched } from '../../lib/playbackFormat';
import {
  Bars,
  Panel,
  WatchTimeChart,
  change,
  changePts,
  pctLabel,
  plural,
  rate,
  sameSubject,
  titleRow,
  titleStatSubject,
} from '../insights/InsightPanels';
import { Poster } from '../Poster';

const TOP = 5;

/** The viewer's own habits, beside the diary: when, what, and how much. */
export function HistoryInsights({
  stats,
  prior,
  subject,
  onOpenTitle,
}: {
  stats: PlaybackStats;
  /** The range the figures are compared with, e.g. "prior 30 days"; '' for none. */
  prior: string;
  subject?: InsightSubject;
  onOpenTitle: (s: InsightSubject) => void;
}) {
  const [all, setAll] = useState(false);
  const inSeries = subject?.kind === 'series';
  const top = subject?.kind === 'item' ? [] : stats.top_titles;
  const prev = prior ? stats.previous : undefined;
  const figures: [string, string, { text: string } | undefined][] = [
    ['Plays', String(stats.plays), change(stats.plays, prev?.plays)],
    ['Watch time', formatWatched(stats.watched_ms), change(stats.watched_ms, prev?.watched_ms)],
    ['Average play', formatWatched(stats.avg_session_ms), change(stats.avg_session_ms, prev?.avg_session_ms)],
    [
      'Finished',
      pctLabel(stats.completed_plays, stats.plays),
      prev && prev.plays > 0
        ? changePts(rate(stats.completed_plays, stats.plays), rate(prev.completed_plays, prev.plays))
        : undefined,
    ],
  ];
  const compared = figures.some(([, , delta]) => delta);
  const footer: ReactNode = (
    <dl className="pt-1 space-y-1.5 text-[13px] tabular-nums">
      {figures.map(([label, value, delta]) => (
        <div key={label} className="flex items-baseline gap-3">
          <dt className="flex-1 text-ink-secondary">{label}</dt>
          <dd className="font-medium text-ink">{value}</dd>
          {compared && <dd className="w-[4.75rem] text-right text-ink-secondary">{delta?.text}</dd>}
        </div>
      ))}
      {compared && <p className="pt-0.5 text-xs text-ink-secondary">Compared with the {prior}</p>}
    </dl>
  );

  return (
    // In two columns the short panels stack beside Most watched, each as tall as what it holds.
    <div className="grid gap-4 md:max-xl:grid-cols-2 md:max-xl:grid-rows-[auto_1fr] md:max-xl:items-start">
      {stats.heatmap.some((r) => r.some((n) => n > 0)) && (
        <Panel title="When you watch">
          <HourMap grid={stats.heatmap} />
        </Panel>
      )}
      {top.length > 0 && (
        <Panel title={inSeries ? 'Most watched episodes' : 'Most watched'} className="md:max-xl:row-span-2">
          <Bars
            rows={(all ? top : top.slice(0, TOP)).map((t) => {
              const target = titleStatSubject(t);
              const { label, sub } = titleRow(t, inSeries);
              return {
                key: `${t.kind}:${t.library_id}:${t.item_id}:${t.title}`,
                label,
                sub: [sub, t.plays > 1 ? plural(t.plays, 'play') : ''].filter(Boolean).join(' · '),
                value: t.watched_ms,
                detail: formatWatched(t.watched_ms),
                lead: <Poster itemId={t.item_id} className="w-[34px] aspect-[2/3] !rounded-lg" />,
                onSelect: sameSubject(target, subject) ? undefined : () => onOpenTitle(target),
                selectHint: `Your history with ${label}`,
              };
            })}
          />
          {top.length > TOP && (
            <button
              type="button"
              aria-expanded={all}
              onClick={() => setAll((v) => !v)}
              className="lune-hit relative text-[13px] font-medium text-ink-secondary hover:text-ink cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50"
            >
              {all ? 'Show fewer' : `Show all ${top.length}`}
            </button>
          )}
        </Panel>
      )}
      {stats.daily.length > 1 ? (
        <WatchTimeChart daily={stats.daily} footer={footer} />
      ) : (
        <Panel title="Watch time">{footer}</Panel>
      )}
    </div>
  );
}

/** Monday first; the server sends Sunday first. */
const WEEK = [
  ['M', 'Monday', 1],
  ['T', 'Tuesday', 2],
  ['W', 'Wednesday', 3],
  ['T', 'Thursday', 4],
  ['F', 'Friday', 5],
  ['S', 'Saturday', 6],
  ['S', 'Sunday', 0],
] as const;
const HOURS = [0, 6, 12, 18, 23];
const hour = (h: number) => `${String(h).padStart(2, '0')}:00`;

/** Plays by weekday and hour: the darker the square, the more were started then. */
function HourMap({ grid }: { grid: number[][] }) {
  let peak = { n: 0, day: '', h: 0 };
  for (const [, day, d] of WEEK) grid[d].forEach((n, h) => n > peak.n && (peak = { n, day, h }));
  return (
    <div role="img" aria-label={`Plays by day and hour. Busiest: ${peak.day} at ${hour(peak.h)}, ${plural(peak.n, 'play')}.`}>
      <div className="grid gap-[3px]" style={{ gridTemplateColumns: '1rem repeat(24, minmax(0, 1fr))' }}>
        {WEEK.map(([letter, day, d]) => (
          <div key={day} className="contents">
            <span className="self-center text-[11px] leading-none text-ink-secondary">{letter}</span>
            {grid[d].map((n, h) => (
              <span
                key={h}
                title={`${day} ${hour(h)}: ${plural(n, 'play')}`}
                className={`h-3.5 rounded-[3px] ${n > 0 ? 'bg-ink' : 'bg-tone/[0.07]'}`}
                style={n > 0 ? { opacity: 0.22 + 0.7 * (n / peak.n) } : undefined}
              />
            ))}
          </div>
        ))}
        <span />
        {Array.from({ length: 24 }, (_, h) => (
          <span key={h} className="relative h-4 text-[11px] text-ink-secondary tabular-nums">
            {HOURS.includes(h) && (
              <span className={`absolute top-1 ${h === 23 ? 'right-0' : 'left-0'}`}>{String(h).padStart(2, '0')}</span>
            )}
          </span>
        ))}
      </div>
    </div>
  );
}
