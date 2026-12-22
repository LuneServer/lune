import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Plus, RefreshCw } from 'lucide-react';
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
import { getCacheEpoch, viewCache } from '../lib/cache';
import { chunkLoaders } from '../lib/prefetch';
import { ConsoleOverview } from './console/ConsoleOverview';
import { buildConsoleAlerts } from './console/auditUtils';
import { AppLink, consolePath } from './AppLink';
import { CONSOLE_SECTIONS, type ConsoleBadges, type ConsoleSection } from './console/sections';
import { CompactRowsSkeleton } from './LoadingSkeleton';
import { ChunkErrorBoundary } from './ChunkErrorBoundary';

const ConsoleLibraries = lazy(() =>
  chunkLoaders.consoleLibraries().then((m) => ({ default: m.ConsoleLibraries })),
);
const ConsoleUsers = lazy(() =>
  chunkLoaders.consoleUsers().then((m) => ({ default: m.ConsoleUsers })),
);
const ConsoleInvites = lazy(() =>
  chunkLoaders.consoleInvites().then((m) => ({ default: m.ConsoleInvites })),
);
const ConsoleActivity = lazy(() =>
  chunkLoaders.consoleActivity().then((m) => ({ default: m.ConsoleActivity })),
);
const ConsoleRequests = lazy(() =>
  chunkLoaders.consoleRequests().then((m) => ({ default: m.ConsoleRequests })),
);
const ConsolePlayback = lazy(() =>
  chunkLoaders.consolePlayback().then((m) => ({ default: m.ConsolePlayback })),
);
const ConsoleWatchTogether = lazy(() =>
  chunkLoaders.consoleWatchTogether().then((m) => ({ default: m.ConsoleWatchTogether })),
);
const ConsoleNetwork = lazy(() =>
  chunkLoaders.consoleNetwork().then((m) => ({ default: m.ConsoleNetwork })),
);
const ConsoleNotifications = lazy(() =>
  chunkLoaders.consoleNotifications().then((m) => ({ default: m.ConsoleNotifications })),
);
const ConsoleAPIKeys = lazy(() =>
  chunkLoaders.consoleAPIKeys().then((m) => ({ default: m.ConsoleAPIKeys })),
);
const ConsoleMaintenance = lazy(() =>
  chunkLoaders.consoleMaintenance().then((m) => ({ default: m.ConsoleMaintenance })),
);
const WatchInsights = lazy(() =>
  chunkLoaders.watchInsights().then((m) => ({ default: m.WatchInsights })),
);
const InsightsDetail = lazy(() =>
  chunkLoaders.insightsDetail().then((m) => ({ default: m.InsightsDetail })),
);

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
  librariesLoaded?: boolean;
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
    subtitle: 'Where your films and shows live, and when they were last scanned.',
  },
  requests: {
    title: 'Requests',
    subtitle: 'Review user title requests and configure Radarr and Sonarr integrations.',
  },
  users: {
    title: 'Users',
    subtitle: 'People who can sign in, what they can watch, and their active sessions.',
  },
  invites: {
    title: 'Invites',
    subtitle: 'Shareable links that let someone create their own account.',
  },
  playback: {
    title: 'Playback',
    subtitle: 'Video conversion, upload limits, skip buttons, and Watch Together.',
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
    subtitle: 'Alerts for Discord, ntfy, Pushover, email, or webhooks, plus keys for connected apps.',
  },
  maintenance: {
    title: 'Maintenance',
    subtitle: 'Lune tidies up after itself overnight. You rarely need to touch this.',
  },
  activity: {
    title: 'Activity',
    subtitle: 'Who did what on this server.',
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
  librariesLoaded = true,
  publicUrl,
  onLibrariesChanged,
  onRequestsConfigChange,
  onCollectionsConfigChange,
  onRatingsSourcesChange,
  onNetworkConfigChange,
  onBadgesChange,
}: Props) {
  const cached = viewCache.getAdminConsole();
  const [health, setHealth] = useState<HealthStatus | null>(() => cached?.health ?? null);
  const [streams, setStreams] = useState<ActiveStream[]>(() => cached?.streams ?? []);
  const [transcodingEnabled, setTranscodingEnabled] = useState(() => cached?.transcodingEnabled ?? true);
  const [events, setEvents] = useState<AuditEvent[]>(() => cached?.events ?? []);
  const [eventsFailed, setEventsFailed] = useState(false);
  const [users, setUsers] = useState<AdminUser[]>(() => cached?.users ?? []);
  const [invites, setInvites] = useState<Invite[]>(() => cached?.invites ?? []);
  const [pendingRequestsCount, setPendingRequestsCount] = useState(() => cached?.pendingRequestsCount ?? 0);
  const [restorePending, setRestorePending] = useState(() => cached?.restorePending ?? false);
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(() => {
    const base = new Set(loadLocalDismissed());
    for (const id of cached?.dismissedIds ?? []) base.add(id);
    return base;
  });
  const [telemetryLoaded, setTelemetryLoaded] = useState(Boolean(cached));
  const [refreshing, setRefreshing] = useState(false);
  const [stoppingStreamId, setStoppingStreamId] = useState('');
  const [addModalSection, setAddModalSection] = useState<'libraries' | 'users' | 'invites' | null>(null);
  const addTriggerRef = useRef<HTMLButtonElement>(null);
  const sectionStripRef = useRef<HTMLElement>(null);

  useEffect(() => {
    setAddModalSection(null);
  }, [section]);

  // Phones: keep the current section visible in the horizontal strip.
  useEffect(() => {
    const strip = sectionStripRef.current;
    const current = strip?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!strip || !current || strip.offsetParent === null) return;
    strip.scrollLeft = current.offsetLeft - (strip.clientWidth - current.offsetWidth) / 2;
  }, [section]);

  const refreshTelemetry = useCallback(async () => {
    const epoch = getCacheEpoch();
    setRefreshing(true);
    try {
      const [h, s, a, u, inv, dis, reqs, maint] = await Promise.all([
        api.getHealth().catch(() => null),
        api.listActiveStreams().catch(() => ({ streams: [] })),
        api.listAuditEvents(100).catch(() => null),
        api.listUsers().catch(() => ({ users: [] })),
        api.listInvites().catch(() => ({ invites: [] })),
        api.getDismissedAlerts().catch(() => null),
        api.listRequests({ scope: 'all', status: 'pending', limit: 1 }).catch(() => null),
        api.adminGetMaintenance().catch(() => null),
      ]);
      const nextTranscoding = 'transcoding_enabled' in s ? s.transcoding_enabled !== false : true;
      const nextPendingReqs = reqs ? reqs.pending_count : 0;
      const nextRestorePending = maint ? Boolean(maint.restart_required || maint.staged_restore) : false;
      setHealth(h);
      setStreams(s.streams);
      setTranscodingEnabled(nextTranscoding);
      // A failed read keeps the last log on screen: an empty one would look like nothing happened.
      if (a) setEvents(a.events);
      setEventsFailed(!a);
      setUsers(u.users);
      setInvites(inv.invites);
      if (reqs) {
        setPendingRequestsCount(nextPendingReqs);
      }
      if (maint) {
        setRestorePending(nextRestorePending);
      }
      const nextDismissed = new Set(loadLocalDismissed());
      for (const id of dis?.dismissed_ids ?? []) nextDismissed.add(id);
      if (dis?.dismissed_ids) {
        setDismissedIds((prev) => {
          const merged = new Set(prev);
          for (const id of dis.dismissed_ids) merged.add(id);
          saveLocalDismissed(merged);
          return merged;
        });
      }
      // Not cached without the log, or coming back would show it as empty instead of failed.
      if (a) {
        viewCache.setAdminConsole(
          {
            health: h,
            streams: s.streams,
            transcodingEnabled: nextTranscoding,
            events: a.events,
            users: u.users,
            invites: inv.invites,
            pendingRequestsCount: nextPendingReqs,
            restorePending: nextRestorePending,
            dismissedIds: Array.from(nextDismissed),
          },
          epoch,
        );
      }
      setTelemetryLoaded(true);
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (viewCache.isAdminConsoleFresh()) {
      setTelemetryLoaded(true);
      return;
    }
    void refreshTelemetry();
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
  const addLabel =
    section === 'libraries'
      ? 'Add library'
      : section === 'users'
        ? 'Add user'
        : section === 'invites'
          ? 'Create invite'
          : null;

  return (
    <div data-console className="space-y-6">
      {/* Console header: the section's name, what it's for, and a primary Add action where applicable. */}
      <div className="space-y-3 sm:space-y-0 sm:flex sm:items-start sm:justify-between sm:gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-3">
            <h1 className="text-[34px] sm:text-[44px] leading-[1.05] pb-[0.16em] -mb-[0.16em] font-bold tracking-[-0.04em] text-ink">
              {meta.title}
            </h1>
            <span className="sm:hidden shrink-0 mt-0.5">
              <button
                type="button"
                disabled={refreshing}
                aria-label="Refresh"
                title="Refresh"
                onClick={() => {
                  onLibrariesChanged();
                  refreshTelemetry();
                }}
                className={GLASS_ROUND}
              >
                <RefreshCw
                  className={`w-[18px] h-[18px] ${refreshing ? 'motion-safe:animate-spin' : ''}`}
                  aria-hidden="true"
                />
              </button>
            </span>
          </div>
          <p className="text-[15px] text-ink-secondary mt-2">{meta.subtitle}</p>
        </div>

        <div className="flex items-center gap-2 shrink-0 sm:mt-1">
          {addLabel && (section === 'libraries' || section === 'users' || section === 'invites') && (
            <button
              ref={addTriggerRef}
              type="button"
              onClick={() => setAddModalSection(section)}
              className="inline-flex items-center justify-center gap-2 rounded-full bg-accent hover:bg-accent-hover text-on-accent font-semibold text-sm h-11 pl-3.5 pr-4.5 transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            >
              <Plus className="w-4 h-4 shrink-0" aria-hidden="true" />
              {addLabel}
            </button>
          )}

          <span className="hidden sm:inline-flex">
            <button
              type="button"
              disabled={refreshing}
              aria-label="Refresh"
              title="Refresh"
              onClick={() => {
                onLibrariesChanged();
                refreshTelemetry();
              }}
              className={GLASS_ROUND}
            >
              <RefreshCw className={`w-[18px] h-[18px] ${refreshing ? 'motion-safe:animate-spin' : ''}`} aria-hidden="true" />
            </button>
          </span>
        </div>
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
              librariesLoading={!librariesLoaded && libraries.length === 0}
              telemetryLoaded={telemetryLoaded}
              streams={streams}
              transcodingEnabled={transcodingEnabled}
              events={events}
              eventsFailed={eventsFailed}
              users={users}
              invites={invites}
              alerts={alerts}
              stoppingStreamId={stoppingStreamId}
              onStopStream={handleStopStream}
              onDismissAlerts={handleDismissAlerts}
              onNavigate={onSectionChange}
            />
          )}

          <ChunkErrorBoundary resetKey={`${section}:${insight ? JSON.stringify(insight) : ''}`} compact>
            <Suspense
              fallback={
                <div className="rounded-[24px] bg-surface border border-tone/[0.08] p-5 sm:p-6">
                  <CompactRowsSkeleton count={5} />
                </div>
              }
            >
            {section === 'libraries' && (
              <ConsoleLibraries
                libraries={libraries}
                loading={!librariesLoaded && libraries.length === 0}
                addOpen={addModalSection === 'libraries'}
                onOpenAdd={() => setAddModalSection('libraries')}
                onCloseAdd={() => setAddModalSection(null)}
                addTriggerRef={addTriggerRef}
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
                loading={!telemetryLoaded && users.length === 0}
                libraries={libraries}
                publicUrl={publicUrl}
                addOpen={addModalSection === 'users'}
                onCloseAdd={() => setAddModalSection(null)}
                addTriggerRef={addTriggerRef}
                onChanged={refreshTelemetry}
              />
            )}

            {section === 'invites' && (
              <ConsoleInvites
                invites={invites}
                loading={!telemetryLoaded && invites.length === 0}
                libraries={libraries}
                publicUrl={publicUrl}
                addOpen={addModalSection === 'invites'}
                onOpenAdd={() => setAddModalSection('invites')}
                onCloseAdd={() => setAddModalSection(null)}
                addTriggerRef={addTriggerRef}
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

            {section === 'activity' && (
              <ConsoleActivity
                events={events}
                loading={!telemetryLoaded && events.length === 0}
                failed={eventsFailed}
                onRetry={() => void refreshTelemetry()}
              />
            )}
            </Suspense>
          </ChunkErrorBoundary>
        </div>
      </div>
    </div>
  );
}
