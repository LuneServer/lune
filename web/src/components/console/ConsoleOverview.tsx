import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Database,
  Film,
  FolderOpen,
  HardDrive,
  Music,
  Radio,
  Shield,
  Sparkles,
  Square,
  Tv,
  Users,
  X,
} from 'lucide-react';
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
import { getEventMeta, type ConsoleAlert } from './auditUtils';


function resolutionLabel(h?: number): string {
  if (!h) return '';
  if (h >= 2000) return '4K';
  if (h >= 1400) return '1440p';
  if (h >= 1000) return '1080p';
  if (h >= 700) return '720p';
  return `${h}p`;
}

function channelsLabel(n?: number): string {
  if (!n) return '';
  if (n === 1) return 'Mono';
  if (n === 2) return 'Stereo';
  if (n === 6) return '5.1';
  if (n === 8) return '7.1';
  return `${n}ch`;
}

function mbps(bps?: number): string {
  return bps && bps > 0 ? `${(bps / 1_000_000).toFixed(1)} Mbps` : '';
}

/** "4K HEVC HDR10 → 1080p" style summary of the video leg of a session. */
function videoSummary(st: ActiveStream): string {
  const src = resolutionLabel(st.video_height);
  const hdr = st.dv_profile ? 'Dolby Vision' : st.video_hdr && st.video_hdr.toLowerCase() !== 'sdr' ? st.video_hdr.toUpperCase() : '';
  const source = [src, st.video_codec?.toUpperCase(), hdr].filter(Boolean).join(' ');
  if (st.mode !== 'transcode') return source;
  const target = st.max_height && st.video_height && st.max_height < st.video_height ? resolutionLabel(st.max_height) : '';
  const hw = st.hw_accel ? ` (${st.hw_accel.toUpperCase()})` : ' (software)';
  return `${source} → ${target ? `${target} ` : ''}H.264${hw}`;
}

function audioSummary(st: ActiveStream): string {
  const base = [st.audio_codec?.toUpperCase(), channelsLabel(st.audio_channels), st.audio_language?.toUpperCase()]
    .filter(Boolean)
    .join(' ');
  if (!base) return '';
  return st.mode === 'transcode' ? `${base} ${st.audio_copy ? '(copied)' : '(re-encoded)'}` : base;
}

function clock(ms: number): string {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = String(t % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

function formatWatchedShort(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 1) return ms > 0 ? '<1m' : '0m';
  const h = Math.floor(min / 60);
  return h > 0 ? `${h}h ${min % 60}m` : `${min}m`;
}

/** Compact last-7-days digest under Active Playbacks; the full breakdown lives in Console › Insights. */
function WeekDigest({ onNavigate }: { onNavigate: (section: ConsoleSection) => void }) {
  const [stats, setStats] = useState<PlaybackStats | null>(null);
  useEffect(() => {
    let cancelled = false;
    api
      .adminGetPlaybackStats(7)
      .then((res) => {
        if (!cancelled) setStats(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  if (!stats) return null;

  const modePlays = (stats.by_mode ?? []).reduce((n, m) => n + m.plays, 0);
  const direct = (stats.by_mode ?? []).filter((m) => m.mode === 'direct').reduce((n, m) => n + m.plays, 0);
  const top = stats.top_titles?.[0];
  const topUser = stats.by_user?.[0];
  return (
    <section className="rounded-xl bg-surface border border-tone/[0.08] p-5">
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-base font-semibold text-ink">Last 7 days</h2>
        <button
          type="button"
          onClick={() => onNavigate('insights')}
          className="inline-flex items-center gap-1 text-sm font-medium text-ink cursor-pointer"
        >
          Insights
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </div>
      {stats.plays === 0 ? (
        <p className="text-sm text-ink-muted">Nothing has been watched yet this week.</p>
      ) : (
        <dl className="grid grid-cols-2 lg:grid-cols-4 gap-4 text-sm">
          <div>
            <dt className="text-ink-muted">Watch time</dt>
            <dd className="text-lg font-semibold text-ink tabular-nums">{formatWatchedShort(stats.watched_ms)}</dd>
            <dd className="text-ink-secondary tabular-nums">{stats.plays} {stats.plays === 1 ? 'play' : 'plays'}</dd>
          </div>
          <div>
            <dt className="text-ink-muted">Direct Play</dt>
            <dd className="text-lg font-semibold text-ink tabular-nums">
              {modePlays > 0 ? `${Math.round((direct / modePlays) * 100)}%` : '–'}
            </dd>
            <dd className="text-ink-secondary">of plays needed no transcode</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-ink-muted">Most watched</dt>
            <dd className="text-lg font-semibold text-ink truncate">{top?.title ?? '–'}</dd>
            {top && <dd className="text-ink-secondary tabular-nums">{formatWatchedShort(top.watched_ms)}</dd>}
          </div>
          <div className="min-w-0">
            <dt className="text-ink-muted">Most active</dt>
            <dd className="text-lg font-semibold text-ink truncate">{topUser ? topUser.display_name || topUser.username : '–'}</dd>
            {topUser && <dd className="text-ink-secondary tabular-nums">{formatWatchedShort(topUser.watched_ms)}</dd>}
          </div>
        </dl>
      )}
    </section>
  );
}

interface Props {
  health: HealthStatus | null;
  libraries: Library[];
  streams: ActiveStream[];
  events: AuditEvent[];
  users: AdminUser[];
  invites: Invite[];
  alerts: ConsoleAlert[];
  stoppingStreamId: string;
  onStopStream: (sessionId: string) => void;
  onDismissAlerts: (ids: string[]) => void;
  onNavigate: (section: ConsoleSection) => void;
}

export function ConsoleOverview({
  health,
  libraries,
  streams,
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
  const scanningLibs = libraries.filter((l) => l.scan?.running);
  const activeSessions = users.reduce((sum, u) => sum + (u.active_sessions ?? 0), 0);
  const activeInvites = invites.filter((i) => i.status === 'active').length;

  const byKind = libraries.reduce(
    (acc, lib) => {
      acc[lib.kind] = (acc[lib.kind] ?? 0) + lib.item_count;
      return acc;
    },
    {} as Record<Library['kind'], number>,
  );

  const visibleAlerts = alerts.slice(0, 6);
  const recentEvents = events.slice(0, 8);

  return (
    <div className="space-y-6">
      {/* Server & Library Stats Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="rounded-xl bg-surface border border-tone/[0.08] p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between text-[13px] uppercase tracking-wider text-ink-secondary mb-2">
            <span>Server &amp; Edge</span>
            <Activity
              className={`w-3.5 h-3.5 ${health?.status === 'ok' ? 'text-healthy' : 'text-danger'}`}
            />
          </div>
          <div>
            <div className="flex items-baseline gap-2 flex-wrap">
              <span className="text-lg font-semibold text-ink">
                {health ? (health.status === 'ok' ? 'Healthy' : 'Degraded') : '…'}
              </span>
              {health && health.uptime_seconds !== undefined && (
                <span className="text-[13px] font-medium tabular-nums text-healthy">
                  up {formatUptime(health.uptime_seconds)}
                </span>
              )}
            </div>
            <div className="text-sm tabular-nums text-telemetry mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
              {health ? (
                <>
                  {health.edge_mode && (
                    <>
                      <span>edge: {health.edge_mode}</span>
                      <span className="text-ink-muted">·</span>
                    </>
                  )}
                  <span
                    className={`inline-flex items-center gap-1 ${
                      health.database_ok ? '' : 'text-danger'
                    }`}
                  >
                    <Database className="w-3 h-3 shrink-0" />
                    {health.database_ok ? 'SQLite WAL' : 'Database offline'}
                  </span>
                  {health.version && (
                    <>
                      <span className="text-ink-muted">·</span>
                      <span className="text-ink">{health.version}</span>
                    </>
                  )}
                </>
              ) : (
                <span>Checking node…</span>
              )}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => onNavigate('libraries')}
          className="text-left rounded-xl bg-surface hover:bg-elevated border border-tone/[0.08] hover:border-accent/40 p-4 flex flex-col justify-between transition-colors cursor-pointer"
        >
          <div className="flex items-center justify-between text-[13px] uppercase tracking-wider text-ink-secondary mb-2">
            <span>Catalog &amp; Libraries</span>
            <HardDrive className="w-3.5 h-3.5 text-ink" />
          </div>
          <div>
            <div className="flex items-baseline gap-2">
              <span className="text-lg font-semibold text-ink">{totalItems.toLocaleString()}</span>
              <span className="text-sm text-ink-secondary">
                items in {libraries.length} {libraries.length === 1 ? 'library' : 'libraries'}
              </span>
            </div>
            <div className="text-sm tabular-nums text-ink-secondary mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
              {scanningLibs.length > 0 ? (
                <span className="text-telemetry">
                  Scanning {scanningLibs[0].name}
                  {scanPercent(scanningLibs[0].scan) !== null
                    ? ` ${scanPercent(scanningLibs[0].scan)}%`
                    : '…'}
                </span>
              ) : (
                <>
                  {byKind.movies !== undefined && (
                    <span className="inline-flex items-center gap-1">
                      <Film className="w-3 h-3 text-ink" /> {byKind.movies}
                    </span>
                  )}
                  {byKind.shows !== undefined && (
                    <span className="inline-flex items-center gap-1">
                      <Tv className="w-3 h-3 text-telemetry" /> {byKind.shows}
                    </span>
                  )}
                  {byKind.anime !== undefined && (
                    <span className="inline-flex items-center gap-1">
                      <Sparkles className="w-3 h-3 text-warning" /> {byKind.anime}
                    </span>
                  )}
                  {byKind.music !== undefined && (
                    <span className="inline-flex items-center gap-1">
                      <Music className="w-3 h-3 text-healthy" /> {byKind.music}
                    </span>
                  )}
                  {byKind.other !== undefined && (
                    <span className="inline-flex items-center gap-1">
                      <FolderOpen className="w-3 h-3 text-ink-secondary" /> {byKind.other}
                    </span>
                  )}
                  {libraries.length === 0 && <span className="text-ink-muted">No libraries yet</span>}
                </>
              )}
            </div>
          </div>
        </button>

        <div className="rounded-xl bg-surface border border-tone/[0.08] p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between text-[13px] uppercase tracking-wider text-ink-secondary mb-2">
            <span>Active Playbacks</span>
            <Radio
              className={`w-3.5 h-3.5 ${streams.length > 0 ? 'text-healthy animate-pulse' : 'text-telemetry'}`}
            />
          </div>
          <div>
            <div className="flex items-baseline gap-2">
              <span className="text-lg font-semibold text-ink">{streams.length}</span>
              <span className="text-sm text-ink-secondary">{streams.length === 1 ? 'stream' : 'streams'}</span>
            </div>
            <div className="text-sm tabular-nums text-ink-secondary mt-1.5">
              {streams.length > 0
                ? `${streams.filter((s) => s.mode === 'direct').length} direct · ${streams.filter((s) => s.mode !== 'direct').length} transcoded`
                : 'Idle · ready for Direct Play'}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => onNavigate('users')}
          className="text-left rounded-xl bg-surface hover:bg-elevated border border-tone/[0.08] hover:border-accent/40 p-4 flex flex-col justify-between transition-colors cursor-pointer"
        >
          <div className="flex items-center justify-between text-[13px] uppercase tracking-wider text-ink-secondary mb-2">
            <span>Accounts &amp; Sessions</span>
            <Users className="w-3.5 h-3.5 text-ink" />
          </div>
          <div>
            <div className="flex items-baseline gap-2">
              <span className="text-lg font-semibold text-ink">{users.length}</span>
              <span className="text-sm text-ink-secondary">{users.length === 1 ? 'user' : 'users'}</span>
            </div>
            <div className="text-sm tabular-nums text-ink-secondary mt-1.5">
              {activeSessions} active {activeSessions === 1 ? 'session' : 'sessions'}
              {activeInvites > 0 ? ` · ${activeInvites} open ${activeInvites === 1 ? 'invite' : 'invites'}` : ''}
            </div>
          </div>
        </button>
      </section>

      {/* Alerts */}
      <section className="rounded-xl bg-surface border border-tone/[0.08] p-5">
        <div className="flex items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2">
            {alerts.length > 0 ? (
              <AlertTriangle className="w-4 h-4 text-warning" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-healthy" />
            )}
            <h2 className="text-base font-semibold text-ink">System Alerts</h2>
          </div>
          <div className="flex items-center gap-2.5">
            {alerts.length > 0 && (
              <button
                type="button"
                onClick={() => onDismissAlerts(alerts.map((a) => a.id))}
                className="text-sm font-medium text-ink-secondary hover:text-ink transition-colors cursor-pointer"
              >
                Clear all
              </button>
            )}
            <span
              className={`px-2 py-0.5 rounded-full text-xs font-medium uppercase tracking-wide ${
                alerts.length > 0
                  ? 'bg-warning/15 text-warning'
                  : 'bg-healthy/15 text-healthy'
              }`}
            >
              {alerts.length > 0 ? `${alerts.length} active` : 'All clear'}
            </span>
          </div>
        </div>

        {alerts.length === 0 ? (
          <p className="text-sm text-ink-secondary">
            All services, library scanners, and security monitors are operating normally.
          </p>
        ) : (
          <div className="space-y-2">
            {visibleAlerts.map((al) => (
              <div
                key={al.id}
                className={`rounded-lg border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 ${
                  al.severity === 'error'
                    ? 'bg-danger/8 border-danger/25'
                    : 'bg-warning/8 border-warning/25'
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div
                    className={`text-sm font-medium ${
                      al.severity === 'error' ? 'text-danger' : 'text-warning'
                    }`}
                  >
                    {al.title}
                  </div>
                  <div className="text-sm text-ink-secondary mt-0.5 truncate">{al.detail}</div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {al.actionSection && al.actionLabel && (
                    <button
                      type="button"
                      onClick={() => onNavigate(al.actionSection!)}
                      className="inline-flex items-center gap-1 text-sm font-medium text-ink hover:text-ink cursor-pointer"
                    >
                      {al.actionLabel}
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  )}
                  <button
                    type="button"
                    title="Dismiss alert"
                    aria-label="Dismiss alert"
                    onClick={() => onDismissAlerts([al.id])}
                    className="p-1 rounded-md text-ink-secondary hover:text-ink hover:bg-canvas/60 transition-colors cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
            {alerts.length > visibleAlerts.length && (
              <div className="text-[13px] text-ink-secondary pt-1 flex items-center justify-between">
                <span>+{alerts.length - visibleAlerts.length} more alert(s)</span>
                <button
                  type="button"
                  onClick={() => onNavigate('activity')}
                  className="text-ink hover:text-ink cursor-pointer"
                >
                  Inspect all in Activity
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Active Playbacks */}
      <section className="rounded-xl bg-surface border border-tone/[0.08] p-5">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <Radio className="w-4 h-4 text-telemetry" />
            <h2 className="text-base font-semibold text-ink">Active Playbacks</h2>
          </div>
          <span className="text-[13px] tabular-nums text-ink-muted">Auto-refreshes every 15s</span>
        </div>

        {streams.length === 0 ? (
          <div className="rounded-lg bg-canvas/60 border border-tone/[0.06] px-4 py-6 text-center text-sm text-ink-secondary">
            No active streams right now. Active Direct Play, Direct Stream, and transcoded sessions will appear here.
          </div>
        ) : (
          <div className="divide-y divide-tone/[0.08]">
            {streams.map((st) => {
              const modeBadge =
                st.mode === 'direct'
                  ? 'bg-healthy/15 text-healthy'
                  : st.mode === 'remux'
                    ? 'bg-telemetry/15 text-telemetry'
                    : 'bg-warning/15 text-warning';
              const modeLabel =
                st.mode === 'direct'
                  ? 'Direct Play'
                  : st.mode === 'remux'
                    ? 'Direct Stream'
                    : 'Transcode';
              return (
                <div key={st.session_id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-medium text-ink truncate">{st.item_title}</span>
                      <span className={`px-2 py-0.5 rounded-full text-xs font-medium uppercase tracking-wide ${modeBadge}`}>
                        {modeLabel}
                      </span>
                    </div>
                    <div className="text-sm tabular-nums text-ink-secondary mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5">
                      <span className="text-ink">@{st.username}</span>
                      <span>{st.client_name}</span>
                      <span className="text-ink-muted">{st.client_ip || 'local'}</span>
                      <span className="text-ink-muted">
                        started {new Date(st.started_at).toLocaleTimeString()}
                      </span>
                    </div>
                    {(videoSummary(st) || audioSummary(st) || st.bitrate) && (
                      <div className="text-[13px] tabular-nums text-telemetry mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5">
                        {videoSummary(st) && <span>{videoSummary(st)}</span>}
                        {audioSummary(st) && <span>{audioSummary(st)}</span>}
                        {mbps(st.bitrate) && <span className="text-ink-muted">source {mbps(st.bitrate)}</span>}
                      </div>
                    )}
                    {st.duration_ms ? (
                      <div className="mt-2 flex items-center gap-2 max-w-md">
                        <div
                          className="h-1 flex-1 rounded-full bg-tone/[0.08] overflow-hidden"
                          role="progressbar"
                          aria-valuemin={0}
                          aria-valuemax={st.duration_ms}
                          aria-valuenow={Math.min(st.duration_ms, st.position_ms || st.start_position_ms || 0)}
                          aria-label="Playback position"
                        >
                          <div
                            className="h-full rounded-full bg-telemetry"
                            style={{
                              width: `${Math.min(100, ((st.position_ms || st.start_position_ms || 0) / st.duration_ms) * 100)}%`,
                            }}
                          />
                        </div>
                        <span className="text-xs tabular-nums text-ink-muted">
                          {clock(st.position_ms || st.start_position_ms || 0)} / {clock(st.duration_ms)}
                        </span>
                      </div>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    disabled={stoppingStreamId === st.session_id}
                    onClick={() => onStopStream(st.session_id)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-canvas border border-hairline hover:border-danger/60 hover:text-danger text-sm font-medium text-ink-secondary px-3 py-1.5 transition-colors cursor-pointer"
                  >
                    <Square className="w-3 h-3 fill-current" />
                    Stop
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <WeekDigest onNavigate={onNavigate} />

      {/* Recent Activity Log */}
      <section className="rounded-xl bg-surface border border-tone/[0.08] p-5">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-ink" />
            <h2 className="text-base font-semibold text-ink">Recent Activity</h2>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('activity')}
            className="inline-flex items-center gap-1 text-sm font-medium text-ink hover:text-ink cursor-pointer"
          >
            Full activity log
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {recentEvents.length === 0 ? (
          <p className="text-sm text-ink-muted py-4">No activity recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm tabular-nums">
              <thead>
                <tr className="border-b border-tone/[0.08] text-ink-muted">
                  <th className="py-2 pr-4 font-medium whitespace-nowrap">Event</th>
                  <th className="py-2 pr-4 font-medium whitespace-nowrap">Detail</th>
                  <th className="py-2 pr-4 font-medium whitespace-nowrap">Client IP</th>
                  <th className="py-2 font-medium text-right whitespace-nowrap">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-tone/[0.06] text-ink-secondary">
                {recentEvents.map((ev) => {
                  const meta = getEventMeta(ev.event_type);
                  return (
                    <tr key={ev.id}>
                      <td className="py-2 pr-4 whitespace-nowrap">
                        <span className={`px-2 py-0.5 rounded-full text-xs ${meta.badgeClass}`}>
                          {ev.event_type}
                        </span>
                      </td>
                      <td className="py-2 pr-4 text-ink">{ev.detail}</td>
                      <td className="py-2 pr-4 whitespace-nowrap font-mono">{ev.client_ip || 'local'}</td>
                      <td className="py-2 text-right text-ink-muted whitespace-nowrap">
                        {new Date(ev.created_at).toLocaleTimeString()}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
