import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { GLASS_ROUND } from './detail/DetailHero';
import {
  api,
  type ActiveStream,
  type AdminUser,
  type AuditEvent,
  type HealthStatus,
  type Invite,
  type Library,
  type NetworkConfig,
  type RatingSource,
  type InsightSubject,
  type PlaybackHistoryEntry,
} from '../lib/api';
import { ConsoleOverview } from './console/ConsoleOverview';
import { ConsoleLibraries } from './console/ConsoleLibraries';
import { ConsoleUsers } from './console/ConsoleUsers';
import { ConsoleInvites } from './console/ConsoleInvites';
import { ConsoleActivity } from './console/ConsoleActivity';
import { ConsoleRequests } from './console/ConsoleRequests';
import { ConsolePlayback } from './console/ConsolePlayback';
import { ConsoleWatchTogether } from './console/ConsoleWatchTogether';
import { ConsoleNetwork } from './console/ConsoleNetwork';
import { ConsoleNotifications } from './console/ConsoleNotifications';
import { ConsoleAPIKeys } from './console/ConsoleAPIKeys';
import { WatchInsights } from './WatchInsights';
import { InsightsDetail } from './InsightsDetail';
import { ConsoleMaintenance } from './console/ConsoleMaintenance';
import { buildConsoleAlerts } from './console/auditUtils';
import { AppLink, consolePath } from './AppLink';
import { CONSOLE_SECTIONS, type ConsoleBadges, type ConsoleSection } from './console/sections';

export type { ConsoleSection } from './console/sections';

const DISMISSED_ALERTS_STORAGE_KEY = 'lune_dismissed_alerts';

function loadLocalDismissed(): string[] {
  try {
    const raw = window.localStorage.getItem(DISMISSED_ALERTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function saveLocalDismissed(ids: Set<string>) {
  try {
    const arr = Array.from(ids).slice(-500);
    window.localStorage.setItem(DISMISSED_ALERTS_STORAGE_KEY, JSON.stringify(arr));
  } catch {
    // ignore storage errors
  }
}

interface Props {
  section: ConsoleSection;
  onSectionChange: (section: ConsoleSection) => void;
  /** Insights drill-down: one user or title (undefined = the server-wide view). */
  insight?: InsightSubject;
  onOpenInsight: (insight?: InsightSubject) => void;
  onOpenInLibrary: (subject: InsightSubject, entry: PlaybackHistoryEntry) => void;
  currentUserId: string;
  libraries: Library[];
  publicUrl?: string;
  onLibrariesChanged: () => void;
  onRequestsConfigChange?: (enabled: boolean) => void;
  onCollectionsConfigChange?: (enabled: boolean) => void;
  onRatingsSourcesChange?: (sources: RatingSource[]) => void;
  onNetworkConfigChange?: (cfg: NetworkConfig) => void;
  /** Section badges (live streams, pending requests, alerts…) for the app sidebar, which lists the sections on md+. */
  onBadgesChange?: (badges: ConsoleBadges) => void;
}

const SECTION_META: Record<ConsoleSection, { title: string; subtitle: string }> = {
  overview: {
    title: 'Overview',
    subtitle: 'How the server is doing, and who is watching right now.',
  },
  libraries: {
    title: 'Libraries',
    subtitle: 'Configure mounted media directories, trigger scans, and refresh metadata.',
  },
  requests: {
    title: 'Requests',
    subtitle: 'Review user title requests and configure Radarr and Sonarr integrations.',
  },
  users: {
    title: 'Users',
    subtitle: 'Manage accounts, roles, library permissions, and active sessions.',
  },
  invites: {
    title: 'Invites',
    subtitle: 'Generate and revoke time-limited onboarding links for new accounts.',
  },
  playback: {
    title: 'Playback',
    subtitle: 'Configure concurrent transcoding limits and idle session cleanup.',
  },
  insights: {
    title: 'Insights',
    subtitle: 'Watch history and statistics: most-watched titles, active users, and Direct Play vs. transcode.',
  },
  network: {
    title: 'Network',
    subtitle: 'Configure access mode, built-in HTTPS, reverse proxy, or Tailscale.',
  },
  notifications: {
    title: 'Notifications & API keys',
    subtitle: 'Send alerts to Discord, ntfy, Pushover, email, or signed webhooks, and issue scoped API keys for automation.',
  },
  maintenance: {
    title: 'Maintenance',
    subtitle: 'Configure periodic housekeeping, retention windows, and run cleanup passes.',
  },
  activity: {
    title: 'Activity & security',
    subtitle: 'Full audit trail of sign-ins, security alerts, and administrative actions.',
  },
};

export function AdminConsole({
  section,
  onSectionChange,
  insight,
  onOpenInsight,
  onOpenInLibrary,
  currentUserId,
  libraries,
  publicUrl,
  onLibrariesChanged,
  onRequestsConfigChange,
  onCollectionsConfigChange,
  onRatingsSourcesChange,
  onNetworkConfigChange,
  onBadgesChange,
}: Props) {
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [streams, setStreams] = useState<ActiveStream[]>([]);
  const [transcodingEnabled, setTranscodingEnabled] = useState(true);
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [pendingRequestsCount, setPendingRequestsCount] = useState(0);
  const [restorePending, setRestorePending] = useState(false);
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(() => new Set(loadLocalDismissed()));
  const [refreshing, setRefreshing] = useState(false);
  const [stoppingStreamId, setStoppingStreamId] = useState('');
  const sectionStripRef = useRef<HTMLElement>(null);

  // Phones: keep the current section visible in the horizontal strip.
  useEffect(() => {
    const strip = sectionStripRef.current;
    const current = strip?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!strip || !current || strip.offsetParent === null) return;
    strip.scrollLeft = current.offsetLeft - (strip.clientWidth - current.offsetWidth) / 2;
  }, [section]);

  const refreshTelemetry = useCallback(async () => {
    setRefreshing(true);
    try {
      const [h, s, a, u, inv, dis, reqs, maint] = await Promise.all([
        api.getHealth().catch(() => null),
        api.listActiveStreams().catch(() => ({ streams: [] })),
        api.listAuditEvents(100).catch(() => ({ events: [] })),
        api.listUsers().catch(() => ({ users: [] })),
        api.listInvites().catch(() => ({ invites: [] })),
        api.getDismissedAlerts().catch(() => null),
        api.listRequests({ scope: 'all', status: 'pending', limit: 1 }).catch(() => null),
        api.adminGetMaintenance().catch(() => null),
      ]);
      setHealth(h);
      setStreams(s.streams);
      setTranscodingEnabled('transcoding_enabled' in s ? s.transcoding_enabled !== false : true);
      setEvents(a.events);
      setUsers(u.users);
      setInvites(inv.invites);
      if (reqs) {
        setPendingRequestsCount(reqs.pending_count);
      }
      if (maint) {
        setRestorePending(Boolean(maint.restart_required || maint.staged_restore));
      }
      if (dis?.dismissed_ids) {
        setDismissedIds((prev) => {
          const next = new Set(prev);
          for (const id of dis.dismissed_ids) next.add(id);
          saveLocalDismissed(next);
          return next;
        });
      }
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    refreshTelemetry();
  }, [refreshTelemetry]);

  // Overview keeps full telemetry fresh every 15s, and polls just the (in-memory, cheap) streams list
  // every 3s so Now Playing tracks pauses and seeks, which players report immediately. Both skip hidden tabs.
  useEffect(() => {
    if (section !== 'overview') return;
    const full = window.setInterval(() => {
      if (!document.hidden) refreshTelemetry();
    }, 15_000);
    const live = window.setInterval(() => {
      if (document.hidden) return;
      api
        .listActiveStreams()
        .then((r) => {
          setStreams(r.streams);
          setTranscodingEnabled(r.transcoding_enabled !== false);
        })
        .catch(() => {});
    }, 3_000);
    const onVisible = () => {
      if (!document.hidden) refreshTelemetry();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(full);
      window.clearInterval(live);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [section, refreshTelemetry]);

  async function handleStopStream(sessionId: string) {
    setStoppingStreamId(sessionId);
    try {
      await api.stopPlaybackSession(sessionId);
      await refreshTelemetry();
    } finally {
      setStoppingStreamId('');
    }
  }

  function handleDismissAlerts(ids: string[]) {
    if (ids.length === 0) return;
    setDismissedIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) next.add(id);
      saveLocalDismissed(next);
      return next;
    });
    api.dismissAlerts(ids).catch(() => {});
  }

  const activeInvitesCount = invites.filter((i) => i.status === 'active').length;
  const alerts = buildConsoleAlerts({ health, libraries, events, dismissedIds });
  const alertCount = alerts.length;

  const badges: ConsoleBadges = {};
  if (streams.length > 0) badges.overview = { text: `${streams.length} live`, tone: 'default' };
  badges.libraries = { text: String(libraries.length), tone: 'default' };
  if (pendingRequestsCount > 0) badges.requests = { text: String(pendingRequestsCount), tone: 'warn' };
  badges.users = { text: String(users.length), tone: 'default' };
  if (activeInvitesCount > 0) badges.invites = { text: String(activeInvitesCount), tone: 'default' };
  if (restorePending) badges.maintenance = { text: 'Restart', tone: 'warn' };
  if (alertCount > 0) badges.activity = { text: String(alertCount), tone: 'warn' };
  const badgesKey = JSON.stringify(badges);

  useEffect(() => {
    onBadgesChange?.(JSON.parse(badgesKey) as ConsoleBadges);
  }, [badgesKey, onBadgesChange]);

  const meta = SECTION_META[section];

  return (
    <div data-console className="space-y-6">
      {/* Console header: the section's name, what it's for, and a refresh. */}
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-[34px] sm:text-[44px] leading-[1.05] pb-[0.16em] -mb-[0.16em] font-bold tracking-[-0.04em] text-ink">{meta.title}</h1>
          <p className="text-[15px] text-ink-secondary mt-2">{meta.subtitle}</p>
        </div>

        <button
          type="button"
          disabled={refreshing}
          aria-label="Refresh"
          title="Refresh"
          onClick={() => {
            onLibrariesChanged();
            refreshTelemetry();
          }}
          className={`${GLASS_ROUND} mt-1`}
        >
          <RefreshCw className={`w-[18px] h-[18px] ${refreshing ? 'motion-safe:animate-spin' : ''}`} aria-hidden="true" />
        </button>
      </div>

      {/* Category Sidebar + Active Panel */}
      <div className="flex flex-col gap-6">
        {/* Phones: horizontal section strip. md+ lists the sections in the app sidebar instead. */}
        <aside className="md:hidden min-w-0 -mx-4 px-4">
          <nav
            ref={sectionStripRef}
            aria-label="Console sections"
            className="relative flex gap-1.5 overflow-x-auto no-scrollbar"
          >
            {CONSOLE_SECTIONS.map((item) => {
              const Icon = item.icon;
              const isActive = section === item.id;
              const badge = badges[item.id];
              return (
                <AppLink
                  key={item.id}
                  href={consolePath(item.id)}
                  onNavigate={() => onSectionChange(item.id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`flex items-center justify-between gap-2 px-4 h-11 rounded-full text-sm font-medium whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-tone/[0.12] text-ink font-semibold'
                      : 'bg-tone/[0.05] text-ink-secondary hover:text-ink hover:bg-tone/[0.09]'
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    <Icon
                      className={`w-4 h-4 shrink-0 ${
                        isActive ? 'text-ink' : 'text-ink-secondary'
                      }`}
                    />
                    {item.label}
                  </span>
                  {badge && (
                    <span
                      className={`px-1.5 py-0.5 rounded-full text-sm font-medium tabular-nums ${
                        badge.tone === 'warn'
                          ? 'bg-warning/15 text-warning'
                          : isActive
                            ? 'bg-tone/12 text-ink'
                            : 'bg-canvas/80 text-ink-secondary'
                      }`}
                    >
                      {badge.text}
                    </span>
                  )}
                </AppLink>
              );
            })}
          </nav>
        </aside>

        <div className="min-w-0">
          {section === 'overview' && (
            <ConsoleOverview
              health={health}
              libraries={libraries}
              streams={streams}
              transcodingEnabled={transcodingEnabled}
              events={events}
              users={users}
              invites={invites}
              alerts={alerts}
              stoppingStreamId={stoppingStreamId}
              onStopStream={handleStopStream}
              onDismissAlerts={handleDismissAlerts}
              onNavigate={onSectionChange}
            />
          )}

          {section === 'libraries' && (
            <ConsoleLibraries
              libraries={libraries}
              onLibrariesChanged={onLibrariesChanged}
              onRefreshTelemetry={refreshTelemetry}
              onCollectionsConfigChange={onCollectionsConfigChange}
              onRatingsSourcesChange={onRatingsSourcesChange}
            />
          )}

          {section === 'requests' && (
            <ConsoleRequests
              onRequestsConfigChange={onRequestsConfigChange}
              onPendingCountChange={setPendingRequestsCount}
            />
          )}

          {section === 'users' && (
            <ConsoleUsers
              currentUserId={currentUserId}
              users={users}
              libraries={libraries}
              publicUrl={publicUrl}
              onChanged={refreshTelemetry}
            />
          )}

          {section === 'invites' && (
            <ConsoleInvites
              invites={invites}
              libraries={libraries}
              publicUrl={publicUrl}
              onChanged={refreshTelemetry}
            />
          )}

          {section === 'playback' && (
            <div className="space-y-6">
              <ConsolePlayback />
              <ConsoleWatchTogether />
            </div>
          )}

          {section === 'insights' &&
            (insight ? (
              <InsightsDetail
                scope="admin"
                subject={insight}
                backLabel="All insights"
                onBack={() => onOpenInsight(undefined)}
                onOpenUser={(userId) => onOpenInsight({ kind: 'user', userId })}
                onOpenTitle={onOpenInsight}
                onOpenInLibrary={onOpenInLibrary}
              />
            ) : (
              <WatchInsights
                scope="admin"
                onOpenUser={(userId) => onOpenInsight({ kind: 'user', userId })}
                onOpenTitle={onOpenInsight}
              />
            ))}

          {section === 'network' && (
            <ConsoleNetwork
              onNetworkConfigChange={(cfg) => {
                onNetworkConfigChange?.(cfg);
                refreshTelemetry();
              }}
            />
          )}

          {section === 'notifications' && (
            <div className="space-y-6">
              <ConsoleNotifications />
              <ConsoleAPIKeys libraries={libraries} publicUrl={publicUrl} />
            </div>
          )}

          {section === 'maintenance' && (
            <ConsoleMaintenance onStagedRestoreChange={setRestorePending} />
          )}

          {section === 'activity' && <ConsoleActivity events={events} />}
        </div>
      </div>
    </div>
  );
}
