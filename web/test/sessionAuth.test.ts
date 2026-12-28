import assert from 'node:assert/strict';
import { test } from 'node:test';

import { api, ApiError } from '../src/lib/api.ts';
import { subscribeServerEvents } from '../src/lib/events.ts';
import {
  formatBootstrapError,
  isSessionExpiredUnauthorized,
  notifyUnauthorized,
  parseRetryAfterSeconds,
  resetUnauthorizedNotice,
  setOnUnauthorized,
  verifySessionOnResume,
  type ResumeSessionStatus,
} from '../src/lib/sessionAuth.ts';

function headersOf(entries: Record<string, string> = {}): Headers {
  return new Headers(entries);
}

test('isSessionExpiredUnauthorized identifies expired sessions while excluding public/probe and interactive challenges', () => {
  // Normal signed-in endpoints -> session expired.
  assert.equal(isSessionExpiredUnauthorized('/api/v1/libraries', 401, headersOf(), 'authentication required'), true);
  assert.equal(isSessionExpiredUnauthorized('/api/v1/continue-watching', 401, headersOf(), 'authentication required'), true);
  assert.equal(isSessionExpiredUnauthorized('/api/v1/admin/streams?foo=1', 401, headersOf(), 'authentication required'), true);

  // Non-401 statuses never trigger sign-out.
  assert.equal(isSessionExpiredUnauthorized('/api/v1/libraries', 403, headersOf(), 'forbidden'), false);
  assert.equal(isSessionExpiredUnauthorized('/api/v1/libraries', 429, headersOf(), 'rate limit exceeded'), false);

  // Public / bootstrap / probe auth endpoints never trigger global sign-out.
  for (const path of [
    '/api/v1/auth/me',
    '/api/v1/auth/login',
    '/api/v1/auth/refresh',
    '/api/v1/auth/device/token',
    '/api/v1/auth/pair/redeem',
    '/api/v1/setup',
  ]) {
    assert.equal(isSessionExpiredUnauthorized(path, 401, headersOf(), 'authentication required'), false, path);
  }

  // Challenge headers (PIN, owner approval, TOTP, setup code) never trigger sign-out.
  assert.equal(
    isSessionExpiredUnauthorized('/api/v1/profiles/switch', 401, headersOf({ 'X-Lune-Profile-Auth-Error': 'invalid_pin' }), 'invalid profile PIN'),
    false,
  );
  assert.equal(
    isSessionExpiredUnauthorized('/api/v1/profiles/switch', 401, headersOf({ 'X-Lune-PIN-Required': 'true' }), 'profile PIN required'),
    false,
  );
  assert.equal(
    isSessionExpiredUnauthorized('/api/v1/profiles/switch', 401, headersOf({ 'X-Lune-Owner-Auth-Required': 'password' }), 'household owner password required'),
    false,
  );
  assert.equal(
    isSessionExpiredUnauthorized('/api/v1/auth/login', 401, headersOf({ 'X-Lune-TOTP-Required': 'true' }), 'two-factor authentication code required'),
    false,
  );

  // Wrong current password or wrong TOTP code on interactive account endpoints must NOT sign the user out.
  assert.equal(
    isSessionExpiredUnauthorized('/api/v1/users/me/password', 401, headersOf(), 'invalid username or password'),
    false,
  );
  assert.equal(
    isSessionExpiredUnauthorized('/api/v1/users/me/totp/enable', 401, headersOf(), 'invalid two-factor authentication code'),
    false,
  );
  assert.equal(
    isSessionExpiredUnauthorized('/api/v1/users/me/totp/disable', 401, headersOf(), 'invalid username or password'),
    false,
  );
  assert.equal(
    isSessionExpiredUnauthorized('/api/v1/users/me/pin', 401, headersOf(), 'invalid current password'),
    false,
  );

  // A genuinely dead session hitting those endpoints (rejected by defaultDenyAuthMiddleware) DOES sign out.
  assert.equal(
    isSessionExpiredUnauthorized('/api/v1/users/me/password', 401, headersOf(), 'authentication required'),
    true,
  );
  assert.equal(
    isSessionExpiredUnauthorized('/api/v1/profiles/switch', 401, headersOf(), 'authentication required'),
    true,
  );
});

test('notifyUnauthorized coalesces concurrent 401s until reset', () => {
  let count = 0;
  setOnUnauthorized(() => {
    count += 1;
  });
  try {
    notifyUnauthorized();
    notifyUnauthorized();
    notifyUnauthorized();
    assert.equal(count, 1);

    resetUnauthorizedNotice();
    notifyUnauthorized();
    assert.equal(count, 2);
  } finally {
    setOnUnauthorized(null);
  }
});

test('verifySessionOnResume deduplicates concurrent probes and handles ok, 401, and 429', async () => {
  let signOuts = 0;
  setOnUnauthorized(() => {
    signOuts += 1;
  });

  try {
    // 1. Concurrent resume callers share a single /auth/me check when session is expired.
    let probeCalls = 0;
    const check401 = () =>
      new Promise<void>((_resolve, reject) => {
        probeCalls += 1;
        setTimeout(() => reject(new ApiError(401, 'authentication required')), 5);
      });
    const [r1, r2, r3] = await Promise.all([
      verifySessionOnResume(check401),
      verifySessionOnResume(check401),
      verifySessionOnResume(check401),
    ]);
    assert.equal(probeCalls, 1);
    assert.deepEqual([r1, r2, r3], ['expired', 'expired', 'expired']);
    assert.equal(signOuts, 1);

    // 2. Valid session resolves ok and resets unauthorized guard.
    const okRes = await verifySessionOnResume(async () => ({ user: { id: 'u1' } }));
    assert.equal(okRes, 'ok');

    // 3. 429 or transient network failure does NOT sign the user out, and blocks fan-out ('retry').
    const rlRes = await verifySessionOnResume(async () => {
      throw new ApiError(429, 'rate limit exceeded', false, undefined, false, 900);
    });
    assert.equal(rlRes, 'retry');
    assert.equal(signOuts, 1);
  } finally {
    setOnUnauthorized(null);
  }
});

test('parseRetryAfterSeconds and formatBootstrapError handle 429 Retry-After and network faults', () => {
  assert.equal(parseRetryAfterSeconds('900'), 900);
  assert.equal(parseRetryAfterSeconds('0'), undefined);
  assert.equal(parseRetryAfterSeconds(''), undefined);
  const now = Date.UTC(2026, 11, 28, 11, 0, 0);
  assert.equal(parseRetryAfterSeconds('Mon, 28 Dec 2026 11:02:30 GMT', now), 150);

  const ban15m = formatBootstrapError(new ApiError(429, 'rate limit exceeded', false, undefined, false, 900));
  assert.equal(ban15m.title, 'Too many requests');
  assert.equal(ban15m.message, 'Please wait 15 minutes and try again.');

  const shortWait = formatBootstrapError(new ApiError(429, 'rate limit exceeded', false, undefined, false, 45));
  assert.equal(shortWait.message, 'Please wait 45 seconds and try again.');

  const noHeader = formatBootstrapError(new ApiError(429, 'rate limit exceeded'));
  assert.equal(noHeader.title, 'Too many requests');
  assert.equal(noHeader.message, 'Please wait a few minutes and try again.');

  const offline = formatBootstrapError(new TypeError('Failed to fetch'));
  assert.equal(offline.title, 'Couldn’t connect to Lune');
  assert.match(offline.message, /reach the server/i);
});

test('api request() triggers global sign-out once on 401 session expiry, never on PIN/password challenges, and parses Retry-After', async () => {
  const origFetch = globalThis.fetch;
  let signOuts = 0;
  setOnUnauthorized(() => {
    signOuts += 1;
  });

  try {
    // 1. Wrong current password on changePassword must NOT trigger sign-out.
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ detail: 'invalid username or password' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    await assert.rejects(
      () => api.changePassword({ current_password: 'wrong', new_password: 'new-password-1' }),
      (err: unknown) => err instanceof ApiError && err.status === 401,
    );
    assert.equal(signOuts, 0);

    // 2. Profile PIN challenge must NOT trigger sign-out.
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ detail: 'profile PIN required' }), {
        status: 401,
        headers: {
          'Content-Type': 'application/json',
          'X-Lune-Profile-Auth-Error': 'pin_required',
          'X-Lune-PIN-Required': 'true',
        },
      });
    await assert.rejects(
      () => api.switchProfile({ profile_id: 'p2' }),
      (err: unknown) => err instanceof ApiError && err.profileAuthError === 'pin_required',
    );
    assert.equal(signOuts, 0);

    // 3. Expired session 401 on normal API calls triggers onUnauthorized exactly once across concurrent calls.
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ detail: 'authentication required' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    await Promise.allSettled([api.listLibraries(), api.getContinueWatching(), api.getNextUp()]);
    assert.equal(signOuts, 1);

    // 4. 429 on getSystemInfo attaches parsed retryAfterSeconds.
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ status: 429, title: 'Too Many Requests', detail: 'rate limit exceeded' }), {
        status: 429,
        headers: { 'Content-Type': 'application/json', 'Retry-After': '900' },
      });
    await assert.rejects(
      () => api.getSystemInfo(),
      (err: unknown) => err instanceof ApiError && err.status === 429 && err.retryAfterSeconds === 900,
    );
  } finally {
    globalThis.fetch = origFetch;
    setOnUnauthorized(null);
  }
});

test('subscribeServerEvents retries after transient visibility-resume failure and reconnects on ok or online', async () => {
  const g = globalThis as Record<string, unknown>;
  const origWindow = g.window;
  const origDocument = g.document;
  const origEventSource = g.EventSource;

  const winListeners = new Map<string, Set<() => void>>();
  const docListeners = new Map<string, Set<() => void>>();
  let hidden = false;
  let openedStreams = 0;
  let closedStreams = 0;

  class FakeEventSource {
    static CLOSED = 2;
    readyState = 1;
    onerror: (() => void) | null = null;
    constructor() {
      openedStreams += 1;
    }
    addEventListener() {}
    removeEventListener() {}
    close() {
      closedStreams += 1;
    }
  }

  g.window = {
    addEventListener(type: string, fn: () => void) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      winListeners.get(type)?.delete(fn);
    },
  };
  g.document = {
    get hidden() {
      return hidden;
    },
    addEventListener(type: string, fn: () => void) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      docListeners.get(type)?.delete(fn);
    },
  };
  g.EventSource = FakeEventSource;

  const fireVisibility = (nextHidden: boolean) => {
    hidden = nextHidden;
    for (const fn of docListeners.get('visibilitychange') ?? []) fn();
  };
  const fireOnline = () => {
    for (const fn of [...(winListeners.get('online') ?? [])]) fn();
  };

  try {
    // 1. Timer retry recovers after transient 'retry' -> 'ok'.
    const results: ResumeSessionStatus[] = ['retry', 'ok'];
    let verifyCalls = 0;
    let resumed = 0;
    const unsub = subscribeServerEvents({
      onEvent: () => {},
      onVisibilityResume: () => {
        resumed += 1;
      },
      verifySession: async () => {
        verifyCalls += 1;
        return results.shift() ?? 'ok';
      },
      resumeThresholdMs: 0,
      retryDelayMs: 15,
    });

    assert.equal(openedStreams, 1);
    fireVisibility(true);
    assert.equal(closedStreams, 1);
    fireVisibility(false);

    // Wait one microtask: first check returns 'retry', so SSE stays closed and retry timer is scheduled.
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(verifyCalls, 1);
    assert.equal(openedStreams, 1);
    assert.equal(resumed, 0);
    assert.equal(winListeners.get('online')?.size ?? 0, 1);

    // Wait for retry timer to fire -> returns 'ok' -> SSE reopens and onVisibilityResume fires.
    await new Promise((r) => setTimeout(r, 35));
    assert.equal(verifyCalls, 2);
    assert.equal(openedStreams, 2);
    assert.equal(resumed, 1);
    assert.equal(winListeners.get('online')?.size ?? 0, 0);

    // 2. 'online' event triggers immediate recovery without waiting for backoff timer.
    results.push('retry', 'ok');
    fireVisibility(true);
    fireVisibility(false);
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(verifyCalls, 3);
    assert.equal(openedStreams, 2);
    fireOnline();
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(verifyCalls, 4);
    assert.equal(openedStreams, 3);
    assert.equal(resumed, 2);

    // 3. 'expired' leaves SSE closed and cleans up any online listener.
    results.push('expired');
    fireVisibility(true);
    fireVisibility(false);
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(verifyCalls, 5);
    assert.equal(openedStreams, 3);
    assert.equal(resumed, 2);
    assert.equal(winListeners.get('online')?.size ?? 0, 0);

    unsub();
  } finally {
    g.window = origWindow;
    g.document = origDocument;
    g.EventSource = origEventSource;
  }
});
