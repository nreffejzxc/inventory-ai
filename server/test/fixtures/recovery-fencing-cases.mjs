// DB-backed recovery fencing.
//
// Each test seeds the exact intermediate row a crashed process leaves behind,
// then holds the operation's next write at a test-only failpoint. The real
// scheduler deadline expires while the write is outstanding; the callback
// ignores abort, so the pass must be reported as abandoned and retain its
// Mongo-backed lease. Later reapers must not start, and a later pass must not
// acquire the lease. No production code imports the failpoint.

import { it } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

import { dbSuite } from '../testEnv.mjs';
import { ensureDb } from '../helpers.mjs';
import Inventory from '../../src/models/inventory.model.ts';
import InventoryTransaction from '../../src/models/inventoryTransaction.model.ts';
import StockTransferOperation from '../../src/models/stockTransferOperation.model.ts';
import PurchaseOrder from '../../src/models/purchaseOrder.model.ts';
import StockMovementOperation from '../../src/models/stockMovementOperation.model.ts';
import IntegrityRecoveryLease from '../../src/models/integrityRecoveryLease.model.ts';
import {
  acquireIntegrityRecoveryLease,
  INTEGRITY_RECOVERY_LEASE_ID,
} from '../../src/services/integrityRecoveryLease.service.ts';
import { runIntegrityRecoveryPass } from '../../src/services/recoveryScheduler.ts';
import { recoverStaleTransferOperations } from '../../src/services/stockTransferRecovery.service.ts';
import { recoverStalePurchaseOrderClaims } from '../../src/services/purchaseOrderClaimRecovery.service.ts';
import { recoverStaleMovementReceipts } from '../../src/services/stockMovementReceiptRecovery.service.ts';
import {
  readPersistedRecoveryFence,
  recoveryFenceSnapshot,
  resetPersistedRecoveryFence,
  resetRecoveryFence,
} from '../../src/services/recoveryFence.service.ts';
import { holdModelWrite } from '../helpers/modelWriteFailpoint.mjs';

const { ObjectId } = mongoose.Types;
const dbOk = await ensureDb();

const EMPTY_TRANSFERS = { scanned: 0, completed: 0, compensated: 0, flagged: 0, failed: 0 };
const EMPTY_CLAIMS = { scanned: 0, released: 0, undone: 0, receipted: 0, flagged: 0, failed: 0 };
const EMPTY_MOVEMENTS = { scanned: 0, completed: 0, flagged: 0, blocked: 0, failed: 0 };
const EMPTY_MOVEMENT_AUDITS = { scanned: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 };
const EMPTY_PO_AUDITS = { scanned: 0, groups: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 };
const EMPTY_IMPORTS = { scanned: 0, enqueued: 0, delivered: 0, failed: 0 };
const EMPTY_MUTATIONS = { scanned: 0, delivered: 0, pending: 0, failed: 0 };
const EMPTY_OUTBOX = { scanned: 0, delivered: 0, failed: 0 };

const old = new Date(Date.now() - 10 * 60_000);

async function cleanupBusiness(businessId) {
  await Promise.all([
    Inventory.deleteMany({ businessId }),
    InventoryTransaction.deleteMany({ businessId }),
    StockTransferOperation.deleteMany({ businessId }),
    PurchaseOrder.deleteMany({ businessId }),
    StockMovementOperation.deleteMany({ businessId }),
  ]);
}

async function seedTransfer(businessId) {
  const productId = new ObjectId();
  const fromLocationId = new ObjectId();
  const toLocationId = new ObjectId();
  const sourceRowId = new ObjectId();
  const destinationRowId = new ObjectId();
  const operationId = new ObjectId();
  await Inventory.collection.insertMany([
    {
      _id: sourceRowId,
      businessId,
      productId,
      locationId: fromLocationId,
      quantity: 7,
      reservedQuantity: 0,
      transferOperationIds: [operationId],
    },
    {
      _id: destinationRowId,
      businessId,
      productId,
      locationId: toLocationId,
      quantity: 3,
      reservedQuantity: 0,
      transferOperationIds: [operationId],
    },
  ]);
  await StockTransferOperation.collection.insertOne({
    _id: operationId,
    businessId,
    productId,
    fromLocationId,
    toLocationId,
    quantity: 3,
    reference: `FENCE-TRANSFER-${operationId}`,
    state: 'DESTINATION_CREDITED',
    createdBy: new ObjectId(),
    sourceRowId,
    sourcePreviousQuantity: 10,
    sourceNewQuantity: 7,
    destinationRowId,
    destinationPreviousQuantity: 0,
    destinationNewQuantity: 3,
    destinationCreated: true,
    createdAt: old,
    updatedAt: old,
  });
  return operationId;
}

async function seedClaim(businessId) {
  const productId = new ObjectId();
  const claimId = new ObjectId();
  const poId = new ObjectId();
  await PurchaseOrder.collection.insertOne({
    _id: poId,
    businessId,
    number: `FENCE-CLAIM-${poId}`,
    supplierId: new ObjectId(),
    locationId: new ObjectId(),
    status: 'OPEN',
    items: [
      {
        productId,
        productName: 'Fence claim product',
        quantityOrdered: 5,
        quantityReceived: 0,
        quantityCommitted: 2,
      },
    ],
    claims: [
      {
        _id: claimId,
        productId,
        quantity: 2,
        createdBy: new ObjectId(),
        phase: 'CLAIMED',
        createdAt: old,
      },
    ],
    receipts: [],
    createdAt: old,
    updatedAt: old,
  });
  return poId;
}

async function seedMovement(businessId) {
  const productId = new ObjectId();
  const locationId = new ObjectId();
  const inventoryRowId = new ObjectId();
  const receiptId = new ObjectId();
  await Inventory.collection.insertOne({
    _id: inventoryRowId,
    businessId,
    productId,
    locationId,
    quantity: 5,
    reservedQuantity: 0,
  });
  await StockMovementOperation.collection.insertOne({
    _id: receiptId,
    businessId,
    requestKey: `fence-movement-${receiptId}`,
    requestFingerprint: `fence-fingerprint-${receiptId}`,
    kind: 'STOCK_IN',
    state: 'INVENTORY_WRITTEN',
    createdBy: new ObjectId(),
    productId,
    locationId,
    quantity: 5,
    previousQuantity: 0,
    newQuantity: 5,
    inventoryRowId,
    auditTracked: true,
    createdAt: old,
    updatedAt: old,
  });
  return receiptId;
}

function basePassOptions(overrides = {}) {
  return {
    owner: `fence-test-${process.pid}-${new ObjectId()}`,
    leaseTtlMs: 60_000,
    reaperTimeoutMs: 1_500,
    recoverTransfers: async () => EMPTY_TRANSFERS,
    recoverClaims: async () => EMPTY_CLAIMS,
    recoverMovements: async () => EMPTY_MOVEMENTS,
    recoverMovementAudits: async () => EMPTY_MOVEMENT_AUDITS,
    recoverLedgerAudits: async () => ({
      scanned: 0, repaired: 0, confirmed: 0, skipped: 0, failed: 0,
    }),
    recoverPoAudits: async () => EMPTY_PO_AUDITS,
    recoverImportAudits: async () => EMPTY_IMPORTS,
    recoverMutationAudits: async () => EMPTY_MUTATIONS,
    flushOutbox: async () => EMPTY_OUTBOX,
    monitorHealth: null,
    dispatchAlerts: null,
    ...overrides,
  };
}

async function resetTestLease() {
  resetRecoveryFence();
  await resetPersistedRecoveryFence();
  await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
}

async function assertAbandonedAndFenced({ name, failpoint, businessId, result, laterCalls }) {
  assert.equal(
    result.watchdog?.outcomes.find((outcome) => outcome.name === name)?.status,
    'abandoned',
    JSON.stringify(result.watchdog),
  );
  assert.equal(result.skipped, 'reaper-abandoned');
  assert.equal(result.lease?.retained, true);
  assert.ok(failpoint.calls() >= 1, 'the failpoint must be reached before the deadline');
  for (const [laterName, calls] of Object.entries(laterCalls)) {
    assert.equal(calls, 0, `${laterName} must not start after ${name} is abandoned`);
  }
  assert.equal(
    await IntegrityRecoveryLease.countDocuments({ _id: INTEGRITY_RECOVERY_LEASE_ID }),
    1,
    'the abandoned reaper must leave its lease in place',
  );

  const fence = recoveryFenceSnapshot();
  assert.equal(fence.state, 'fenced');
  assert.equal(fence.active, true);
  assert.equal(fence.abandonedReaper, name);
  assert.ok(fence.drainMs !== null && fence.drainMs >= 1_000, JSON.stringify(fence));
  assert.ok(fence.leaseExpiresAt);
  assert.ok(fence.leaseRemainingMs !== null && fence.leaseRemainingMs > 0);
  const durableFence = await readPersistedRecoveryFence();
  assert.equal(durableFence?.state, 'fenced');
  assert.equal(durableFence?.abandonedReaper, name);
  assert.equal(durableFence?.leaseOwner, fence.leaseOwner);

  const blocked = await runIntegrityRecoveryPass(basePassOptions({ owner: 'later-pass' }));
  assert.equal(blocked.skipped, 'lease-held');
  assert.equal(blocked.lease?.acquired, false);
  assert.equal(
    await acquireIntegrityRecoveryLease({ owner: 'later-owner', ttlMs: 60_000 }),
    null,
    'a later recovery pass cannot acquire the retained lease',
  );

  await cleanupBusiness(businessId);
  await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
  await resetPersistedRecoveryFence();
  resetRecoveryFence();
}

dbSuite('RECOVERY FENCING — DB-backed failpoints', dbOk, () => {
  it('★ transfer write beyond the deadline abandons the pass and retains the lease', async () => {
    await resetTestLease();
    const businessId = new ObjectId();
    await seedTransfer(businessId);
    let claimsRan = 0;
    let movementsRan = 0;
    const failpoint = holdModelWrite(InventoryTransaction, 'create');

    let result;
    try {
      result = await runIntegrityRecoveryPass(basePassOptions({
        recoverTransfers: recoverStaleTransferOperations,
        recoverClaims: async () => {
          claimsRan += 1;
          return EMPTY_CLAIMS;
        },
        recoverMovements: async () => {
          movementsRan += 1;
          return EMPTY_MOVEMENTS;
        },
      }));
      await assertAbandonedAndFenced({
        name: 'transfers',
        failpoint,
        businessId,
        result,
        laterCalls: { claims: claimsRan, movements: movementsRan },
      });
    } finally {
      failpoint.restore();
      await cleanupBusiness(businessId);
    }
  });

  it('★ PO-claim release write beyond the deadline abandons the pass and retains the lease', async () => {
    await resetTestLease();
    const businessId = new ObjectId();
    await seedClaim(businessId);
    let movementsRan = 0;
    const failpoint = holdModelWrite(PurchaseOrder, 'updateOne');

    let result;
    try {
      result = await runIntegrityRecoveryPass(basePassOptions({
        recoverClaims: recoverStalePurchaseOrderClaims,
        recoverMovements: async () => {
          movementsRan += 1;
          return EMPTY_MOVEMENTS;
        },
      }));
      await assertAbandonedAndFenced({
        name: 'claims',
        failpoint,
        businessId,
        result,
        laterCalls: { movements: movementsRan },
      });
    } finally {
      failpoint.restore();
      await cleanupBusiness(businessId);
    }
  });

  it('★ movement-receipt ledger write beyond the deadline abandons the pass and retains the lease', async () => {
    await resetTestLease();
    const businessId = new ObjectId();
    await seedMovement(businessId);
    const failpoint = holdModelWrite(InventoryTransaction, 'create');

    let result;
    try {
      result = await runIntegrityRecoveryPass(basePassOptions({
        recoverMovements: recoverStaleMovementReceipts,
      }));
      await assertAbandonedAndFenced({
        name: 'movements',
        failpoint,
        businessId,
        result,
        laterCalls: {},
      });
    } finally {
      failpoint.restore();
      await cleanupBusiness(businessId);
    }
  });

  it('★ an exhausted per-operation budget refuses every operation before its write', async () => {
    await resetTestLease();
    const businessId = new ObjectId();
    const transferId = await seedTransfer(businessId);
    const poId = await seedClaim(businessId);
    const receiptId = await seedMovement(businessId);
    const deadlineAt = Date.now() - 1;
    try {
      const [transfers, claims, movements] = await Promise.all([
        recoverStaleTransferOperations({ olderThanMs: 0, deadlineAt, maxTimeMS: 1 }),
        recoverStalePurchaseOrderClaims({ olderThanMs: 0, deadlineAt, maxTimeMS: 1 }),
        recoverStaleMovementReceipts({ olderThanMs: 0, deadlineAt, maxTimeMS: 1 }),
      ]);
      assert.deepEqual(transfers, EMPTY_TRANSFERS);
      assert.deepEqual(claims, EMPTY_CLAIMS);
      assert.deepEqual(movements, EMPTY_MOVEMENTS);
      assert.equal(await InventoryTransaction.countDocuments({ businessId }), 0);
      assert.equal(
        (await StockTransferOperation.findById(transferId).lean()).state,
        'DESTINATION_CREDITED',
      );
      assert.equal((await PurchaseOrder.findById(poId).lean()).claims.length, 1);
      assert.equal(
        (await StockMovementOperation.findById(receiptId).lean()).state,
        'INVENTORY_WRITTEN',
      );
    } finally {
      await cleanupBusiness(businessId);
    }
  });
});
