// Durable audit-alert state and delivery ledger.
//
// The alert dispatcher's old state was a module variable: a restart forgot it and two serving
// instances could both send. These DB-backed cases prove the replacement boundary: one singleton
// lease, one ledger row per event/recipient, a restart reads the same state, and provider
// acceptance is distinct from provider confirmation.

import 'dotenv/config';

import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { ensureDb, disconnectDb } from './helpers.mjs';
import { dbSuite } from './testEnv.mjs';
import AuditAlertDelivery from '../src/models/auditAlertDelivery.model.ts';
import AuditAlertState, { AUDIT_ALERT_STATE_ID } from '../src/models/auditAlertState.model.ts';
import {
  AUDIT_ALERT_BACKUP_1_ENV,
  AUDIT_ALERT_BACKUP_2_ENV,
  AUDIT_ALERT_OWNER_ENV,
  auditAlertConfig,
  dispatchAuditAlert,
} from '../src/services/auditAlert.service.ts';
import {
  auditAlertRecipientKey,
  confirmAuditAlertDelivery,
  createMongoAuditAlertStore,
} from '../src/services/auditAlertState.service.ts';

const dbOk = await ensureDb();
const quiet = { log() {}, error() {} };

const VALUES = {
  [AUDIT_ALERT_OWNER_ENV]: 'owner@example.com',
  [AUDIT_ALERT_BACKUP_1_ENV]: 'backup1@example.com',
  [AUDIT_ALERT_BACKUP_2_ENV]: 'backup2@example.com',
};

const EMPTY_OLDEST = { at: null, ageMs: null, statusSince: null, statusAgeMs: null };

function snapshot(failed = 3) {
  return {
    now: new Date().toISOString(),
    outbox: {
      counts: { PENDING: 0, SENDING: 0, DELIVERED: 0, FAILED: failed },
      oldest: {
        PENDING: { ...EMPTY_OLDEST },
        SENDING: { ...EMPTY_OLDEST },
        DELIVERED: { ...EMPTY_OLDEST },
        FAILED: { ...EMPTY_OLDEST },
      },
    },
    failedOverdue: { count: 0, thresholdMs: 15 * 60_000, oldestAt: null, oldestAgeMs: null },
    failedAttempts: { attentionThreshold: 3, pageThreshold: 6, atLeast3: 0, atLeast6: 0, max: 0 },
    unmarked: {
      total: 0,
      overdue: 0,
      thresholdMs: 10 * 60_000,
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

beforeEach(async () => {
  if (!dbOk) return;
  await AuditAlertState.deleteMany({});
  await AuditAlertDelivery.deleteMany({});
  await AuditAlertState.init();
  await AuditAlertDelivery.init();
});

after(async () => {
  if (dbOk) {
    await AuditAlertState.deleteMany({});
    await AuditAlertDelivery.deleteMany({});
  }
  await disconnectDb();
});

dbSuite('AUDIT ALERT STATE — durable notification state and ledger', dbOk, () => {
  describe('store persistence', () => {
    it('★ persists state and keeps provider acceptance distinct from confirmation', async () => {
      const at = new Date('2026-11-24T10:00:00.000Z');
      const eventKey = 'alert:2026-11-24T10:00:00.000Z:test-event';
      const storeA = createMongoAuditAlertStore();

      assert.equal(await storeA.acquireLease('instance-a', at, 60_000), true);
      await storeA.writeState({
        severity: 'P2',
        conditionSince: at,
        eventKey,
        eventType: 'ALERT',
        lastNotifiedAt: at,
        lastAttemptAt: at,
        retryAttempts: 0,
        nextAttemptAt: null,
        lastErrorCode: null,
      });
      const recipientKey = auditAlertRecipientKey(VALUES[AUDIT_ALERT_OWNER_ENV]);
      await storeA.ensureDelivery({
        eventKey,
        recipientKey,
        roles: ['owner'],
        severity: 'P2',
      });
      assert.equal(await storeA.claimDelivery({ eventKey, recipientKey, owner: 'instance-a', now: at }), true);
      await storeA.completeDelivery({
        eventKey,
        recipientKey,
        outcome: {
          status: 'ACCEPTED',
          at,
          provider: 'brevo',
          providerMessageId: 'message-1',
        },
      });
      await storeA.releaseLease('instance-a');

      // A new store instance is the restart: it can read the singleton and the ledger row.
      const storeB = createMongoAuditAlertStore();
      const state = await storeB.readState();
      assert.equal(state.severity, 'P2');
      assert.equal(state.eventKey, eventKey);
      assert.equal(state.lastNotifiedAt.toISOString(), at.toISOString());

      let rows = await storeB.listDeliveries(eventKey);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].status, 'ACCEPTED');
      assert.equal(rows[0].acceptedAt.toISOString(), at.toISOString());
      assert.equal(rows[0].confirmedAt, null, 'a 2xx is acceptance, not confirmation');
      assert.equal(rows[0].provider, 'brevo');
      assert.equal(rows[0].providerMessageId, 'message-1');

      assert.equal(
        await confirmAuditAlertDelivery({ eventKey, recipientKey, at: new Date(at.getTime() + 1_000) }),
        true,
      );
      rows = await storeB.listDeliveries(eventKey);
      assert.equal(rows[0].status, 'CONFIRMED');
      assert.ok(rows[0].confirmedAt instanceof Date);
    });
  });

  describe('dispatch lease and retry ledger', () => {
    it('★ lets only one instance dispatch the same event and a restart suppresses a duplicate', async () => {
      const at = new Date('2026-11-24T10:00:00.000Z');
      const messages = [];
      const send = async (message) => {
        messages.push(message);
        return { id: `message-${messages.length}`, provider: 'brevo' };
      };
      const options = {
        values: VALUES,
        testProcess: false,
        send,
        logger: quiet,
        config: auditAlertConfig(VALUES),
      };

      const storeA = createMongoAuditAlertStore();
      const storeB = createMongoAuditAlertStore();
      const outcomes = await Promise.all([
        dispatchAuditAlert(snapshot(), { ...options, now: at, store: storeA, owner: 'instance-a' }),
        dispatchAuditAlert(snapshot(), { ...options, now: at, store: storeB, owner: 'instance-b' }),
      ]);

      assert.equal(outcomes.filter((outcome) => outcome.action === 'sent').length, 1);
      assert.equal(outcomes.filter((outcome) => outcome.action === 'busy').length, 1);
      assert.equal(messages.length, 3, 'one dispatch sends one message per unique recipient');

      const state = await storeA.readState();
      assert.equal(state.eventType, 'ALERT');
      assert.equal(state.severity, 'P2');
      assert.ok(state.eventKey);
      const rows = await storeA.listDeliveries(state.eventKey);
      assert.equal(rows.filter((row) => row.status === 'ACCEPTED').length, 3);
      assert.equal(rows.filter((row) => row.confirmedAt != null).length, 0);

      const restarted = await dispatchAuditAlert(snapshot(), {
        ...options,
        now: new Date(at.getTime() + 5 * 60_000),
        store: createMongoAuditAlertStore(),
        owner: 'instance-c',
      });
      assert.equal(restarted.action, 'suppressed');
      assert.equal(messages.length, 3, 'the restart reads the same state instead of resending');
    });

    it('★ retries only the failed recipient and leaves accepted ledger rows alone', async () => {
      const at = new Date('2026-11-24T10:00:00.000Z');
      const messages = [];
      let failBackup2 = true;
      const send = async (message) => {
        if (failBackup2 && message.to === VALUES[AUDIT_ALERT_BACKUP_2_ENV]) {
          throw new Error('mailbox unavailable');
        }
        messages.push(message);
        return { id: `message-${messages.length}`, provider: 'brevo' };
      };
      const options = {
        values: VALUES,
        testProcess: false,
        send,
        logger: quiet,
        config: auditAlertConfig(VALUES),
      };

      const first = await dispatchAuditAlert(snapshot(), {
        ...options,
        now: at,
        store: createMongoAuditAlertStore(),
        owner: 'instance-a',
      });
      assert.equal(first.action, 'sent');
      assert.equal(first.accepted, 2);
      assert.equal(first.failed, 1);
      assert.equal(messages.length, 2);
      assert.equal(first.retryInMs, 5 * 60_000);

      failBackup2 = false;
      const retry = await dispatchAuditAlert(snapshot(), {
        ...options,
        now: new Date(at.getTime() + 5 * 60_000),
        store: createMongoAuditAlertStore(),
        owner: 'instance-b',
      });
      assert.equal(retry.action, 'sent');
      assert.equal(retry.accepted, 3);
      assert.equal(retry.failed, 0);
      assert.equal(messages.length, 3);
      assert.equal(messages[2].to, VALUES[AUDIT_ALERT_BACKUP_2_ENV]);

      const quietTick = await dispatchAuditAlert(snapshot(), {
        ...options,
        now: new Date(at.getTime() + 10 * 60_000),
        store: createMongoAuditAlertStore(),
        owner: 'instance-c',
      });
      assert.equal(quietTick.action, 'suppressed');
      assert.equal(messages.length, 3);

      const ledger = await AuditAlertDelivery.find({}).lean();
      assert.equal(ledger.length, 3);
      assert.equal(ledger.every((row) => row.status === 'ACCEPTED'), true);
      assert.equal(ledger.find((row) => row.attempts === 2)?.providerMessageId, 'message-3');
      assert.equal(await AuditAlertState.countDocuments({ _id: AUDIT_ALERT_STATE_ID }), 1);
      assert.equal(JSON.stringify(ledger).includes('@'), false, 'the ledger stores digests, not addresses');
    });
  });
});
