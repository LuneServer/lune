import type { AuditEvent, HealthStatus, Library } from '../../lib/api';
import { describeEvent, sentenceText } from './activityText.ts';

export interface ConsoleAlert {
  id: string;
  severity: 'error' | 'warn';
  kind?: 'degraded' | 'scan' | 'rate_limited' | 'disabled_account' | 'failed_login';
  title: string;
  detail: string;
  actionLabel?: string;
  actionSection?: 'libraries' | 'activity';
}

/**
 * True when active alerts are serious enough to turn the Server status card from "Healthy" to
 * "Needs a look". An isolated mistyped password stays visible in the alerts list without marking
 * the whole server unhealthy; repeated failed logins (3+), rate-limits, disabled account blocks,
 * scan errors, or errors do escalate the server status.
 */
export function serverNeedsAttention(alerts: readonly ConsoleAlert[]): boolean {
  let failedLogins = 0;
  for (const al of alerts) {
    if (al.severity === 'error' || al.kind !== 'failed_login') return true;
    failedLogins += 1;
    if (failedLogins >= 3) return true;
  }
  return false;
}

export function isAlertEvent(ev: AuditEvent): boolean {
  return (
    ev.event_type === 'auth.failed' ||
    ev.event_type === 'auth.rate_limited' ||
    ev.event_type === 'auth.disabled'
  );
}

export function buildConsoleAlerts(params: {
  health: HealthStatus | null;
  libraries: Library[];
  events: AuditEvent[];
  dismissedIds: Set<string>;
}): ConsoleAlert[] {
  const { health, libraries, events, dismissedIds } = params;
  const alerts: ConsoleAlert[] = [];

  if (health && (health.status !== 'ok' || !health.database_ok)) {
    const id = `server-degraded:${health.status}:${health.database_ok ? 'dbok' : 'dberr'}`;
    if (!dismissedIds.has(id)) {
      alerts.push({
        id,
        severity: 'error',
        kind: 'degraded',
        title: 'Server health degraded',
        detail: health.database_ok
          ? `Edge status reported "${health.status}".`
          : 'SQLite database health check is failing.',
      });
    }
  }

  for (const lib of libraries) {
    if (lib.scan && (lib.scan.errors > 0 || lib.scan.last_error)) {
      const stamp = lib.scan.finished_at || lib.scan.last_error || String(lib.scan.errors);
      const id = `scan-err:${lib.id}:${stamp}`;
      if (!dismissedIds.has(id)) {
        alerts.push({
          id,
          severity: 'warn',
          kind: 'scan',
          title: `Scan errors in ${lib.name}`,
          detail:
            lib.scan.last_error ||
            `${lib.scan.errors} file(s) failed to probe or index during the last scan.`,
          actionLabel: 'Inspect libraries',
          actionSection: 'libraries',
        });
      }
    }
  }

  for (const ev of events) {
    if (!isAlertEvent(ev)) continue;
    const id = `audit-${ev.id}`;
    if (dismissedIds.has(id)) continue;
    const text = describeEvent(ev);
    alerts.push({
      id,
      severity: ev.event_type === 'auth.rate_limited' ? 'error' : 'warn',
      kind:
        ev.event_type === 'auth.rate_limited'
          ? 'rate_limited'
          : ev.event_type === 'auth.disabled'
            ? 'disabled_account'
            : 'failed_login',
      title: sentenceText(text),
      detail: [text.note, ev.client_ip, formatEventTime(ev.created_at)].filter(Boolean).join(' · '),
      actionLabel: 'View activity',
      actionSection: 'activity',
    });
  }

  return alerts;
}

export type ActivityFilter = 'all' | 'look' | 'signins' | 'changes' | 'requests';

export const ACTIVITY_FILTERS: readonly { id: ActivityFilter; label: string }[] = [
  { id: 'all', label: 'Everything' },
  { id: 'look', label: 'Needs a look' },
  { id: 'signins', label: 'Sign-ins' },
  { id: 'changes', label: 'Changes' },
  { id: 'requests', label: 'Requests' },
];

const REQUEST_EVENT = /^(?:request\.|admin\.request_)/;
/** Sign-in settings people change for themselves: found under both Sign-ins and Changes. */
const OWN_SECURITY_EVENT = /^auth\.(?:totp_(?:enabled|disabled)|pin_(?:set|cleared))$/;

/** Goes by prefix, so an event this client doesn't know still turns up where people look for it. */
export function inFilter(ev: AuditEvent, filter: ActivityFilter): boolean {
  const type = ev.event_type;
  switch (filter) {
    case 'all':
      return true;
    case 'look':
      return isAlertEvent(ev);
    case 'signins':
      return /^(?:auth|setup|airlock|security)\./.test(type);
    case 'changes':
      return (/^(?:admin|user|household|importer)\./.test(type) && !REQUEST_EVENT.test(type)) || OWN_SECURITY_EVENT.test(type);
    case 'requests':
      return REQUEST_EVENT.test(type);
  }
}

/** Matches what a row says and everything the log holds behind it. */
export function matchesSearch(ev: AuditEvent, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const text = describeEvent(ev);
  return [
    sentenceText(text),
    text.note,
    ev.event_type,
    ev.detail,
    ev.client_ip,
    ev.actor?.username,
    ev.target?.username,
  ].some((s) => s?.toLowerCase().includes(q));
}

/** Everything a row shows when it is opened needs the full date, the seconds and the time zone. */
export function formatExactTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const date = d.toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' });
  const time = d.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'short',
  });
  return `${date}, ${time}`;
}

/** Time for today's events, date and time for older ones, so a list spanning days reads in order. */
export function formatEventTime(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return time;
  const date = d.toLocaleDateString([], {
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  });
  return `${date}, ${time}`;
}
