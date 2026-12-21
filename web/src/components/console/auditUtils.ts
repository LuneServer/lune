import type { AuditEvent, HealthStatus, Library } from '../../lib/api';

export interface EventMeta {
  label: string;
  category: 'auth' | 'admin' | 'user' | 'alert';
  badgeClass: string;
}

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
    alerts.push({
      id,
      severity: ev.event_type === 'auth.rate_limited' ? 'error' : 'warn',
      kind:
        ev.event_type === 'auth.rate_limited'
          ? 'rate_limited'
          : ev.event_type === 'auth.disabled'
            ? 'disabled_account'
            : 'failed_login',
      title: getEventMeta(ev.event_type).label,
      detail: `${ev.detail || ev.event_type}${ev.client_ip ? ` · ${ev.client_ip}` : ''}`,
      actionLabel: 'View activity',
      actionSection: 'activity',
    });
  }

  return alerts;
}

const EVENT_WORDS: Record<string, string> = {
  'auth.login': 'Signed in',
  'auth.logout': 'Signed out',
  'auth.device_login': 'Signed in on a device',
  'auth.device_approved': 'Device approved',
  'auth.device_denied': 'Device denied',
  'auth.invite_accepted': 'Invite accepted',
  'auth.other_sessions_revoked': 'Signed out other sessions',
  'auth.pair_ticket_redeemed': 'Device paired',
  'setup.completed': 'Server set up',
  'admin.ip_unbanned': 'IP address unbanned',
  'admin.totp_reset': 'Two-factor reset',
  'admin.totp_policy_updated': 'Two-factor policy changed',
  'admin.pin_set': 'PIN set',
  'admin.pin_cleared': 'PIN cleared',
};

/** "admin.user_role_changed" → "User role changed": audit codes in words, with hand-written ones for the common sign-in events. */
export function humanizeEvent(eventType: string): string {
  if (EVENT_WORDS[eventType]) return EVENT_WORDS[eventType];
  const tail = eventType.includes('.') ? eventType.slice(eventType.indexOf('.') + 1) : eventType;
  const words = tail
    .replace(/[._]+/g, ' ')
    .replace(/\bapi\b/g, 'API')
    .replace(/\bip\b/g, 'IP')
    .replace(/\bconfig\b/g, 'settings')
    .trim();
  return words ? words[0].toUpperCase() + words.slice(1) : eventType;
}

export function getEventMeta(eventType: string): EventMeta {
  switch (eventType) {
    case 'auth.rate_limited':
      return {
        label: 'Rate-limited login blocked',
        category: 'alert',
        badgeClass: 'bg-danger/15 text-danger',
      };
    case 'auth.failed':
      return {
        label: 'Failed sign-in attempt',
        category: 'alert',
        badgeClass: 'bg-warning/15 text-warning',
      };
    case 'auth.disabled':
      return {
        label: 'Disabled account blocked',
        category: 'alert',
        badgeClass: 'bg-danger/15 text-danger',
      };
    case 'auth.login':
    case 'auth.device_login':
    case 'auth.device_approved':
    case 'auth.invite_accepted':
    case 'setup.completed':
      return {
        label: humanizeEvent(eventType),
        category: 'auth',
        badgeClass: 'bg-tone/[0.08] text-ink',
      };
    default:
      if (eventType.startsWith('admin.')) {
        return {
          label: humanizeEvent(eventType),
          category: 'admin',
          badgeClass: 'bg-tone/[0.08] text-ink',
        };
      }
      if (eventType.startsWith('user.')) {
        return {
          label: humanizeEvent(eventType),
          category: 'user',
          badgeClass: 'bg-tone/[0.08] text-ink',
        };
      }
      return {
        label: humanizeEvent(eventType),
        category: 'auth',
        badgeClass: 'bg-tone/[0.08] text-ink',
      };
  }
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
