import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildConsoleAlerts, serverNeedsAttention } from '../src/components/console/auditUtils.ts';
import type { AuditEvent } from '../src/lib/api.ts';

function failedLogin(id: number): AuditEvent {
  return {
    id,
    event_type: 'auth.failed',
    detail: 'failed login for "dev"',
    client_ip: '127.0.0.1',
    created_at: '2026-12-21T20:00:00Z',
  };
}

test('one or two mistyped passwords do not mark server status as Needs a look', () => {
  const one = buildConsoleAlerts({
    health: { status: 'ok', database_ok: true },
    libraries: [],
    events: [failedLogin(1)],
    dismissedIds: new Set(),
  });
  assert.equal(one.length, 1);
  assert.equal(serverNeedsAttention(one), false);

  const two = buildConsoleAlerts({
    health: { status: 'ok', database_ok: true },
    libraries: [],
    events: [failedLogin(1), failedLogin(2)],
    dismissedIds: new Set(),
  });
  assert.equal(two.length, 2);
  assert.equal(serverNeedsAttention(two), false);
});

test('repeated failed logins (3+), rate limits, or scan errors mark server as Needs a look', () => {
  const three = buildConsoleAlerts({
    health: { status: 'ok', database_ok: true },
    libraries: [],
    events: [failedLogin(1), failedLogin(2), failedLogin(3)],
    dismissedIds: new Set(),
  });
  assert.equal(serverNeedsAttention(three), true);

  const rateLimited = buildConsoleAlerts({
    health: { status: 'ok', database_ok: true },
    libraries: [],
    events: [{ ...failedLogin(4), event_type: 'auth.rate_limited' }],
    dismissedIds: new Set(),
  });
  assert.equal(serverNeedsAttention(rateLimited), true);

  const scanErr = buildConsoleAlerts({
    health: { status: 'ok', database_ok: true },
    libraries: [
      {
        id: 'lib-1',
        name: 'Movies',
        kind: 'movies',
        root_path: '/media/movies',
        item_count: 10,
        scan: { running: false, errors: 1, last_error: 'probe failed' },
      },
    ],
    events: [],
    dismissedIds: new Set(),
  });
  assert.equal(serverNeedsAttention(scanErr), true);
});
