// Scheduled audit-alert pass.
//
// The pass is the glue between the five-minute reconciliation scheduler and the
// durable dispatcher. These tests drive the real dispatcher and the real memory
// store through the pass: a FAILED snapshot sends one message per recipient, the
// next pass is suppressed, and clearing the condition sends one recovery. No
// real address, transport or database is involved.

import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  AUDIT_ALERT_BACKUP_1_ENV,
  AUDIT_ALERT_BACKUP_2_ENV,
  AUDIT_ALERT_OWNER_ENV,
  dispatchAuditAlert as dispatchAuditAlertImpl,
} from '../src/services/auditAlert.service.ts';
import { createMemoryAuditAlertStore } from '../src/services/auditAlertState.service.ts';
import {
  runAuditAlertPass,
  startAuditAlertScheduler,
} from '../src/services/auditAlertScheduler.service.ts';

const AT = new Date('2026-11-24T12:00:00.000Z');
const quiet = { log() {}, error() {} };
const VALUES = {
  [AUDIT_ALERT_OWNER_ENV]: 'owner@example.com',
  [AUDIT_ALERT_BACKUP_1_ENV]: 'backup1@example.com',
  [AUDIT_ALERT_BACKUP_2_ENV]: 'backup2@example.com',
};
const EMPTY_OLDEST = { at: null, ageMs: null, statusSince: null, statusAgeMs: null };

function snapshot({ failed = 0, failedStatusAgeMs = null } = {}) {
  const iso = (ms) => (ms == null ? null : new Date(AT.getTime() - ms).toISOString());
  return {
    now: AT.toISOString(),
    outbox: {
      counts: { PENDING: 0, SENDING: 0, DELIVERED: 0, FAILED: failed },
      oldest: {
        PENDING: { ...EMPTY_OLDEST },
        SENDING: { ...EMPTY_OLDEST },
        DELIVERED: { ...EMPTY_OLDEST },
        FAILED: {
          at: iso(failedStatusAgeMs),
          ageMs: failedStatusAgeMs,
          statusSince: iso(failedStatusAgeMs),
          statusAgeMs: failedStatusAgeMs,
        },
      },
    },
    failedOverdue: { count: 0, thresholdMs: 900_000, oldestAt: null, oldestAgeMs: null },
    failedAttempts: {
      attentionThreshold: 3,
      pageThreshold: 6,
      atLeast3: 0,
      atLeast6: 0,
      max: 0,
    },
    unmarked: {
      total: 0,
      overdue: 0,
      thresholdMs: 600_000,
      oldestAt: null,
      oldestAgeMs: null,
      overdueOldestAt: null,
      overdueOldestAgeMs: null,
      byProducer: { productImports: 0, movements: 0, poReceipts: 0 },
      overdueByProducer: { productImports: 0, movements: 0, poReceipts: 0 },
    },
    repair: {
      passes: 0,
      lastPassAt: null,
      movement: { scanned: 0, groups: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 },
      po: { scanned: 0, groups: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 },
      imports: { scanned: 0, groups: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 },
      outbox: { scanned: 0, groups: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 },
    },
    alerts: [],
  };
}

let store;
let sent;

function run(health, now = AT) {
  return runAuditAlertPass({
    now,
    logger: quiet,
    isConnected: () => true,
    readHealth: async () => health,
    dispatch: (value, options = {}) =>
      dispatchAuditAlertImpl(value, {
        values: VALUES,
        testProcess: false,
        store,
        send: async (message) => {
          sent.push(message);
          return { id: `fake-${sent.length}` };
        },
        logger: quiet,
        ...options,
      }),
  });
}

beforeEach(() => {
  store = createMemoryAuditAlertStore();
  sent = [];
});

describe('scheduled audit-alert pass', () => {
  it('sends one message per recipient and suppresses the next five-minute pass', async () => {
    const first = await run(snapshot({ failed: 3 }));
    assert.equal(first.action, 'dispatched');
    assert.equal(first.result.action, 'sent');
    assert.equal(first.result.severity, 'P2');
    assert.equal(sent.length, 3);

    const second = await run(snapshot({ failed: 3 }), new Date(AT.getTime() + 5 * 60_000));
    assert.equal(second.action, 'dispatched');
    assert.equal(second.result.action, 'suppressed');
    assert.equal(sent.length, 3, 'a five-minute scheduler must not resend an unchanged condition');
  });

  it('sends one recovery after the condition clears and then stays quiet', async () => {
    await run(snapshot({ failed: 3 }));
    assert.equal(sent.length, 3);

    const recovered = await run(snapshot(), new Date(AT.getTime() + 10 * 60_000));
    assert.equal(recovered.action, 'dispatched');
    assert.equal(recovered.result.action, 'recovery-sent');
    assert.equal(sent.length, 6);

    const quietPass = await run(snapshot(), new Date(AT.getTime() + 15 * 60_000));
    assert.equal(quietPass.action, 'dispatched');
    assert.equal(quietPass.result.action, 'none');
    assert.equal(sent.length, 6);
  });

  it('returns a bounded result when the database is unavailable, health fails or dispatch throws', async () => {
    let read = false;
    const disconnected = await runAuditAlertPass({
      logger: quiet,
      isConnected: () => false,
      readHealth: async () => {
        read = true;
        return snapshot();
      },
    });
    assert.equal(disconnected.action, 'not-connected');
    assert.equal(read, false);

    const unavailable = await runAuditAlertPass({
      logger: quiet,
      isConnected: () => true,
      readHealth: async () => null,
    });
    assert.equal(unavailable.action, 'health-unavailable');

    const failed = await runAuditAlertPass({
      logger: quiet,
      isConnected: () => true,
      readHealth: async () => {
        throw new Error('database read failed');
      },
    });
    assert.equal(failed.action, 'error');

    const dispatchFailed = await runAuditAlertPass({
      logger: quiet,
      isConnected: () => true,
      readHealth: async () => snapshot(),
      dispatch: async () => {
        throw new Error('state unavailable');
      },
    });
    assert.equal(dispatchFailed.action, 'error');
  });

  it('runs on its initial timer, repeats on the interval and stops cleanly', async () => {
    let calls = 0;
    const handle = startAuditAlertScheduler({
      intervalMs: 1000,
      initialDelayMs: 5,
      logger: quiet,
      runPass: async () => {
        calls += 1;
        return { action: 'not-connected' };
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(calls >= 1, true, 'the initial timer must run the pass');
    await new Promise((resolve) => setTimeout(resolve, 1000));
    assert.equal(calls >= 2, true, 'the interval timer must run a later pass');

    handle.stop();
    const afterStop = calls;
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(calls, afterStop, 'a stopped scheduler must not run another pass');
    assert.equal(await handle.runNow(), null, 'manual runs are refused after stop');
  });

  it('does not overlap a slow pass and cannot be started twice by the same tick', async () => {
    let calls = 0;
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const handle = startAuditAlertScheduler({
      initialDelayMs: 60_000,
      intervalMs: 60_000,
      logger: quiet,
      runPass: async () => {
        calls += 1;
        await gate;
        return { action: 'not-connected' };
      },
    });

    const first = handle.runNow();
    assert.equal(await handle.runNow(), null, 'a second pass must not overlap the first');
    assert.equal(calls, 1);
    release();
    assert.deepEqual(await first, { action: 'not-connected' });
    handle.stop();
  });

  it('is wired into server boot independently of recovery', () => {
    const source = readFileSync(
      new URL('../src/config/startup.ts', import.meta.url),
      'utf8',
    );
    assert.match(source, /startAuditAlertScheduler\(\{ logger \}\)/);
    assert.doesNotMatch(source, /runAuditAlertPass/);
  });
});
