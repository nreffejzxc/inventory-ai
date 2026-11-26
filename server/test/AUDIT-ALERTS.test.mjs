// Audit-outbox alert routing.
//
// These tests are DB-free: they drive the configuration reader, the severity table and the
// transition dispatcher with value bags and a fake transport. No message leaves the process,
// no address is real, and every case asserts the property that matters operationally — a
// configured owner and backups are each mailed once, a missing or malformed value never
// crashes the monitor, and a five-minute scheduler cannot turn one stuck row into a flood.

import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import {
  auditEmailHealth,
  recordAuditEmailDeliveryConfirmation,
  recordAuditEmailDeliveryFailure,
  recordAuditEmailDeliverySuccess,
  resetAuditEmailHealth,
} from '../src/services/auditEmailHealth.service.ts';
import { createMemoryAuditAlertStore } from '../src/services/auditAlertState.service.ts';
import { createHealthRouter } from '../src/routes/health.routes.ts';
import {
  AUDIT_ALERT_BACKUP_1_ENV,
  AUDIT_ALERT_BACKUP_2_ENV,
  AUDIT_ALERT_OWNER_ENV,
  AUDIT_ALERT_MAX_RETRIES,
  AUDIT_ALERT_RETRY_BASE_MS,
  AUDIT_ALERT_RETRY_MAX_MS,
  auditAlertConfig,
  auditAlertConfigurationLine,
  auditAlertRetryDelayMs,
  dispatchAuditAlert as dispatchAuditAlertImpl,
  evaluateAuditAlert,
} from '../src/services/auditAlert.service.ts';

const AT = new Date('2026-11-23T12:00:00.000Z');
const quiet = { log() {}, error() {} };
const EMPTY_OLDEST = { at: null, ageMs: null, statusSince: null, statusAgeMs: null };

function snapshot({
  failed = 0,
  failedStatusAgeMs = null,
  failedOverdue = 0,
  failedOverdueAgeMs = null,
  failedAtLeast3 = 0,
  failedAtLeast6 = 0,
  unmarkedOverdue = 0,
  unmarkedOverdueAgeMs = null,
} = {}) {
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
    failedOverdue: {
      count: failedOverdue,
      thresholdMs: 15 * 60_000,
      oldestAt: iso(failedOverdueAgeMs),
      oldestAgeMs: failedOverdueAgeMs,
    },
    failedAttempts: {
      attentionThreshold: 3,
      pageThreshold: 6,
      atLeast3: failedAtLeast3,
      atLeast6: failedAtLeast6,
      max: Math.max(failedAtLeast3, failedAtLeast6),
    },
    unmarked: {
      total: unmarkedOverdue,
      overdue: unmarkedOverdue,
      thresholdMs: 10 * 60_000,
      oldestAt: null,
      oldestAgeMs: null,
      overdueOldestAt: iso(unmarkedOverdueAgeMs),
      overdueOldestAgeMs: unmarkedOverdueAgeMs,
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

const VALUES = {
  [AUDIT_ALERT_OWNER_ENV]: 'owner@example.com',
  [AUDIT_ALERT_BACKUP_1_ENV]: 'backup1@example.com',
  [AUDIT_ALERT_BACKUP_2_ENV]: 'backup2@example.com',
};

function recorder() {
  const messages = [];
  return {
    messages,
    async send(message) {
      messages.push(message);
      return { id: `fake-${messages.length}` };
    },
  };
}

let store;

function dispatchAuditAlert(snapshot, options = {}) {
  return dispatchAuditAlertImpl(snapshot, { store, ...options });
}

beforeEach(() => {
  store = createMemoryAuditAlertStore();
  resetAuditEmailHealth();
});

describe('audit alert configuration', () => {
  it('reads the three recipient variables and validates each address', () => {
    const config = auditAlertConfig({
      [AUDIT_ALERT_OWNER_ENV]: ' Owner@Example.com ',
      [AUDIT_ALERT_BACKUP_1_ENV]: 'backup1@example.com',
      [AUDIT_ALERT_BACKUP_2_ENV]: 'this-is-not-an-address',
    });

    assert.equal(config.enabled, true);
    assert.equal(config.minSeverity, 'P3');
    assert.equal(config.repeatMs, 6 * 60 * 60_000);
    assert.deepEqual(
      config.recipients.map((recipient) => [recipient.address, recipient.roles]),
      [
        ['owner@example.com', ['owner']],
        ['backup1@example.com', ['backup1']],
      ],
    );
    assert.equal(config.problems.length, 1);
    assert.equal(config.problems[0].variable, AUDIT_ALERT_BACKUP_2_ENV);
    assert.match(config.problems[0].message, /not a valid email address/);
    assert.equal(
      config.problems[0].message.includes('this-is-not-an-address'),
      false,
      'a rejected value must never be echoed',
    );
  });

  it('mails a shared inbox once and keeps every role it holds', () => {
    const config = auditAlertConfig({
      [AUDIT_ALERT_OWNER_ENV]: 'same@example.com',
      [AUDIT_ALERT_BACKUP_1_ENV]: 'SAME@example.com',
    });

    assert.equal(config.recipients.length, 1);
    assert.deepEqual(config.recipients[0].roles, ['owner', 'backup1']);
    assert.deepEqual(config.problems, []);
  });

  it('reports a missing owner only when some backup would otherwise be the sole recipient', () => {
    const withBackup = auditAlertConfig({
      [AUDIT_ALERT_BACKUP_1_ENV]: 'backup1@example.com',
    });
    assert.equal(withBackup.problems.length, 1);
    assert.equal(withBackup.problems[0].variable, AUDIT_ALERT_OWNER_ENV);

    const unconfigured = auditAlertConfig({});
    assert.deepEqual(unconfigured.problems, []);
    assert.deepEqual(unconfigured.recipients, []);
  });

  it('rejects unusable routing controls by name and falls back to safe defaults', () => {
    const config = auditAlertConfig({
      AUDIT_ALERT_ENABLED: 'maybe',
      AUDIT_ALERT_MIN_SEVERITY: 'urgent',
      AUDIT_ALERT_REPEAT_MS: 'soon',
    });

    assert.equal(config.enabled, true);
    assert.equal(config.minSeverity, 'P3');
    assert.equal(config.repeatMs, 6 * 60 * 60_000);
    assert.deepEqual(
      config.problems.map((problem) => problem.variable),
      ['AUDIT_ALERT_ENABLED', 'AUDIT_ALERT_MIN_SEVERITY', 'AUDIT_ALERT_REPEAT_MS'],
    );
  });

  it('describes the configuration without printing an address', () => {
    const config = auditAlertConfig(VALUES);
    const line = auditAlertConfigurationLine(config);
    assert.match(line, /audit alerts on recipients=owner\+backup1\+backup2/);
    assert.match(line, /minSeverity=P3/);
    assert.match(line, /repeatHours=6\.0/);
    assert.equal(line.includes('@'), false);

    assert.match(
      auditAlertConfigurationLine(auditAlertConfig({})),
      /no recipient is configured; alerts are logged only/,
    );
    assert.match(
      auditAlertConfigurationLine({ ...config, enabled: false }),
      /alerts off/,
    );
  });
});

describe('audit alert severity', () => {
  it('is quiet below the 15-minute warning threshold', () => {
    assert.equal(evaluateAuditAlert(snapshot({ failed: 1, failedStatusAgeMs: 60_000 })).severity, null);
  });

  it('raises P3 for a FAILED row past 15 minutes, at 3 attempts, or an unmarked receipt past 10 minutes', () => {
    const failed = evaluateAuditAlert(
      snapshot({ failed: 1, failedStatusAgeMs: 20 * 60_000, failedOverdue: 1, failedOverdueAgeMs: 20 * 60_000 }),
    );
    assert.equal(failed.severity, 'P3');
    assert.match(failed.reasons.join(' '), /15 minutes/);

    const retried = evaluateAuditAlert(
      snapshot({ failed: 1, failedStatusAgeMs: 60_000, failedAtLeast3: 1 }),
    );
    assert.equal(retried.severity, 'P3', 'three fresh retries must still cross the P3 threshold');
    assert.match(retried.reasons.join(' '), /3 delivery attempts/);

    const unmarked = evaluateAuditAlert(snapshot({ unmarkedOverdue: 1, unmarkedOverdueAgeMs: 11 * 60_000 }));
    assert.equal(unmarked.severity, 'P3');
    assert.match(unmarked.reasons.join(' '), /10 minutes/);
  });

  it('raises P2 for three FAILED rows, six attempts, a 60-minute row, or a 60-minute unmarked receipt', () => {
    assert.equal(evaluateAuditAlert(snapshot({ failed: 3 })).severity, 'P2');

    const sixAttempts = evaluateAuditAlert(
      snapshot({ failed: 1, failedStatusAgeMs: 60_000, failedAtLeast6: 1 }),
    );
    assert.equal(sixAttempts.severity, 'P2');
    assert.match(sixAttempts.reasons.join(' '), /6 delivery attempts/);

    const stuck = evaluateAuditAlert(
      snapshot({ failed: 1, failedStatusAgeMs: 61 * 60_000, failedOverdue: 1, failedOverdueAgeMs: 61 * 60_000 }),
    );
    assert.equal(stuck.severity, 'P2');
    assert.match(stuck.reasons.join(' '), /60 minutes/);

    const unmarked = evaluateAuditAlert(snapshot({ unmarkedOverdue: 1, unmarkedOverdueAgeMs: 61 * 60_000 }));
    assert.equal(unmarked.severity, 'P2');
  });

  it('raises P1 for 25 rows or a row stuck for 24 hours', () => {
    assert.equal(evaluateAuditAlert(snapshot({ failed: 25 })).severity, 'P1');

    const stuck = evaluateAuditAlert(
      snapshot({ failed: 1, failedStatusAgeMs: 24 * 60 * 60_000, failedOverdue: 1, failedOverdueAgeMs: 24 * 60 * 60_000 }),
    );
    assert.equal(stuck.severity, 'P1');
    assert.match(stuck.reasons.join(' '), /24 hours/);
  });
});

describe('audit alert dispatch', () => {
  it('sends one message per unique recipient for P2 and names each role', async () => {
    const fake = recorder();
    const result = await dispatchAuditAlert(snapshot({ failed: 3 }), {
      values: VALUES,
      now: AT,
      testProcess: false,
      send: fake.send,
      logger: quiet,
    });

    assert.equal(result.action, 'sent');
    assert.equal(result.severity, 'P2');
    assert.equal(result.recipients, 3);
    assert.equal(fake.messages.length, 3);
    assert.deepEqual(
      fake.messages.map((message) => message.to),
      ['owner@example.com', 'backup1@example.com', 'backup2@example.com'],
    );
    assert.ok(fake.messages.every((message) => message.severity === 'P2'));
    assert.ok(fake.messages.every((message) => message.text.includes('docs/AUDIT_OUTBOX_RUNBOOK.md')));
    assert.match(fake.messages[0].text, /accountable owner/);
    assert.match(fake.messages[1].text, /primary backup/);
    assert.match(fake.messages[2].text, /secondary backup/);
  });

  it('suppresses an unchanged condition inside the window and repeats after it', async () => {
    const fake = recorder();
    const options = { values: VALUES, testProcess: false, send: fake.send, logger: quiet };

    assert.equal((await dispatchAuditAlert(snapshot({ failed: 3 }), { ...options, now: AT })).action, 'sent');
    assert.equal(fake.messages.length, 3);

    const suppressed = await dispatchAuditAlert(snapshot({ failed: 3 }), {
      ...options,
      now: new Date(AT.getTime() + 5 * 60_000),
    });
    assert.equal(suppressed.action, 'suppressed');
    assert.equal(fake.messages.length, 3, 'the five-minute scheduler must not resend');

    const repeated = await dispatchAuditAlert(snapshot({ failed: 3 }), {
      ...options,
      now: new Date(AT.getTime() + 7 * 60 * 60_000),
    });
    assert.equal(repeated.action, 'sent');
    assert.equal(fake.messages.length, 6);
  });

  it('sends once when the condition clears and not again while it stays clear', async () => {
    const fake = recorder();
    const options = { values: VALUES, testProcess: false, send: fake.send, logger: quiet };

    await dispatchAuditAlert(snapshot({ failed: 1, failedStatusAgeMs: 20 * 60_000, failedOverdue: 1, failedOverdueAgeMs: 20 * 60_000 }), { ...options, now: AT });
    fake.messages.length = 0;

    const recovered = await dispatchAuditAlert(snapshot(), {
      ...options,
      now: new Date(AT.getTime() + 5 * 60_000),
    });
    assert.equal(recovered.action, 'recovery-sent');
    assert.equal(fake.messages.length, 3);
    assert.ok(fake.messages.every((message) => message.severity === 'RECOVERED'));
    assert.match(fake.messages[0].text, /Previous severity: P3/);

    const again = await dispatchAuditAlert(snapshot(), {
      ...options,
      now: new Date(AT.getTime() + 10 * 60_000),
    });
    assert.equal(again.action, 'none');
    assert.equal(fake.messages.length, 3);
  });

  it('applies the bounded retry ladder to a failed recovery message too', async () => {
    let failRecovery = false;
    const messages = [];
    const send = async (message) => {
      if (failRecovery && message.severity === 'RECOVERED') {
        throw new Error('provider unavailable');
      }
      messages.push(message);
      return { id: `recovery-retry-${messages.length}` };
    };
    const options = { values: VALUES, testProcess: false, send, logger: quiet };

    await dispatchAuditAlert(
      snapshot({ failed: 1, failedStatusAgeMs: 20 * 60_000, failedOverdue: 1, failedOverdueAgeMs: 20 * 60_000 }),
      { ...options, now: AT },
    );
    messages.length = 0;
    failRecovery = true;

    let at = new Date(AT.getTime() + 5 * 60_000);
    const first = await dispatchAuditAlert(snapshot(), { ...options, now: at });
    assert.equal(first.action, 'failed');
    assert.equal(first.retryInMs, AUDIT_ALERT_RETRY_BASE_MS);

    const early = await dispatchAuditAlert(snapshot(), {
      ...options,
      now: new Date(at.getTime() + AUDIT_ALERT_RETRY_BASE_MS - 1),
    });
    assert.equal(early.action, 'suppressed', 'a failed recovery must wait its full retry delay');

    const retryDelays = [5, 10, 20, 40, 60, 60];
    const expectedRetryInMs = [10, 20, 40, 60, 60, null].map((minutes) =>
      minutes === null ? null : minutes * 60_000,
    );
    for (let index = 0; index < retryDelays.length; index += 1) {
      at = new Date(at.getTime() + retryDelays[index] * 60_000);
      const attempt = await dispatchAuditAlert(snapshot(), { ...options, now: at });
      assert.equal(attempt.action, 'failed');
      assert.equal(attempt.retryInMs, expectedRetryInMs[index]);
    }

    assert.equal(messages.length, 0);
    const exhausted = await dispatchAuditAlert(snapshot(), {
      ...options,
      now: new Date(at.getTime() + AUDIT_ALERT_RETRY_BASE_MS),
    });
    assert.equal(exhausted.action, 'suppressed');
    assert.equal(messages.length, 0, 'an exhausted recovery retry must not send every five minutes');
  });

  it('honours the minimum severity without recording a notification', async () => {
    const fake = recorder();
    const config = { ...auditAlertConfig(VALUES), minSeverity: 'P1' };
    const result = await dispatchAuditAlert(snapshot({ failed: 3 }), {
      config,
      now: AT,
      testProcess: false,
      send: fake.send,
      logger: quiet,
    });

    assert.equal(result.action, 'below-minimum');
    assert.equal(fake.messages.length, 0);
  });

  it('skips a malformed address but still mails the valid ones', async () => {
    const fake = recorder();
    const result = await dispatchAuditAlert(snapshot({ failed: 3 }), {
      values: {
        [AUDIT_ALERT_OWNER_ENV]: 'broken-address',
        [AUDIT_ALERT_BACKUP_1_ENV]: 'backup1@example.com',
      },
      now: AT,
      testProcess: false,
      send: fake.send,
      logger: quiet,
    });

    assert.equal(result.action, 'sent');
    assert.equal(result.recipients, 1);
    assert.deepEqual(fake.messages.map((message) => message.to), ['backup1@example.com']);
  });

  it('stays log-only when no recipient is configured, when disabled, or in a test process', async () => {
    const fake = recorder();

    for (const options of [
      { values: {}, testProcess: false },
      { values: VALUES, testProcess: false, config: { ...auditAlertConfig(VALUES), enabled: false } },
      { values: VALUES, testProcess: true },
    ]) {
      const result = await dispatchAuditAlert(snapshot({ failed: 25 }), {
        now: AT,
        send: fake.send,
        logger: quiet,
        ...options,
      });
      assert.ok(['no-recipients', 'disabled', 'test-process'].includes(result.action));
    }
    assert.equal(fake.messages.length, 0);
  });

  it('retries a transport failure with bounded backoff, then returns to the repeat window', async () => {
    let fail = true;
    const messages = [];
    const errors = [];
    const send = async (message) => {
      if (fail) throw new Error('provider unavailable');
      messages.push(message);
      return { id: `retry-${messages.length}` };
    };
    const options = {
      values: VALUES,
      testProcess: false,
      send,
      logger: { log() {}, error: (message) => errors.push(message) },
    };

    let at = AT;
    const first = await dispatchAuditAlert(snapshot({ failed: 3 }), { ...options, now: at });
    assert.equal(first.action, 'failed');
    assert.equal(first.retryInMs, AUDIT_ALERT_RETRY_BASE_MS);

    const retryDelays = [5, 10, 20, 40, 60, 60];
    const expectedRetryInMs = [10, 20, 40, 60, 60, null].map((minutes) =>
      minutes === null ? null : minutes * 60_000,
    );
    for (let index = 0; index < retryDelays.length; index += 1) {
      const delayMs = retryDelays[index] * 60_000;
      const early = await dispatchAuditAlert(snapshot({ failed: 3 }), {
        ...options,
        now: new Date(at.getTime() + delayMs - 1),
      });
      assert.equal(early.action, 'suppressed', `retry ${index + 1} must wait its full delay`);

      at = new Date(at.getTime() + delayMs);
      const attempt = await dispatchAuditAlert(snapshot({ failed: 3 }), {
        ...options,
        now: at,
      });
      assert.equal(attempt.action, 'failed');
      assert.equal(attempt.retryInMs, expectedRetryInMs[index]);
    }

    assert.equal(messages.length, 0);
    const exhaustedTick = await dispatchAuditAlert(snapshot({ failed: 3 }), {
      ...options,
      now: new Date(at.getTime() + AUDIT_ALERT_RETRY_BASE_MS),
    });
    assert.equal(exhaustedTick.action, 'suppressed');

    fail = false;
    const afterRepeat = await dispatchAuditAlert(snapshot({ failed: 3 }), {
      ...options,
      now: new Date(at.getTime() + 6 * 60 * 60_000),
    });
    assert.equal(afterRepeat.action, 'sent');
    assert.equal(messages.length, 3);
    assert.equal(errors.join(' ').includes('@'), false, 'failure and retry lines never print a mailbox');
  });

  it('makes a severity change immediate even while a retry is waiting', async () => {
    let fail = true;
    const fake = recorder();
    const send = async (message) => {
      if (fail) throw new Error('provider unavailable');
      return fake.send(message);
    };
    const options = { values: VALUES, testProcess: false, send, logger: quiet };

    const failed = await dispatchAuditAlert(snapshot({ failed: 3 }), { ...options, now: AT });
    assert.equal(failed.action, 'failed');
    assert.equal(failed.retryInMs, AUDIT_ALERT_RETRY_BASE_MS);

    fail = false;
    const changed = await dispatchAuditAlert(snapshot({ failed: 25 }), {
      ...options,
      now: new Date(AT.getTime() + 60_000),
    });
    assert.equal(changed.action, 'sent');
    assert.equal(changed.severity, 'P1');
    assert.equal(fake.messages.length, 3);
  });

  it('caps retry delays and retries after a success at the normal repeat cadence', () => {
    assert.equal(AUDIT_ALERT_RETRY_BASE_MS, 5 * 60_000);
    assert.equal(AUDIT_ALERT_RETRY_MAX_MS, 60 * 60_000);
    assert.equal(AUDIT_ALERT_MAX_RETRIES, 6);
    assert.deepEqual(
      [1, 2, 3, 4, 5, 6, 7].map((attempt) => auditAlertRetryDelayMs(attempt)),
      [5, 10, 20, 40, 60, 60, 60].map((minutes) => minutes * 60_000),
    );
  });
});

describe('audit alert delivery health', () => {
  const AT_LOCAL = new Date('2026-11-24T09:30:00.000Z');

  it('records the last success and per-role failures without an address', () => {
    recordAuditEmailDeliverySuccess(['owner'], AT_LOCAL);
    recordAuditEmailDeliverySuccess(['owner', 'backup1'], AT_LOCAL);
    recordAuditEmailDeliveryFailure(['backup2'], AT_LOCAL);

    const health = auditEmailHealth();
    assert.equal(health.lastSuccessfulDeliveryAt, AT_LOCAL.toISOString());
    assert.equal(health.lastAcceptedAt, AT_LOCAL.toISOString());
    assert.equal(health.lastConfirmedAt, null);
    assert.deepEqual(health.deliveries, {
      attempted: 3,
      succeeded: 2,
      accepted: 2,
      confirmed: 0,
      failed: 1,
    });
    assert.deepEqual(health.recipients.owner, {
      successes: 2,
      accepted: 2,
      confirmed: 0,
      failures: 0,
      lastSuccessAt: AT_LOCAL.toISOString(),
      lastAcceptedAt: AT_LOCAL.toISOString(),
      lastConfirmedAt: null,
      lastFailureAt: null,
    });
    assert.equal(health.recipients.backup1.successes, 1);
    assert.equal(health.recipients.backup2.failures, 1);
    assert.equal(health.recipients.backup2.lastFailureAt, AT_LOCAL.toISOString());
    assert.equal(JSON.stringify(health).includes('@'), false);
  });

  it('counts a provider confirmation separately from provider acceptance', () => {
    recordAuditEmailDeliverySuccess(['owner'], AT_LOCAL);
    recordAuditEmailDeliveryConfirmation(['owner'], AT_LOCAL);

    const health = auditEmailHealth();
    assert.deepEqual(health.deliveries, {
      attempted: 1,
      succeeded: 1,
      accepted: 1,
      confirmed: 1,
      failed: 0,
    });
    assert.equal(health.recipients.owner.accepted, 1);
    assert.equal(health.recipients.owner.confirmed, 1);
    assert.equal(health.recipients.owner.lastConfirmedAt, AT_LOCAL.toISOString());
    assert.equal(health.lastConfirmedAt, AT_LOCAL.toISOString());
  });

  it('is updated by real dispatch outcomes, including a partial failure', async () => {
    const send = async ({ to }) => {
      if (to === VALUES[AUDIT_ALERT_BACKUP_2_ENV]) throw new Error('mailbox unavailable');
      return { id: 'fake' };
    };

    const result = await dispatchAuditAlert(snapshot({ failed: 3 }), {
      values: VALUES,
      now: AT,
      testProcess: false,
      send,
      logger: quiet,
    });

    assert.equal(result.action, 'sent');
    assert.equal(result.accepted, 2);
    assert.equal(result.confirmed, 0);
    assert.equal(result.failed, 1);
    const health = auditEmailHealth();
    assert.deepEqual(health.deliveries, {
      attempted: 3,
      succeeded: 2,
      accepted: 2,
      confirmed: 0,
      failed: 1,
    });
    assert.equal(health.recipients.owner.successes, 1);
    assert.equal(health.recipients.backup1.successes, 1);
    assert.equal(health.recipients.backup2.failures, 1);
    assert.equal(health.lastSuccessfulDeliveryAt != null, true);
    assert.equal(JSON.stringify(health).includes('@'), false);
  });

  it('publishes the role-keyed metrics on /api/health without an address', async () => {
    recordAuditEmailDeliverySuccess(['owner'], AT_LOCAL);
    recordAuditEmailDeliveryFailure(['backup1'], AT_LOCAL);

    const app = express();
    app.use(
      '/api/health',
      createHealthRouter({
        getState: () => 'connected',
        isReady: () => true,
        checkIndexes: async () => ({ ready: true, failures: [] }),
        auditEmail: auditEmailHealth,
      }),
    );
    const server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    try {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api/health`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.auditEmail.lastSuccessfulDeliveryAt, AT_LOCAL.toISOString());
      assert.equal(body.auditEmail.recipients.owner.successes, 1);
      assert.equal(body.auditEmail.recipients.backup1.failures, 1);
      assert.equal(JSON.stringify(body.auditEmail).includes('@'), false);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
