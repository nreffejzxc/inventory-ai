// Direct-ledger audit repair — a marked ledger row whose direct audit never
// confirmed is repaired from the row itself. The scan must confirm a late audit
// instead of duplicating it, must leave a suppressed/compensated movement alone,
// and must be idempotent under two concurrent passes.

import { it, before, after } from 'node:test';
import assert from 'node:assert/strict';

import {
  startServer,
  makeApi,
  createTracker,
  registerOwner,
  uniqueName,
  disconnectDb,
} from './support.mjs';
import { dbSuite } from './testEnv.mjs';
import AuditLog from '../src/models/auditLog.model.ts';
import InventoryTransaction from '../src/models/inventoryTransaction.model.ts';
import { repairLedgerAudits } from '../src/services/ledgerAuditRepair.service.ts';
import { AUDIT_ACTIONS, AUDIT_ENTITY_TYPES } from '../src/constants/audit.ts';

const { dbOk, baseUrl, server } = await startServer();
const api = makeApi(baseUrl);
const tracker = createTracker(dbOk);

let owner;
let product;
let location;

async function newProduct() {
  const res = await api('POST', '/api/products', {
    token: owner.token,
    body: { currency: 'PHP', name: uniqueName('LAR') },
  });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res.json;
}

async function newLocation() {
  const res = await api('POST', '/api/locations', {
    token: owner.token,
    body: { name: uniqueName('LAR-Loc') },
  });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res.json;
}

async function markedRow({ suppressed = false, type = 'STOCK_IN' } = {}) {
  return InventoryTransaction.create({
    businessId: owner.businessId,
    userId: owner.userId,
    productId: product.id,
    locationId: location.id,
    type,
    quantity: 1,
    previousQuantity: 0,
    newQuantity: 1,
    auditEnqueuedAt: new Date(Date.now() - 60_000),
    ...(suppressed ? { auditSuppressed: true } : {}),
  });
}

async function auditsFor(transactionId) {
  return AuditLog.find({
    businessId: owner.businessId,
    entityType: AUDIT_ENTITY_TYPES.INVENTORY_TRANSACTION,
    entityId: String(transactionId),
  }).lean();
}

dbSuite('LEDGER-AUDIT-REPAIR — bounded direct-audit recovery', dbOk, () => {
  before(async () => {
    owner = await registerOwner(api, tracker);
    product = await newProduct();
    location = await newLocation();
  });

  after(async () => {
    await tracker.cleanup();
    if (server) await new Promise((resolve) => server.close(resolve));
    await disconnectDb();
  });

  it('repairs a direct movement whose audit insert failed', async () => {
    const originalCreate = AuditLog.create;
    AuditLog.create = async () => {
      const err = new Error('injected ledger audit failure');
      err.name = 'InjectedLedgerAuditError';
      throw err;
    };
    let moved;
    try {
      moved = await api('POST', '/api/inventory/stock-in', {
        token: owner.token,
        body: { productId: product.id, locationId: location.id, quantity: 2 },
      });
    } finally {
      AuditLog.create = originalCreate;
    }
    assert.equal(moved.status, 201, JSON.stringify(moved.json));

    const txn = await InventoryTransaction.findOne({
      businessId: owner.businessId,
      productId: product.id,
      type: 'STOCK_IN',
    }).lean();
    assert.ok(txn, 'the ledger row is durable even when its audit failed');
    assert.ok(txn.auditEnqueuedAt instanceof Date, 'the hand-off marker is present');
    assert.equal(txn.auditRecordedAt, undefined);
    assert.equal((await auditsFor(txn._id)).length, 0, 'no audit landed');

    const summary = await repairLedgerAudits({
      olderThanMs: 0,
      now: new Date(Date.now() + 1_000),
      limit: 10,
      businessId: owner.businessId,
    });
    assert.equal(summary.repaired, 1, JSON.stringify(summary));
    assert.equal(summary.failed, 0);

    const repaired = await InventoryTransaction.findById(txn._id).lean();
    assert.ok(repaired.auditRecordedAt instanceof Date, 'the repair confirms the hand-off');
    const audits = await auditsFor(txn._id);
    assert.equal(audits.length, 1);
    assert.equal(audits[0].dedupeKey, `ledger:${String(txn._id)}:direct`);
    assert.equal(audits[0].action, AUDIT_ACTIONS.INVENTORY_STOCK_IN);
    assert.equal(audits[0].metadata.quantity, 2);
  });

  it('writes the deterministic key on the normal direct-audit path', async () => {
    const moved = await api('POST', '/api/inventory/stock-in', {
      token: owner.token,
      body: { productId: product.id, locationId: location.id, quantity: 1 },
    });
    assert.equal(moved.status, 201, JSON.stringify(moved.json));
    const txn = await InventoryTransaction.findOne({
      businessId: owner.businessId,
      productId: product.id,
      type: 'STOCK_IN',
    }).sort({ createdAt: -1 });
    const audits = await auditsFor(txn._id);
    assert.equal(audits.length, 1);
    assert.equal(audits[0].dedupeKey, `ledger:${String(txn._id)}:direct`);
    assert.ok(txn.auditRecordedAt instanceof Date);
  });

  it('confirms a late-arriving unkeyed audit instead of inserting a second', async () => {
    const txn = await markedRow();
    await AuditLog.create({
      businessId: owner.businessId,
      userId: owner.userId,
      action: AUDIT_ACTIONS.INVENTORY_STOCK_IN,
      entityType: AUDIT_ENTITY_TYPES.INVENTORY_TRANSACTION,
      entityId: String(txn._id),
      metadata: { quantity: 1 },
    });

    const summary = await repairLedgerAudits({
      olderThanMs: 0,
      now: new Date(Date.now() + 1_000),
      limit: 10,
      businessId: owner.businessId,
    });
    assert.equal(summary.confirmed, 1, JSON.stringify(summary));
    assert.equal(summary.repaired, 0);
    assert.equal((await auditsFor(txn._id)).length, 1, 'the late audit is adopted, not duplicated');
    assert.ok((await InventoryTransaction.findById(txn._id).lean()).auditRecordedAt instanceof Date);
  });

  it('does not adopt an audit for a different action on the same ledger entity', async () => {
    const txn = await markedRow({ type: 'STOCK_OUT' });
    await AuditLog.create({
      businessId: owner.businessId,
      userId: owner.userId,
      action: AUDIT_ACTIONS.INVENTORY_TRANSFERRED,
      entityType: AUDIT_ENTITY_TYPES.INVENTORY_TRANSACTION,
      entityId: String(txn._id),
      metadata: { inventoryTransactionIds: [String(txn._id)] },
    });

    const summary = await repairLedgerAudits({
      olderThanMs: 0,
      now: new Date(Date.now() + 1_000),
      limit: 10,
      businessId: owner.businessId,
    });
    assert.equal(summary.repaired, 1, JSON.stringify(summary));
    assert.equal(summary.confirmed, 0, 'a transfer audit is not the leg movement audit');

    const audits = await auditsFor(txn._id);
    assert.equal(audits.filter((audit) => audit.action === AUDIT_ACTIONS.INVENTORY_STOCK_OUT).length, 1);
    assert.equal(audits.filter((audit) => audit.action === AUDIT_ACTIONS.INVENTORY_TRANSFERRED).length, 1);
    assert.ok((await InventoryTransaction.findById(txn._id).lean()).auditRecordedAt instanceof Date);
  });

  it('leaves a suppressed/compensated ledger row alone', async () => {
    const txn = await markedRow({ suppressed: true });
    const summary = await repairLedgerAudits({
      olderThanMs: 0,
      now: new Date(Date.now() + 1_000),
      limit: 10,
      businessId: owner.businessId,
    });
    assert.equal(summary.scanned, 0, 'a suppressed row is outside the scan');
    assert.equal((await auditsFor(txn._id)).length, 0);
  });

  it('is idempotent under two concurrent repair passes', async () => {
    const txn = await markedRow();
    const [first, second] = await Promise.all([
      repairLedgerAudits({
        olderThanMs: 0,
        now: new Date(Date.now() + 1_000),
        limit: 10,
        businessId: owner.businessId,
      }),
      repairLedgerAudits({
        olderThanMs: 0,
        now: new Date(Date.now() + 1_000),
        limit: 10,
        businessId: owner.businessId,
      }),
    ]);
    assert.ok(first.scanned >= 1);
    assert.ok(second.scanned >= 1);
    assert.equal((await auditsFor(txn._id)).length, 1, 'the deterministic key admits one audit');
    assert.ok((await InventoryTransaction.findById(txn._id).lean()).auditRecordedAt instanceof Date);
  });

  it('does not race an in-flight request inside the grace window', async () => {
    const txn = await InventoryTransaction.create({
      businessId: owner.businessId,
      userId: owner.userId,
      productId: product.id,
      locationId: location.id,
      type: 'STOCK_IN',
      quantity: 1,
      previousQuantity: 0,
      newQuantity: 1,
      auditEnqueuedAt: new Date(),
    });
    const summary = await repairLedgerAudits({ limit: 10, businessId: owner.businessId });
    assert.equal(summary.scanned, 0);
    assert.equal((await auditsFor(txn._id)).length, 0);
  });
});
