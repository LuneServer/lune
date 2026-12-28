import { formatServerError } from './errorMessage.ts';

/**
 * Auth and bootstrap endpoints whose 401 responses are handled directly by the caller
 * (sign-in failure, setup code prompt, initial /auth/me probe, token flows) and must
 * never trigger a global session-expired sign-out.
 */
const PUBLIC_OR_PROBE_AUTH_PATHS = new Set([
  '/api/v1/auth/me',
  '/api/v1/auth/login',
  '/api/v1/auth/refresh',
  '/api/v1/auth/device/token',
  '/api/v1/auth/pair/redeem',
  '/api/v1/setup',
]);

/**
 * Authenticated endpoints that return 401 when the user enters a wrong current password,
 * PIN, or TOTP code. A 401 on these paths only means the session itself expired when the
 * server's auth middleware rejected the request with "authentication required".
 */
const INTERACTIVE_CHALLENGE_PATHS = new Set([
  '/api/v1/users/me/password',
  '/api/v1/users/me/pin',
  '/api/v1/users/me/totp/enable',
  '/api/v1/users/me/totp/disable',
  '/api/v1/profiles/switch',
]);

const CHALLENGE_HEADERS = [
  'X-Lune-Profile-Auth-Error',
  'X-Lune-PIN-Required',
  'X-Lune-Owner-Auth-Required',
  'X-Lune-TOTP-Required',
  'X-Lune-Setup-Token-Required',
] as const;

export interface HeaderLookup {
  get(name: string): string | null;
}

/**
 * Reports whether an HTTP 401 response indicates that the user's signed-in session has
 * expired or been revoked (as opposed to a login/setup error, /auth/me probe, or an
 * interactive PIN/password/TOTP verification challenge).
 */
export function isSessionExpiredUnauthorized(
  path: string,
  status: number,
  headers: HeaderLookup | null | undefined,
  detail: string,
): boolean {
  if (status !== 401) return false;
  const pathname = path.split('?')[0];
  if (PUBLIC_OR_PROBE_AUTH_PATHS.has(pathname)) return false;

  if (headers) {
    for (const h of CHALLENGE_HEADERS) {
      if (headers.get(h)) return false;
    }
  }

  if (INTERACTIVE_CHALLENGE_PATHS.has(pathname)) {
    return detail.trim().toLowerCase() === 'authentication required';
  }

  return true;
}

let unauthorizedHandler: (() => void) | null = null;
let unauthorizedNotified = false;

/** Registers (or clears) the global handler invoked once when a signed-in session expires. */
export function setOnUnauthorized(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
  unauthorizedNotified = false;
}

/** Allows future 401 session-expiry responses to trigger the global handler again. */
export function resetUnauthorizedNotice(): void {
  unauthorizedNotified = false;
}

/** Invokes the registered unauthorized handler at most once until reset. */
export function notifyUnauthorized(): void {
  if (unauthorizedNotified || !unauthorizedHandler) return;
  unauthorizedNotified = true;
  unauthorizedHandler();
}

export type ResumeSessionStatus = 'ok' | 'expired' | 'retry';

let resumeCheckInFlight: Promise<ResumeSessionStatus> | null = null;

/**
 * Verifies the active session via a single deduplicated probe (e.g. GET /api/v1/auth/me,
 * which is exempt from EdgeGuard abuse strikes) before visibility-resume listeners fan out
 * parallel API requests.
 */
export function verifySessionOnResume(
  checkMe: () => Promise<unknown>,
): Promise<ResumeSessionStatus> {
  if (resumeCheckInFlight) return resumeCheckInFlight;
  const pending = (async (): Promise<ResumeSessionStatus> => {
    try {
      await checkMe();
      resetUnauthorizedNotice();
      return 'ok';
    } catch (err) {
      const status = typeof err === 'object' && err !== null && 'status' in err ? (err as { status?: unknown }).status : undefined;
      if (status === 401) {
        notifyUnauthorized();
        return 'expired';
      }
      return 'retry';
    }
  })().finally(() => {
    if (resumeCheckInFlight === pending) {
      resumeCheckInFlight = null;
    }
  });
  resumeCheckInFlight = pending;
  return pending;
}

/** Parses an HTTP Retry-After header (seconds or HTTP-date) into positive seconds. */
export function parseRetryAfterSeconds(header: string | null | undefined, nowMs = Date.now()): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) {
    const secs = Number(trimmed);
    return Number.isFinite(secs) && secs > 0 ? secs : undefined;
  }
  const ts = Date.parse(trimmed);
  if (!Number.isFinite(ts)) return undefined;
  const diffSecs = Math.ceil((ts - nowMs) / 1000);
  return diffSecs > 0 ? diffSecs : undefined;
}

function formatWaitDuration(seconds: number): string {
  if (seconds < 60) {
    return seconds === 1 ? '1 second' : `${seconds} seconds`;
  }
  const mins = Math.ceil(seconds / 60);
  if (mins < 60) {
    return mins === 1 ? '1 minute' : `${mins} minutes`;
  }
  const hours = Math.ceil(mins / 60);
  return hours === 1 ? '1 hour' : `${hours} hours`;
}

/** Formats a bootstrap (/api/v1/system/info) failure into a title and plain user message. */
export function formatBootstrapError(err: unknown): { title: string; message: string } {
  const status =
    typeof err === 'object' && err !== null && 'status' in err ? (err as { status?: unknown }).status : undefined;
  const retryAfterSeconds =
    typeof err === 'object' && err !== null && 'retryAfterSeconds' in err
      ? (err as { retryAfterSeconds?: unknown }).retryAfterSeconds
      : undefined;

  if (status === 429) {
    const wait =
      typeof retryAfterSeconds === 'number' && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
        ? formatWaitDuration(retryAfterSeconds)
        : 'a few minutes';
    return {
      title: 'Too many requests',
      message: `Please wait ${wait} and try again.`,
    };
  }

  return {
    title: 'Couldn’t connect to Lune',
    message: formatServerError(err, 'Lune couldn’t be reached. Check that the server is running and try again.'),
  };
}
