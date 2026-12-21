import { useEffect, useState } from 'react';
import { ArrowRight, X } from 'lucide-react';
import { formatWatched, nowPlayingSummary, noVideoTranscodePct, playbackMix, type PlaybackMixPart } from '../../lib/playbackFormat';
import { NowPlaying } from './NowPlaying';
import {
  api,
  formatUptime,
  type PlaybackStats,
  type ActiveStream,
  type AdminUser,
  type AuditEvent,
  type HealthStatus,
  type Invite,
  type Library,
  scanPercent,
} from '../../lib/api';
import type { ConsoleSection } from '../AdminConsole';
import { formatEventTime, getEventMeta, serverNeedsAttention, type ConsoleAlert } from './auditUtils';
import { PANEL, PanelHeader, StatusDot, TEXT_LINK } from './ui';
import { getCacheEpoch, viewCache } from '../../lib/cache';
import { CompactRowsSkeleton } from '../LoadingSkeleton';

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function PlaybackMixDetail({ mix }: { mix: PlaybackMixPart[] }) {
  return (
    <>
      <div className="flex items-center gap-2.5 text-[13px] text-ink-secondary">
        of plays
        <div aria-hidden="true" className="flex-1 flex h-1.5 min-w-8 rounded-full overflow-hidden bg-tone/[0.08] gap-px">
          {mix
            .filter((p) => p.plays > 0)
            .map((p) => (
              <div key={p.mode} className={`${p.color} min-w-[3px]`} style={{ flexGrow: p.pct, flexBasis: 0 }} />
            ))}
        </div>
      </div>
      <ul className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[12px] text-ink-secondary tabular-nums">
        {mix.map((p) => (
          <li key={p.mode} className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span aria-hidden="true" className={`w-1.5 h-1.5 rounded-full ${p.color}`} />
            {p.label} {p.pct}%
          </li>
        ))}
      </ul>
    </>
  );
}

/** Last seven days in four numbers; the full breakdown lives in Console › Insights. */
function WeekDigest({ onNavigate }: { onNavigate: (section: ConsoleSection) => void }) {
  const [stats, setStats] = useState<PlaybackStats | null>(() => viewCache.getAdminWeekStats() ?? null);
  useEffect(() => {
    if (viewCache.isAdminWeekStatsFresh()) return;
    let cancelled = false;
    const epoch = getCacheEpoch();
    api
      .adminGetPlaybackStats({ days: 7 })
      .then((res) => {
        viewCache.setAdminWeekStats(res, epoch);
        if (!cancelled) setStats(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const mix = playbackMix(stats?.by_mode ?? []);
  const top = stats?.top_titles?.[0];
  const topUser = stats?.by_user?.[0];
  const cells: { label: string; value: string; detail?: React.ReactNode }[] = stats
    ? [
        { label: 'Watch time', value: formatWatched(stats.watched_ms), detail: plural(stats.plays, 'play') },
        {
          label: 'No video transcoding',
          value: mix ? `${noVideoTranscodePct(mix)}%` : '–',
          detail: mix ? <PlaybackMixDetail mix={mix} /> : 'Playback type not recorded',
        },
        { label: 'Most watched', value: top?.title ?? '–', detail: top ? formatWatched(top.watched_ms) : undefined },
        {
          label: 'Most active',
          value: topUser ? topUser.display_name || topUser.username : '–',
          detail: topUser ? formatWatched(topUser.watched_ms) : undefined,
        },
      ]
    : [];

  return (
    <section aria-labelledby="console-week" className={`${PANEL} p-5 sm:p-6`}>
      <PanelHeader
        id="console-week"
        title="This week"
        actions={
          <button type="button" onClick={() => onNavigate('insights')} className={TEXT_LINK}>
            Insights
            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        }
      />
      {!stats ? (
        <div aria-busy="true" className="grid grid-cols-2 gap-x-6 gap-y-5">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="space-y-2">
              <div className="h-3 w-20 rounded bg-tone/[0.08]" />
              <div className="h-5 w-24 rounded bg-tone/[0.1]" />
            </div>
          ))}
        </div>
      ) : stats.plays === 0 ? (
        <p className="text-sm text-ink-secondary">Nothing has been watched in the last seven days.</p>
      ) : (
        <dl className="grid grid-cols-2 gap-x-6 gap-y-5">
          {cells.map((c) => (
            <div key={c.label} className="min-w-0">
              <dt className="text-[13px] text-ink-secondary">{c.label}</dt>
              <dd className="text-[19px] font-semibold tracking-[-0.015em] text-ink tabular-nums truncate mt-0.5">
                {c.value}
              </dd>
              {c.detail &&
                (typeof c.detail === 'string' ? (
                  <dd className="text-[13px] text-ink-secondary tabular-nums truncate">{c.detail}</dd>
                ) : (
                  <dd>{c.detail}</dd>
                ))}
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

interface Props {
  health: HealthStatus | null;
  libraries: Library[];
  librariesLoading?: boolean;
  telemetryLoaded?: boolean;
  streams: ActiveStream[];
  /** Server-wide Transcoding setting (and FFmpeg); off means every stream plays the original. */
  transcodingEnabled: boolean;
  events: AuditEvent[];
  users: AdminUser[];
  invites: Invite[];
  alerts: ConsoleAlert[];
  stoppingStreamId: string;
  onStopStream: (sessionId: string) => void;
  onDismissAlerts: (ids: string[]) => void;
  onNavigate: (section: ConsoleSection) => void;
}

/** One column of the status band: a label, the answer, one line of detail. */
function StatusCell({
  label,
  children,
  detail,
  onOpen,
}: {
  label: string;
  children: React.ReactNode;
  detail: React.ReactNode;
  onOpen?: () => void;
}) {
  const body = (
    <>
      <div className="text-[13px] text-ink-secondary">{label}</div>
      <div className="mt-1 flex items-center gap-2 text-[22px] font-semibold tracking-[-0.02em] text-ink tabular-nums">
        {children}
      </div>
      <div className="mt-1 text-[13px] text-ink-secondary tabular-nums truncate">{detail}</div>
    </>
  );
  const cell = 'min-w-0 px-5 sm:px-6 py-5 text-left';
  return onOpen ? (
    <button
      type="button"
      onClick={onOpen}
      className={`${cell} group hover:bg-tone/[0.04] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-tone/55`}
    >
      {body}
    </button>
  ) : (
    <div className={cell}>{body}</div>
  );
}

export function ConsoleOverview({
  health,
  libraries,
  librariesLoading = false,
  telemetryLoaded = true,
  streams,
  transcodingEnabled,
  events,
  users,
  invites,
  alerts,
  stoppingStreamId,
  onStopStream,
  onDismissAlerts,
  onNavigate,
}: Props) {
  const totalItems = libraries.reduce((sum, l) => sum + l.item_count, 0);
  const scanning = libraries.find((l) => l.scan?.running);
  const activeSessions = users.reduce((sum, u) => sum + (u.active_sessions ?? 0), 0);
  const activeInvites = invites.filter((i) => i.status === 'active').length;

  const healthy = health?.status === 'ok' && health.database_ok !== false;
  const needsLook = serverNeedsAttention(alerts);
  const serverTone = !health ? 'idle' : healthy ? (needsLook ? 'warning' : 'healthy') : 'danger';
  const serverWord = !health ? 'Checking…' : !healthy ? 'Degraded' : needsLook ? 'Needs a look' : 'Healthy';

  const visibleAlerts = alerts.slice(0, 6);
  // Consecutive identical events (the same sign-in over and over) read as one row with a count.
  const recentEvents: { ev: AuditEvent; count: number; first: AuditEvent }[] = [];
  for (const ev of events) {
    const last = recentEvents[recentEvents.length - 1];
    if (last && last.ev.event_type === ev.event_type && last.ev.detail === ev.detail && last.ev.client_ip === ev.client_ip) {
      last.count += 1;
      last.first = ev;
    } else {
      if (recentEvents.length === 5) break;
      recentEvents.push({ ev, count: 1, first: ev });
    }
  }

  return (
    <div className="space-y-6">
      {/* Status band: is everything fine? */}
      <section
        aria-label="Server status"
        className={`${PANEL} overflow-hidden grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-tone/[0.08]`}
      >
        <StatusCell
          label="Server"
          detail={
            health ? (
              <>
                {health.uptime_seconds !== undefined && `Up ${formatUptime(health.uptime_seconds)}`}
                {health.version && ` · ${health.version}`}
                {health.database_ok === false && ' · Database offline'}
                {alerts.length === 0 ? ' · No alerts' : ` · ${plural(alerts.length, 'alert')}`}
              </>
            ) : (
              'Contacting the server'
            )
          }
        >
          <StatusDot tone={serverTone} />
          {serverWord}
        </StatusCell>
        <StatusCell
          label="Library"
          onOpen={() => onNavigate('libraries')}
          detail={
            librariesLoading ? (
              'Loading libraries…'
            ) : scanning ? (
              <span className="text-telemetry">
                Scanning {scanning.name}
                {scanPercent(scanning.scan) !== null ? ` · ${scanPercent(scanning.scan)}%` : '…'}
              </span>
            ) : libraries.length === 0 ? (
              'No libraries yet'
            ) : (
              libraries
                .slice(0, 4)
                .map((l) => `${l.name} ${l.item_count.toLocaleString()}`)
                .join(' · ')
            )
          }
        >
          {librariesLoading ? (
            <span className="inline-block h-6 w-24 rounded-lg bg-tone/[0.08] animate-pulse" />
          ) : (
            <>
              {scanning && <StatusDot tone="live" pulse />}
              {plural(totalItems, 'item')}
            </>
          )}
        </StatusCell>
        <StatusCell
          label="People"
          onOpen={() => onNavigate('users')}
          detail={
            !telemetryLoaded && users.length === 0 ? (
              'Loading accounts…'
            ) : (
              <>
                {plural(activeSessions, 'signed-in session')}
                {activeInvites > 0 && ` · ${plural(activeInvites, 'open invite')}`}
              </>
            )
          }
        >
          {!telemetryLoaded && users.length === 0 ? (
            <span className="inline-block h-6 w-20 rounded-lg bg-tone/[0.08] animate-pulse" />
          ) : (
            plural(users.length, 'user')
          )}
        </StatusCell>
      </section>

      {/* Alerts only take space when there is something to act on. */}
      {alerts.length > 0 && (
        <section aria-labelledby="console-alerts" className={`${PANEL} p-5 sm:p-6`}>
          <PanelHeader
            id="console-alerts"
            title="Needs attention"
            detail={plural(alerts.length, 'alert')}
            actions={
              <button
                type="button"
                onClick={() => onDismissAlerts(alerts.map((a) => a.id))}
                className={TEXT_LINK}
              >
                Dismiss all
              </button>
            }
          />
          <ul className="divide-y divide-tone/[0.06] -my-1">
            {visibleAlerts.map((al) => (
              <li key={al.id} className="flex items-start gap-3 py-3">
                <span className="pt-1.5">
                  <StatusDot tone={al.severity === 'error' ? 'danger' : 'warning'} />
                </span>
                <div className="min-w-0 flex-1 flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-ink">{al.title}</div>
                    <div className="text-[13px] text-ink-secondary break-words sm:truncate">{al.detail}</div>
                  </div>
                  {al.actionSection && al.actionLabel && (
                    <button
                      type="button"
                      onClick={() => onNavigate(al.actionSection!)}
                      className={`${TEXT_LINK} self-start sm:self-auto shrink-0`}
                    >
                      {al.actionLabel}
                      <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  aria-label={`Dismiss: ${al.title}`}
                  onClick={() => onDismissAlerts([al.id])}
                  className="grid place-items-center w-11 h-11 -mr-2 -mt-1.5 shrink-0 rounded-full text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
          {alerts.length > visibleAlerts.length && (
            <button type="button" onClick={() => onNavigate('activity')} className={`${TEXT_LINK} mt-3`}>
              {plural(alerts.length - visibleAlerts.length, 'more alert')} in Activity
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </section>
      )}

      {/* Now playing: the one place the Console turns blue, because it's happening now. */}
      <section aria-labelledby="console-now" className={`${PANEL} p-5 sm:p-6`}>
        <PanelHeader
          id="console-now"
          title="Now playing"
          detail={
            streams.length === 0 ? (
              transcodingEnabled ? undefined : 'Transcoding off: every stream plays the original'
            ) : (
              <span className="inline-flex items-center gap-2">
                <StatusDot tone="live" pulse />
                {nowPlayingSummary(streams, transcodingEnabled)}
              </span>
            )
          }
        />
        {!telemetryLoaded && streams.length === 0 ? (
          <div aria-busy="true" className="h-5 w-44 rounded-full bg-tone/[0.08] animate-pulse" />
        ) : streams.length === 0 ? (
          <p className="text-sm text-ink-secondary">Nobody is watching right now.</p>
        ) : (
          <NowPlaying streams={streams} stoppingId={stoppingStreamId} onStop={onStopStream} />
        )}
      </section>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 items-start">
        <WeekDigest onNavigate={onNavigate} />

        <section aria-labelledby="console-activity" className={`${PANEL} p-5 sm:p-6`}>
          <PanelHeader
            id="console-activity"
            title="Recent activity"
            actions={
              <button type="button" onClick={() => onNavigate('activity')} className={TEXT_LINK}>
                All activity
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            }
          />
          {!telemetryLoaded && recentEvents.length === 0 ? (
            <CompactRowsSkeleton count={4} />
          ) : recentEvents.length === 0 ? (
            <p className="text-sm text-ink-secondary">Sign-ins, scans and changes will be listed here.</p>
          ) : (
            <ul className="divide-y divide-tone/[0.06] -my-1">
              {recentEvents.map(({ ev, count, first }) => {
                const meta = getEventMeta(ev.event_type);
                const alert = meta.category === 'alert';
                const latest = formatEventTime(ev.created_at);
                const earliest = formatEventTime(first.created_at);
                return (
                  <li key={ev.id} className="flex items-start gap-3 py-2.5">
                    {alert && (
                      <span className="pt-1.5">
                        <StatusDot tone="warning" />
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="text-sm text-ink truncate">
                        {meta.label}
                        {count > 1 && <span className="text-ink-secondary tabular-nums"> ×{count}</span>}
                      </div>
                      <div className="text-[13px] text-ink-secondary truncate">
                        {[ev.detail, ev.client_ip || 'local'].filter(Boolean).join(' · ')}
                      </div>
                    </div>
                    <time dateTime={ev.created_at} className="text-[13px] text-ink-secondary tabular-nums whitespace-nowrap pt-0.5">
                      {count > 1 && earliest !== latest ? `${earliest}–${latest}` : latest}
                    </time>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
