// Durable stock-movement audit recovery.
//
// A movement commits its ledger row before its audit row. A process death, a
// recovery deadline, or an audit-write failure can therefore leave a committed
// movement without its INVENTORY_STOCK_IN audit. These tests pin the repair
// scan, the durable outbox retry, and exactly-once delivery across concurrent
// and repeated passes.

import { it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

import { startServer, createTracker, registerOwner, uniqueName, disconnectDb } from './support.mjs';
import InventoryTransaction from '../src/models/inventoryTransaction.model.ts';
import AuditLog from '../src/models/auditLog.model.ts';
import AuditOutbox from '../src/models/auditOutbox.model.ts';
import StockMovementOperation from '../src/models/stockMovementOperation.model.ts';
import { dbSuite } from './testEnv.mjs';
import {
  deliverAuditOutboxRow,
  discardMovementAudit,
  enqueueMovementAudit,
  markMovementAuditEnqueued,
  repairCommittedMovementAudits,
  flushMovementAuditOutbox,
} from '../src/services/movementAudit.service.ts';

const { dbOk, baseUrl, server } = await startServer();
const tracker = createTracker(dbOk);
const { ObjectId } = mongoose.Types;

let seq = 0;

async function api(method, path, { token, body, idempotencyKey } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

async function product(business) {
  seq += 1;
  const res = await api('POST', '/api/products', {
    token: business.token,
    body: { currency: 'PHP', name: uniqueName(`Audit Recovery ${seq}`) },
  });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res.json.id;
}

async function location(business) {
  seq += 1;
  const res = await api('POST', '/api/locations', {
    token: business.token,
    body: { name: uniqueName(`Audit Location ${seq}`) },
  });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res.json.id;
}

async function stockIn(business, productId, locationId, quantity) {
  seq += 1;
  const res = await api('POST', '/api/inventory/stock-in', {
    token: business.token,
    body: { productId, locationId, quantity },
    idempotencyKey: `audit-recovery-${process.pid}-${Date.now()}-${seq}`,
  });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res.json.transaction.id;
}

async function auditCount(businessId, transactionId) {
  return AuditLog.countDocuments({
    businessId: new ObjectId(businessId),
    action: 'INVENTORY_STOCK_IN',
    entityType: 'INVENTORY_TRANSACTION',
    entityId: String(transactionId),
  });
}

async function outboxCount(businessId, transactionId) {
  return AuditOutbox.countDocuments({
    businessId: new ObjectId(businessId),
    dedupeKey: `movement-audit:${transactionId}`,
  });
}

/** Simulate a process dying after the ledger insert but before any hand-off. */
async function loseAuditHandOff(transactionId) {
  await AuditLog.deleteMany({ entityId: String(transactionId) });
  await AuditOutbox.deleteMany({ dedupeKey: `movement-audit:${transactionId}` });
  await InventoryTransaction.updateOne(
    { _id: new ObjectId(transactionId) },
    { $unset: { auditEnqueuedAt: 1 } },
  );
}

dbSuite('Movement audit recovery — interruption, retry and exactly-once', dbOk, () => {
  let business;
  let locationId;

  before(async () => {
    business = await registerOwner(api, tracker);
    locationId = await location(business);
  });

  after(async () => {
    await tracker.cleanup();
    if (server) await new Promise((resolve) => server.close(resolve));
    await disconnectDb();
  });

  it('★ repairs a committed ledger row whose audit hand-off never ran, exactly once', async () => {
    const productId = await product(business);
    const transactionId = await stockIn(business, productId, locationId, 5);
    await loseAuditHandOff(transactionId);

    assert.equal(await auditCount(business.businessId, transactionId), 0, 'fixture starts unaudited');
    assert.equal(await outboxCount(business.businessId, transactionId), 0, 'fixture starts without a hand-off');

    const repaired = await repairCommittedMovementAudits({
      businessId: business.businessId,
      now: new Date(),
    });
    assert.ok(repaired.scanned >= 1, 'the unmarked committed row is scanned');
    assert.equal(repaired.enqueued, 1, 'the repair enqueues the missing event');
    assert.equal(repaired.delivered, 1, 'the repair delivers it in the same pass');
    assert.equal(await auditCount(business.businessId, transactionId), 1);
    assert.equal(await outboxCount(business.businessId, transactionId), 1);

    const ledger = await InventoryTransaction.findById(transactionId).lean();
    assert.ok(ledger.auditEnqueuedAt instanceof Date, 'the ledger marker is durable');

    const repeated = await repairCommittedMovementAudits({
      businessId: business.businessId,
      now: new Date(),
    });
    assert.equal(repeated.enqueued, 0, 'the marker removes the row from the repair queue');
    assert.equal(await auditCount(business.businessId, transactionId), 1, 'a second pass cannot duplicate the audit');
    assert.equal(await outboxCount(business.businessId, transactionId), 1, 'one event keeps one outbox row');
  });

  it('★ an aborted recovery pass neither claims nor delivers an audit', async () => {
    const productId = await product(business);
    const transactionId = await stockIn(business, productId, locationId, 4);
    await loseAuditHandOff(transactionId);

    const txn = await InventoryTransaction.findById(transactionId).lean();
    const outbox = await enqueueMovementAudit(txn, { now: new Date() });
    const controller = new AbortController();
    controller.abort(new Error('recovery deadline'));

    const result = await deliverAuditOutboxRow(outbox._id, {
      now: new Date(),
      signal: controller.signal,
    });

    assert.equal(result.outcome, 'skipped');
    assert.equal(await auditCount(business.businessId, transactionId), 0, 'no audit after abort');
    const row = await AuditOutbox.findById(outbox._id).lean();
    assert.equal(row.status, 'PENDING', 'the aborted pass must not claim the row');
    assert.equal(row.attempts, 0);

    // Keep this fixture out of the later repair passes in this suite.
    await AuditOutbox.deleteOne({ _id: outbox._id });
    await InventoryTransaction.updateOne(
      { _id: transactionId },
      { $set: { auditEnqueuedAt: new Date() } },
    );
  });

  it('★ a failed receipt marker leaves the ledger as the repair queue', async () => {
    const productId = await product(business);
    const transactionId = await stockIn(business, productId, locationId, 2);
    const txn = await InventoryTransaction.findById(transactionId).lean();

    await InventoryTransaction.updateOne(
      { _id: transactionId },
      { $unset: { auditEnqueuedAt: 1 } },
    );
    await StockMovementOperation.updateOne(
      { _id: txn.movementOperationId },
      { $unset: { auditEnqueuedAt: 1 } },
    );

    const originalUpdateOne = StockMovementOperation.updateOne;
    StockMovementOperation.updateOne = async () => {
      throw new Error('receipt marker unavailable');
    };
    try {
      await assert.rejects(
        markMovementAuditEnqueued(txn._id, txn.movementOperationId),
        /receipt marker unavailable/,
      );
    } finally {
      StockMovementOperation.updateOne = originalUpdateOne;
    }

    const ledger = await InventoryTransaction.findById(transactionId).lean();
    assert.equal(ledger.auditEnqueuedAt ?? null, null, 'the ledger marker remains repairable');

    // Keep this fixture out of the later repair passes in this suite.
    await InventoryTransaction.updateOne(
      { _id: transactionId },
      { $set: { auditEnqueuedAt: new Date() } },
    );
    await StockMovementOperation.updateOne(
      { _id: txn.movementOperationId },
      { $set: { auditEnqueuedAt: new Date() } },
    );
  });

  it('discards the hand-off for a movement that was compensated', async () => {
    const productId = await product(business);
    const transactionId = await stockIn(business, productId, locationId, 1);
    await loseAuditHandOff(transactionId);

    const txn = await InventoryTransaction.findById(transactionId).lean();
    await enqueueMovementAudit(txn, { now: new Date() });
    assert.equal(await outboxCount(business.businessId, transactionId), 1);

    await discardMovementAudit(business.businessId, transactionId);
    assert.equal(await outboxCount(business.businessId, transactionId), 0);

    // The caller deletes the ledger row after a successful undo; removing it here
    // keeps this fixture out of the later repair scans.
    await InventoryTransaction.deleteOne({ _id: transactionId });
  });

  it('★ a failed delivery is retried after backoff without duplicating the stock-in audit', async () => {
    const productId = await product(business);
    const transactionId = await stockIn(business, productId, locationId, 7);
    await loseAuditHandOff(transactionId);

    const originalCreate = AuditLog.create;
    AuditLog.create = async () => {
      const err = new Error('injected audit delivery failure');
      err.name = 'InjectedAuditError';
      throw err;
    };
    let first;
    try {
      first = await repairCommittedMovementAudits({
        businessId: business.businessId,
        now: new Date(),
      });
    } finally {
      AuditLog.create = originalCreate;
    }

    assert.equal(first.enqueued, 1);
    assert.equal(first.failed, 1, 'the failed delivery is reported');
    assert.equal(await auditCount(business.businessId, transactionId), 0, 'no audit was written');
    const failedRow = await AuditOutbox.findOne({
      businessId: new ObjectId(business.businessId),
      dedupeKey: `movement-audit:${transactionId}`,
    }).lean();
    assert.equal(failedRow.status, 'FAILED');
    assert.equal(failedRow.attempts, 1);
    assert.ok(failedRow.failedAt instanceof Date, 'the first failure time is retained');
    assert.ok(failedRow.availableAt.getTime() > Date.now(), 'the retry is held for backoff');

    // Not due yet: a pass at the same instant must not force the failed row.
    const tooEarly = await repairCommittedMovementAudits({
      businessId: business.businessId,
      now: new Date(),
    });
    assert.equal(tooEarly.delivered, 0);
    assert.equal(await auditCount(business.businessId, transactionId), 0);

    const retryAt = new Date(Date.now() + 2 * 60_000);
    const retried = await repairCommittedMovementAudits({
      businessId: business.businessId,
      now: retryAt,
    });
    assert.equal(retried.delivered, 1, 'the due FAILED row is delivered on a later pass');
    assert.equal(await auditCount(business.businessId, transactionId), 1);

    const deliveredRow = await AuditOutbox.findOne({
      businessId: new ObjectId(business.businessId),
      dedupeKey: `movement-audit:${transactionId}`,
    }).lean();
    assert.equal(deliveredRow.status, 'DELIVERED');
    assert.equal(deliveredRow.attempts, 2, 'the retry increments the attempt count');

    const repeated = await flushMovementAuditOutbox({
      businessId: business.businessId,
      now: retryAt,
    });
    assert.equal(repeated.delivered, 0, 'a delivered row is never redelivered');
    assert.equal(await auditCount(business.businessId, transactionId), 1, 'the audit stays single');
  });

  it('★ concurrent repair passes converge on one audit and one outbox row', async () => {
    const productId = await product(business);
    const transactionId = await stockIn(business, productId, locationId, 9);
    await loseAuditHandOff(transactionId);

    await Promise.all([
      repairCommittedMovementAudits({ businessId: business.businessId, now: new Date() }),
      repairCommittedMovementAudits({ businessId: business.businessId, now: new Date() }),
    ]);

    assert.equal(await auditCount(business.businessId, transactionId), 1);
    const rows = await AuditOutbox.find({
      businessId: new ObjectId(business.businessId),
      dedupeKey: `movement-audit:${transactionId}`,
    }).lean();
    assert.equal(rows.length, 1, 'the unique key allows exactly one hand-off row');
    assert.equal(rows[0].status, 'DELIVERED');
  });

  it('reclaims a stale SENDING claim after the delivering process dies', async () => {
    const productId = await product(business);
    const transactionId = await stockIn(business, productId, locationId, 3);
    await loseAuditHandOff(transactionId);

    // Build the exact crash state: the hand-off exists and was claimed, but the
    // process died before writing the audit or marking the row delivered.
    const queued = await repairCommittedMovementAudits({
      businessId: business.businessId,
      now: new Date(),
    });
    assert.equal(queued.delivered, 1);
    await AuditLog.deleteMany({ entityId: String(transactionId) });
    await AuditOutbox.updateOne(
      { dedupeKey: `movement-audit:${transactionId}` },
      {
        $set: {
          status: 'SENDING',
          claimedAt: new Date(Date.now() - 10 * 60_000),
        },
        $unset: { deliveredAt: 1, failedAt: 1 },
      },
    );

    const flushed = await flushMovementAuditOutbox({
      businessId: business.businessId,
      now: new Date(),
    });
    assert.equal(flushed.delivered, 1, 'a stale claim is reclaimed');
    assert.equal(await auditCount(business.businessId, transactionId), 1);
    const row = await AuditOutbox.findOne({
      dedupeKey: `movement-audit:${transactionId}`,
    }).lean();
    assert.equal(row.status, 'DELIVERED');
  });
});
