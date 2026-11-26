// TLI — the transfer-ledger unique guard, the recovery lease, and the safe
// duplicate-deduplication migration.
//
// The guard is asserted against real MongoDB indexes, not just the schema:
// ordinary movements have no transferOperationId and must remain outside the
// partial index, while a second leg for the same operation and location must be
// refused even when two recovery passes race.
//
// The migration runs in a DISPOSABLE database in a child process. It has to
// create duplicate rows before the unique index exists, which cannot be done to
// the shared test database without dropping the guard every other suite relies
// on. The fixture drops its own database afterwards.

import { it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';

import { dbSuite } from './testEnv.mjs';
import { ensureDb, disconnectDb } from './helpers.mjs';
import AuditLog from '../src/models/auditLog.model.ts';
import Inventory from '../src/models/inventory.model.ts';
import InventoryTransaction from '../src/models/inventoryTransaction.model.ts';
import IntegrityRecoveryLease from '../src/models/integrityRecoveryLease.model.ts';
import RecoveryFence from '../src/models/recoveryFence.model.ts';
import StockTransferOperation from '../src/models/stockTransferOperation.model.ts';
import {
  acquireIntegrityRecoveryLease,
  INTEGRITY_RECOVERY_LEASE_ID,
} from '../src/services/integrityRecoveryLease.service.ts';
import {
  DEFAULT_RECOVERY_WAIT_TIMEOUT_MS,
  runIntegrityRecoveryPass,
  startIntegrityRecovery,
} from '../src/services/recoveryScheduler.ts';
import {
  clearPersistedRecoveryFence,
  persistRetainedRecoveryFence,
  readPersistedRecoveryFence,
  recordRetainedRecoveryFence,
  RECOVERY_FENCE_ID,
  recoveryFenceSnapshot,
  resetPersistedRecoveryFence,
  resetRecoveryFence,
} from '../src/services/recoveryFence.service.ts';
import { readAuditHealth } from '../src/services/auditHealth.service.ts';
import { holdModelWrite } from './helpers/modelWriteFailpoint.mjs';
// The DB-backed failpoint cases share this file's global recovery lease. Keeping
// them in the same sequenced suite prevents two test files from fencing each
// other with the single `integrity-recovery` lease document.
import './fixtures/recovery-fencing-cases.mjs';

const { ObjectId } = mongoose.Types;
const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(here, '..');
const fixturePath = path.join(here, 'fixtures', 'transfer-ledger-migration.mjs');
const crashWorkerPath = path.join(here, 'fixtures', 'recovery-crash-worker.mjs');
const fenceWorkerPath = path.join(here, 'fixtures', 'recovery-fence-worker.mjs');

const dbOk = await ensureDb();

function ledgerRow(businessId, transferOperationId, locationId, extra = {}) {
  return {
    businessId,
    productId: new ObjectId(),
    locationId,
    type: 'TRANSFER',
    quantity: 2,
    previousQuantity: 5,
    newQuantity: 3,
    reference: `TLI-${new ObjectId()}`,
    transferOperationId,
    userId: new ObjectId(),
    ...extra,
  };
}

function runFixture(env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [fixturePath], {
      cwd: serverRoot,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => child.kill(), 120_000);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr });
    });
  });
}

/** A real child worker; the parent can kill it while its write is outstanding. */
function startRecoveryWorker(overrides, workerPath = crashWorkerPath) {
  const child = spawn(process.execPath, [workerPath], {
    cwd: serverRoot,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      TEST_MODE: 'db',
      ...overrides,
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let stdout = '';
  let stderr = '';
  let result = null;
  const messages = [];
  const waiters = new Map();
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  child.on('message', (message) => {
    messages.push(message);
    if (message?.type === 'result') result = message.result;
    const waiter = waiters.get(message?.type);
    if (waiter) {
      waiters.delete(message.type);
      if (message.type === 'error') waiter.reject(new Error(message.message));
      else waiter.resolve(message);
    }
  });
  const closed = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`recovery worker timed out\n${stdout}\n${stderr}`));
    }, 30_000);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      for (const waiter of waiters.values()) {
        waiter.reject(new Error(`recovery worker closed before a message\n${stdout}\n${stderr}`));
      }
      waiters.clear();
      resolve({ code, signal, stdout, stderr, result, messages });
    });
  });
  const waitFor = (type) => {
    const existing = messages.find((message) => message?.type === type);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => waiters.set(type, { resolve, reject }));
  };
  return { child, waitFor, closed, result: () => result, output: () => `${stdout}\n${stderr}` };
}

const oldCrashRow = new Date(Date.now() - 10 * 60_000);

function quietRecovery(overrides = {}) {
  return {
    recoverTransfers: async () => ({ scanned: 0, completed: 0, compensated: 0, flagged: 0, failed: 0 }),
    recoverClaims: async () => ({ scanned: 0, released: 0, undone: 0, receipted: 0, flagged: 0, failed: 0 }),
    recoverMovements: async () => ({ scanned: 0, completed: 0, flagged: 0, blocked: 0, failed: 0 }),
    recoverMovementAudits: async () => ({ scanned: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 }),
    recoverLedgerAudits: async () => ({ scanned: 0, repaired: 0, confirmed: 0, skipped: 0, failed: 0 }),
    recoverPoAudits: async () => ({ scanned: 0, groups: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 }),
    recoverImportAudits: async () => ({ scanned: 0, enqueued: 0, delivered: 0, failed: 0 }),
    recoverMutationAudits: async () => ({ scanned: 0, delivered: 0, pending: 0, failed: 0 }),
    flushOutbox: async () => ({ scanned: 0, delivered: 0, failed: 0 }),
    monitorHealth: null,
    dispatchAlerts: null,
    ...overrides,
  };
}

/** Defer one Mongoose write so a real newer write can win before it reaches MongoDB. */
function deferModelWrite(model, method) {
  const original = model[method];
  let release;
  let markReached;
  const reached = new Promise((resolve) => {
    markReached = resolve;
  });
  model[method] = function deferredWrite(...args) {
    const target = this;
    return new Promise((resolve, reject) => {
      release = () => Promise.resolve(original.apply(target, args)).then(resolve, reject);
      markReached();
    });
  };
  return {
    reached,
    async release() {
      if (!release) throw new Error(`${model.modelName}.${method} was never called`);
      await release();
    },
    restore() {
      model[method] = original;
    },
  };
}

async function seedCrashTransfer(businessId) {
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
    reference: `CRASH-TRANSFER-${operationId}`,
    state: 'DESTINATION_CREDITED',
    createdBy: new ObjectId(),
    sourceRowId,
    sourcePreviousQuantity: 10,
    sourceNewQuantity: 7,
    destinationRowId,
    destinationPreviousQuantity: 0,
    destinationNewQuantity: 3,
    destinationCreated: true,
    createdAt: oldCrashRow,
    updatedAt: oldCrashRow,
  });
  return operationId;
}

async function cleanupCrashBusiness(businessId) {
  await Promise.all([
    AuditLog.deleteMany({ businessId }),
    Inventory.deleteMany({ businessId }),
    InventoryTransaction.deleteMany({ businessId }),
    StockTransferOperation.deleteMany({ businessId }),
  ]);
}

before(async () => {
  if (!dbOk) return;
  resetRecoveryFence();
  await resetPersistedRecoveryFence();
  await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
});

after(async () => {
  resetRecoveryFence();
  if (dbOk) {
    await resetPersistedRecoveryFence();
    await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
  }
  await disconnectDb();
});

dbSuite('TLI — unique transfer operation/location guard', dbOk, () => {
  it('★ refuses a second ledger leg for the same operation and location', async () => {
    const businessId = new ObjectId();
    const operationId = new ObjectId();
    const locationId = new ObjectId();
    const first = await InventoryTransaction.create(
      ledgerRow(businessId, operationId, locationId)
    );
    try {
      await assert.rejects(
        InventoryTransaction.create(ledgerRow(businessId, operationId, locationId)),
        (err) => err.code === 11000,
        'the unique guard must reject a duplicate operation/location leg'
      );
      // Same operation at the OTHER location (and the reverse) is a valid pair.
      const other = await InventoryTransaction.create(
        ledgerRow(businessId, operationId, new ObjectId())
      );
      await InventoryTransaction.deleteOne({ _id: other._id });
    } finally {
      await InventoryTransaction.deleteMany({
        businessId,
        transferOperationId: operationId,
      });
      assert.ok(first);
    }
  });

  it('keeps ordinary movements outside the partial index', async () => {
    const businessId = new ObjectId();
    const rows = [1, 2, 3].map(() => ({
      businessId,
      productId: new ObjectId(),
      locationId: new ObjectId(),
      type: 'STOCK_IN',
      quantity: 1,
      previousQuantity: 0,
      newQuantity: 1,
      userId: new ObjectId(),
    }));
    await InventoryTransaction.insertMany(rows);
    await InventoryTransaction.deleteMany({ businessId });
  });
});

dbSuite('TLI — recovery lease', dbOk, () => {
  it('grants one owner, renews, and releases only the owner', async () => {
    const first = await acquireIntegrityRecoveryLease({
      owner: 'owner-a',
      ttlMs: 60_000,
    });
    assert.ok(first);
    assert.equal(
      await acquireIntegrityRecoveryLease({ owner: 'owner-b', ttlMs: 60_000 }),
      null,
      'an active lease must not be taken over'
    );
    assert.equal(await first.renew(60_000), true);

    const second = await acquireIntegrityRecoveryLease({
      owner: 'owner-b',
      ttlMs: 60_000,
      now: new Date(Date.now() - 120_000),
    });
    assert.equal(second, null, 'a non-expired lease still belongs to owner-a');

    const stale = await acquireIntegrityRecoveryLease({
      owner: 'owner-b',
      ttlMs: 60_000,
      now: new Date(Date.now() + 120_000),
    });
    assert.ok(stale, 'an expired lease must be taken over');
    assert.equal(await first.release(), false, 'the old owner must not release the new lease');
    assert.equal(await stale.release(), true);
  });

  it('clears a retained fence when a later pass takes over the expired lease', async () => {
    const now = Date.now();
    resetRecoveryFence();
    await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
    recordRetainedRecoveryFence({
      abandonedReaper: 'transfers',
      abandonedAt: new Date(now - 120_000).toISOString(),
      drainMs: 2_001,
      leaseOwner: 'abandoned-owner',
      leaseExpiresAt: new Date(now - 60_000).toISOString(),
    });
    assert.equal(recoveryFenceSnapshot().state, 'expired');

    const emptyTransfers = { scanned: 0, completed: 0, compensated: 0, flagged: 0, failed: 0 };
    const emptyClaims = { scanned: 0, released: 0, undone: 0, receipted: 0, flagged: 0, failed: 0 };
    const emptyMovements = { scanned: 0, completed: 0, flagged: 0, blocked: 0, failed: 0 };
    const emptyMovementAudits = { scanned: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 };
    const emptyPoAudits = { scanned: 0, groups: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 };
    const emptyImports = { scanned: 0, enqueued: 0, delivered: 0, failed: 0 };
    const emptyMutations = { scanned: 0, delivered: 0, pending: 0, failed: 0 };
    const emptyOutbox = { scanned: 0, delivered: 0, failed: 0 };

    const result = await runIntegrityRecoveryPass({
      owner: 'takeover-owner',
      leaseTtlMs: 60_000,
      recoverTransfers: async () => emptyTransfers,
      recoverClaims: async () => emptyClaims,
      recoverMovements: async () => emptyMovements,
      recoverMovementAudits: async () => emptyMovementAudits,
      recoverLedgerAudits: async () => ({ scanned: 0, repaired: 0, confirmed: 0, skipped: 0, failed: 0 }),
      recoverPoAudits: async () => emptyPoAudits,
      recoverImportAudits: async () => emptyImports,
      recoverMutationAudits: async () => emptyMutations,
      flushOutbox: async () => emptyOutbox,
      monitorHealth: null,
    });

    assert.equal(result.skipped, undefined);
    assert.equal(result.lease?.acquired, true);
    assert.equal(recoveryFenceSnapshot().state, 'clear');
    assert.equal(
      await IntegrityRecoveryLease.countDocuments({ _id: INTEGRITY_RECOVERY_LEASE_ID }),
      0,
      'the takeover pass releases its lease',
    );
  });

  it('keeps durable fence evidence across restart and reports stale evidence after takeover', async () => {
    resetRecoveryFence();
    await clearPersistedRecoveryFence();
    await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
    const lease = await acquireIntegrityRecoveryLease({
      owner: 'durable-owner',
      ttlMs: 60_000,
      token: 'durable-token',
    });
    assert.ok(lease);
    const now = new Date();
    const evidence = {
      abandonedReaper: 'ledger-audits',
      abandonedAt: new Date(now.getTime() - 2_500).toISOString(),
      drainMs: 2_001,
      leaseOwner: lease.owner,
      leaseToken: lease.token,
      leaseExpiresAt: lease.expiresAt.toISOString(),
    };

    try {
      await persistRetainedRecoveryFence(evidence);

      // The process-local copy is gone on restart; the durable record and the
      // still-current lease must keep the fence visible.
      resetRecoveryFence();
      const afterRestart = await readPersistedRecoveryFence({ now });
      assert.equal(afterRestart?.state, 'fenced');
      assert.equal(afterRestart?.active, true);
      assert.equal(afterRestart?.abandonedReaper, 'ledger-audits');
      assert.equal(afterRestart?.leaseOwner, 'durable-owner');
      assert.equal(afterRestart?.leaseExpiresAt, lease.expiresAt.toISOString());

      // Another serving instance has no local fence; it reads the same evidence.
      const otherInstance = await readPersistedRecoveryFence({ now });
      assert.equal(otherInstance?.state, 'fenced');
      const health = await readAuditHealth({ now });
      assert.equal(health.recoveryFence.state, 'fenced');
      assert.equal(health.recoveryFenceSource, 'durable');
      assert.ok(health.alerts.some((alert) => /Recovery is paused/.test(alert)));

      // Evidence expiry is only a copy. If the same lease is still current and
      // has been renewed past that copy, health must use the lease expiry and
      // keep reporting the pause instead of falsely expiring it.
      await persistRetainedRecoveryFence({
        ...evidence,
        leaseExpiresAt: new Date(now.getTime() + 1_000).toISOString(),
      });
      const renewed = await readPersistedRecoveryFence({
        now: new Date(now.getTime() + 2_000),
      });
      assert.equal(renewed?.state, 'fenced');
      assert.equal(renewed?.leaseExpiresAt, lease.expiresAt.toISOString());

      const expired = await readPersistedRecoveryFence({
        now: new Date(lease.expiresAt.getTime() + 1),
      });
      assert.equal(expired?.state, 'expired');
      assert.equal(expired?.active, false);

      // Simulate a takeover that did not clear the old evidence: the current
      // lease has a different token. The record must be stale, not fenced.
      const future = new Date(now.getTime() + 5 * 60_000);
      await persistRetainedRecoveryFence({
        ...evidence,
        leaseExpiresAt: future.toISOString(),
      });
      resetRecoveryFence();
      await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
      await IntegrityRecoveryLease.create({
        _id: INTEGRITY_RECOVERY_LEASE_ID,
        owner: 'new-owner',
        token: 'new-token',
        acquiredAt: now,
        expiresAt: future,
      });
      const stale = await readPersistedRecoveryFence({ now });
      assert.equal(stale?.state, 'stale');
      assert.equal(stale?.active, false);
      assert.equal(stale?.abandonedReaper, 'ledger-audits');
      const staleHealth = await readAuditHealth({ now });
      assert.equal(staleHealth.recoveryFence.state, 'stale');
      assert.equal(staleHealth.recoveryFenceSource, 'durable');
      assert.equal(
        staleHealth.alerts.some((alert) => /Recovery is paused/.test(alert)),
        false,
      );
      assert.ok(
        staleHealth.alerts.some((alert) => /stale/.test(alert)),
        JSON.stringify(staleHealth.alerts),
      );

      await clearPersistedRecoveryFence();
      assert.equal(await readPersistedRecoveryFence({ now }), null);
    } finally {
      resetRecoveryFence();
      await clearPersistedRecoveryFence();
      await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
    }
  });

  it('skips the whole pass when another owner holds the lease', async () => {
    let transfersRan = 0;
    let claimsRan = 0;
    const blocker = await acquireIntegrityRecoveryLease({
      owner: 'blocker',
      ttlMs: 60_000,
    });
    assert.ok(blocker);
    try {
      const skipped = await runIntegrityRecoveryPass({
        owner: 'pass-owner',
        recoverTransfers: async () => {
          transfersRan += 1;
          return { scanned: 0, completed: 0, compensated: 0, flagged: 0, failed: 0 };
        },
        recoverClaims: async () => {
          claimsRan += 1;
          return { scanned: 0, released: 0, undone: 0, receipted: 0, flagged: 0, failed: 0 };
        },
        recoverMovements: async () => ({ scanned: 0, completed: 0, flagged: 0, blocked: 0, failed: 0 }),
        // Keep this lease test from delivering another concurrent suite's
        // outbox/import-repair rows in the shared test database.
        recoverMovementAudits: async () => ({ scanned: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 }),
        recoverPoAudits: async () => ({ scanned: 0, groups: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 }),
        recoverImportAudits: async () => ({ scanned: 0, enqueued: 0, delivered: 0, failed: 0 }),
        flushOutbox: async () => ({ scanned: 0, delivered: 0, failed: 0 }),
        monitorHealth: null,
      });
      assert.equal(skipped.skipped, 'lease-held');
      assert.equal(skipped.lease?.acquired, false);
      assert.equal(transfersRan, 0);
      assert.equal(claimsRan, 0);
    } finally {
      await blocker.release();
    }

    const ran = await runIntegrityRecoveryPass({
      owner: 'pass-owner',
      recoverTransfers: async () => {
        transfersRan += 1;
        return { scanned: 0, completed: 0, compensated: 0, flagged: 0, failed: 0 };
      },
      recoverClaims: async () => {
        claimsRan += 1;
        return { scanned: 0, released: 0, undone: 0, receipted: 0, flagged: 0, failed: 0 };
      },
      recoverMovements: async () => ({ scanned: 0, completed: 0, flagged: 0, blocked: 0, failed: 0 }),
      recoverMovementAudits: async () => ({ scanned: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 }),
      recoverPoAudits: async () => ({ scanned: 0, groups: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 }),
      recoverImportAudits: async () => ({ scanned: 0, enqueued: 0, delivered: 0, failed: 0 }),
      flushOutbox: async () => ({ scanned: 0, delivered: 0, failed: 0 }),
      monitorHealth: null,
    });
    assert.equal(ran.skipped, undefined);
    assert.equal(ran.lease?.acquired, true);
    assert.equal(ran.auditRepair?.outcomes.length, 6);
    assert.ok(ran.auditRepair?.outcomes.every((outcome) => outcome.status === 'completed'));
    assert.equal(transfersRan, 1);
    assert.equal(claimsRan, 1);
    assert.equal(
      await IntegrityRecoveryLease.countDocuments({ _id: INTEGRITY_RECOVERY_LEASE_ID }),
      0,
      'the pass must release its lease'
    );
  });

  it('fences a stuck reaper by retaining the lease until it expires', async () => {
    let stuckSignal;
    let claimsRan = 0;
    let movementsRan = 0;
    const started = Date.now();
    const result = await runIntegrityRecoveryPass({
      owner: 'watchdog-owner',
      leaseTtlMs: 60_000,
      reaperTimeoutMs: 50,
      // A promise that never settles stands in for a wedged driver call. The
      // pass must not wait for it, and its heartbeat must stop when the pass
      // returns so the abandoned work cannot renew the lease.
      recoverTransfers: (options) => {
        stuckSignal = options.signal;
        return new Promise(() => {});
      },
      recoverClaims: async () => {
        claimsRan += 1;
        return { scanned: 0, released: 0, undone: 0, receipted: 0, flagged: 0, failed: 0 };
      },
      recoverMovements: async () => {
        movementsRan += 1;
        return { scanned: 0, completed: 0, flagged: 0, blocked: 0, failed: 0 };
      },
      recoverMovementAudits: async () => ({ scanned: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 }),
      recoverPoAudits: async () => ({ scanned: 0, groups: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 }),
      recoverImportAudits: async () => ({ scanned: 0, enqueued: 0, delivered: 0, failed: 0 }),
      flushOutbox: async () => ({ scanned: 0, delivered: 0, failed: 0 }),
      monitorHealth: null,
    });

    const elapsedMs = Date.now() - started;
    assert.equal(result.watchdog?.timeoutMs, 50);
    assert.equal(
      result.watchdog?.outcomes.find((outcome) => outcome.name === 'transfers')?.status,
      'abandoned'
    );
    assert.equal(result.skipped, 'reaper-abandoned');
    assert.equal(result.lease?.retained, true);
    assert.equal(stuckSignal?.aborted, true, 'the abandoned reaper must be signalled to stop');
    assert.ok(elapsedMs < 5_000, `the pass waited ${elapsedMs}ms for a stuck reaper`);
    assert.equal(claimsRan, 0, 'a later reaper must not start while the lease is fenced');
    assert.equal(movementsRan, 0, 'a later reaper must not start while the lease is fenced');
    assert.equal(
      await IntegrityRecoveryLease.countDocuments({ _id: INTEGRITY_RECOVERY_LEASE_ID }),
      1,
      'an abandoned reaper must keep the lease fenced'
    );

    const blocked = await acquireIntegrityRecoveryLease({ owner: 'next-owner', ttlMs: 60_000 });
    assert.equal(blocked, null, 'a later pass must not acquire the retained lease');

    // This test is the only owner; remove the retained row so the next test can
    // acquire the lease without waiting for its real 60-second TTL.
    await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
    await resetPersistedRecoveryFence();
  });

  it('releases the lease when a timed-out reaper settles during the abort drain', async () => {
    let aborted = false;
    const result = await runIntegrityRecoveryPass({
      owner: 'watchdog-drain-owner',
      leaseTtlMs: 60_000,
      reaperTimeoutMs: 50,
      recoverTransfers: (options) =>
        new Promise((resolve) => {
          options.signal.addEventListener(
            'abort',
            () => {
              aborted = true;
              setTimeout(
                () => resolve({ scanned: 0, completed: 0, compensated: 0, flagged: 0, failed: 0 }),
                10,
              );
            },
            { once: true },
          );
        }),
      recoverClaims: async () => ({ scanned: 0, released: 0, undone: 0, receipted: 0, flagged: 0, failed: 0 }),
      recoverMovements: async () => ({ scanned: 0, completed: 0, flagged: 0, blocked: 0, failed: 0 }),
      recoverMovementAudits: async () => ({ scanned: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 }),
      recoverPoAudits: async () => ({ scanned: 0, groups: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 }),
      recoverImportAudits: async () => ({ scanned: 0, enqueued: 0, delivered: 0, failed: 0 }),
      flushOutbox: async () => ({ scanned: 0, delivered: 0, failed: 0 }),
      monitorHealth: null,
    });

    assert.equal(aborted, true);
    assert.equal(
      result.watchdog?.outcomes.find((outcome) => outcome.name === 'transfers')?.status,
      'timed_out'
    );
    assert.equal(result.lease?.retained, undefined);
    assert.equal(
      await IntegrityRecoveryLease.countDocuments({ _id: INTEGRITY_RECOVERY_LEASE_ID }),
      0,
      'a drained reaper must release the lease'
    );

    const next = await acquireIntegrityRecoveryLease({ owner: 'next-owner', ttlMs: 60_000 });
    assert.ok(next, 'the next pass must be able to acquire the released lease');
    assert.equal(await next.release(), true);
  });

  it('abandons a stuck audit-repair stage at the shared deadline and fences the lease', async () => {
    resetRecoveryFence();
    await resetPersistedRecoveryFence();
    await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
    let auditSignal;
    let ledgerRan = 0;
    let poRan = 0;
    let importRan = 0;
    let mutationRan = 0;
    let outboxRan = 0;
    const started = Date.now();
    try {
      const result = await runIntegrityRecoveryPass({
        owner: 'audit-deadline-owner',
        leaseTtlMs: 60_000,
        reaperTimeoutMs: 10_000,
        auditRepairTimeoutMs: 50,
        recoverTransfers: async () => ({ scanned: 0, completed: 0, compensated: 0, flagged: 0, failed: 0 }),
        recoverClaims: async () => ({ scanned: 0, released: 0, undone: 0, receipted: 0, flagged: 0, failed: 0 }),
        recoverMovements: async () => ({ scanned: 0, completed: 0, flagged: 0, blocked: 0, failed: 0 }),
        recoverMovementAudits: (options) => {
          auditSignal = options.signal;
          return new Promise(() => {});
        },
        recoverLedgerAudits: async () => {
          ledgerRan += 1;
          return { scanned: 0, repaired: 0, confirmed: 0, skipped: 0, failed: 0 };
        },
        recoverPoAudits: async () => {
          poRan += 1;
          return { scanned: 0, groups: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 };
        },
        recoverImportAudits: async () => {
          importRan += 1;
          return { scanned: 0, enqueued: 0, delivered: 0, failed: 0 };
        },
        recoverMutationAudits: async () => {
          mutationRan += 1;
          return { scanned: 0, delivered: 0, pending: 0, failed: 0 };
        },
        flushOutbox: async () => {
          outboxRan += 1;
          return { scanned: 0, delivered: 0, failed: 0 };
        },
        monitorHealth: null,
      });

      const elapsedMs = Date.now() - started;
      assert.equal(result.auditRepair?.timeoutMs, 50);
      assert.equal(result.auditRepair?.outcomes[0]?.name, 'movement-audits');
      assert.equal(result.auditRepair?.outcomes[0]?.status, 'abandoned');
      assert.equal(result.skipped, 'audit-repair-abandoned');
      assert.equal(result.lease?.retained, true);
      assert.equal(auditSignal?.aborted, true);
      assert.ok(elapsedMs < 5_000, `the audit stage held the pass for ${elapsedMs}ms`);
      assert.equal(ledgerRan + poRan + importRan + mutationRan + outboxRan, 0);
      assert.equal(
        await IntegrityRecoveryLease.countDocuments({ _id: INTEGRITY_RECOVERY_LEASE_ID }),
        1,
        'an abandoned audit stage must keep its lease fenced',
      );
      const durable = await readPersistedRecoveryFence();
      assert.equal(durable?.state, 'fenced');
      assert.equal(durable?.abandonedReaper, 'movement-audits');
    } finally {
      await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
      await resetPersistedRecoveryFence();
      resetRecoveryFence();
    }
  });

  it('★ bounds a hung durable fence write after an abandoned audit stage', async () => {
    resetRecoveryFence();
    await resetPersistedRecoveryFence();
    await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
    const fenceFailpoint = holdModelWrite(RecoveryFence, 'updateOne');
    const quiet = {
      recoverTransfers: async () => ({ scanned: 0, completed: 0, compensated: 0, flagged: 0, failed: 0 }),
      recoverClaims: async () => ({ scanned: 0, released: 0, undone: 0, receipted: 0, flagged: 0, failed: 0 }),
      recoverMovements: async () => ({ scanned: 0, completed: 0, flagged: 0, blocked: 0, failed: 0 }),
      recoverMovementAudits: async () => ({ scanned: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 }),
      recoverLedgerAudits: async () => ({ scanned: 0, repaired: 0, confirmed: 0, skipped: 0, failed: 0 }),
      recoverPoAudits: async () => ({ scanned: 0, groups: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 }),
      recoverImportAudits: async () => ({ scanned: 0, enqueued: 0, delivered: 0, failed: 0 }),
      recoverMutationAudits: async () => ({ scanned: 0, delivered: 0, pending: 0, failed: 0 }),
      flushOutbox: async () => ({ scanned: 0, delivered: 0, failed: 0 }),
      monitorHealth: null,
    };
    const started = Date.now();
    try {
      const result = await runIntegrityRecoveryPass({
        ...quiet,
        owner: 'fence-hang-owner',
        leaseTtlMs: 60_000,
        reaperTimeoutMs: 10_000,
        auditRepairTimeoutMs: 50,
        fenceWriteTimeoutMs: 50,
        recoverMovementAudits: () => new Promise(() => {}),
      });

      const elapsedMs = Date.now() - started;
      assert.equal(result.auditRepair?.outcomes[0]?.status, 'abandoned');
      assert.equal(result.skipped, 'audit-repair-abandoned');
      assert.equal(result.lease?.retained, true);
      assert.ok(
        elapsedMs < 5_000,
        `a hung fence write held the recovery pass for ${elapsedMs}ms`,
      );
      assert.equal(fenceFailpoint.calls(), 1, 'the fence write must be attempted exactly once');
      assert.equal(recoveryFenceSnapshot().state, 'fenced');
      assert.equal(
        await IntegrityRecoveryLease.countDocuments({ _id: INTEGRITY_RECOVERY_LEASE_ID }),
        1,
        'the bounded failed write must not release the retained lease',
      );
      assert.equal(
        await readPersistedRecoveryFence(),
        null,
        'the never-settling write did not create durable evidence',
      );

      // The scheduler's `running` guard is now clear: the next pass starts and
      // exits immediately on the retained lease instead of waiting for the hung
      // persistence promise forever.
      fenceFailpoint.restore();
      const next = await runIntegrityRecoveryPass({
        ...quiet,
        owner: 'fence-hang-next',
        leaseTtlMs: 60_000,
        fenceWriteTimeoutMs: 50,
      });
      assert.equal(next.skipped, 'lease-held');
    } finally {
      fenceFailpoint.restore();
      await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
      await resetPersistedRecoveryFence();
      resetRecoveryFence();
    }
  });

  it('stops the audit batch after a timed-out stage drains and releases the lease', async () => {
    resetRecoveryFence();
    await resetPersistedRecoveryFence();
    await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
    let aborted = false;
    let ledgerRan = 0;
    try {
      const result = await runIntegrityRecoveryPass({
        owner: 'audit-drain-owner',
        leaseTtlMs: 60_000,
        reaperTimeoutMs: 10_000,
        auditRepairTimeoutMs: 50,
        recoverTransfers: async () => ({ scanned: 0, completed: 0, compensated: 0, flagged: 0, failed: 0 }),
        recoverClaims: async () => ({ scanned: 0, released: 0, undone: 0, receipted: 0, flagged: 0, failed: 0 }),
        recoverMovements: async () => ({ scanned: 0, completed: 0, flagged: 0, blocked: 0, failed: 0 }),
        recoverMovementAudits: (options) =>
          new Promise((resolve) => {
            options.signal.addEventListener('abort', () => {
              aborted = true;
              setTimeout(
                () => resolve({ scanned: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 }),
                10,
              );
            }, { once: true });
          }),
        recoverLedgerAudits: async () => {
          ledgerRan += 1;
          return { scanned: 0, repaired: 0, confirmed: 0, skipped: 0, failed: 0 };
        },
        recoverPoAudits: async () => ({ scanned: 0, groups: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 }),
        recoverImportAudits: async () => ({ scanned: 0, enqueued: 0, delivered: 0, failed: 0 }),
        recoverMutationAudits: async () => ({ scanned: 0, delivered: 0, pending: 0, failed: 0 }),
        flushOutbox: async () => ({ scanned: 0, delivered: 0, failed: 0 }),
        monitorHealth: null,
      });

      assert.equal(aborted, true);
      assert.equal(result.auditRepair?.outcomes[0]?.status, 'timed_out');
      assert.equal(result.skipped, 'audit-repair-timeout');
      assert.equal(result.lease?.retained, undefined);
      assert.equal(ledgerRan, 0, 'no later stage may start after the batch deadline');
      assert.equal(
        await IntegrityRecoveryLease.countDocuments({ _id: INTEGRITY_RECOVERY_LEASE_ID }),
        0,
        'a drained audit stage releases the lease',
      );
    } finally {
      await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
      await resetPersistedRecoveryFence();
      resetRecoveryFence();
    }
  });

  it('★ bounds a hung lease acquisition and lets the scheduler start a later pass', async () => {
    resetRecoveryFence();
    await resetPersistedRecoveryFence();
    await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
    assert.equal(DEFAULT_RECOVERY_WAIT_TIMEOUT_MS, 10_000);
    const originalAcquire = IntegrityRecoveryLease.findOneAndUpdate;
    let acquisitionCalls = 0;
    IntegrityRecoveryLease.findOneAndUpdate = function hungAcquisition() {
      acquisitionCalls += 1;
      return { lean: () => new Promise(() => {}) };
    };
    const schedulerErrors = [];
    const scheduler = startIntegrityRecovery({
      initialDelayMs: 60_000,
      intervalMs: 60_000,
      logger: { log() {}, error(message) { schedulerErrors.push(message); } },
      passOptions: quietRecovery({
        owner: 'wait-acquire-owner',
        leaseTtlMs: 60_000,
        waitTimeoutMs: 50,
        reaperTimeoutMs: 1_000,
        auditRepairTimeoutMs: 1_000,
      }),
    });
    const started = Date.now();
    try {
      const first = await scheduler.runNow();
      const elapsedMs = Date.now() - started;
      assert.equal(
        first?.skipped,
        'lease-acquire-timeout',
        `result=${JSON.stringify(first)} calls=${acquisitionCalls} errors=${schedulerErrors.join(' | ')}`,
      );
      assert.ok(elapsedMs < 1_000, `a hung lease acquisition held the pass for ${elapsedMs}ms`);
      assert.equal(acquisitionCalls, 1, 'the acquisition must actually have been attempted');
      assert.equal(
        await IntegrityRecoveryLease.countDocuments({ _id: INTEGRITY_RECOVERY_LEASE_ID }),
        0,
        'the timed-out acquisition must not leave an unknown lease behind',
      );

      IntegrityRecoveryLease.findOneAndUpdate = originalAcquire;
      const second = await scheduler.runNow();
      assert.equal(second?.skipped, undefined, 'the scheduler running guard must be clear');
      assert.equal(second?.lease?.acquired, true, 'a later pass must be able to acquire the lease');
      assert.equal(
        await IntegrityRecoveryLease.countDocuments({ _id: INTEGRITY_RECOVERY_LEASE_ID }),
        0,
        'the later pass releases its lease normally',
      );
    } finally {
      IntegrityRecoveryLease.findOneAndUpdate = originalAcquire;
      scheduler.stop();
      await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
      await resetPersistedRecoveryFence();
      resetRecoveryFence();
    }
  });

  it('★ releases a late lease acquisition by its own token', async () => {
    resetRecoveryFence();
    await resetPersistedRecoveryFence();
    await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
    const originalAcquire = IntegrityRecoveryLease.findOneAndUpdate;
    let acquisitionCalls = 0;
    IntegrityRecoveryLease.findOneAndUpdate = function delayedAcquisition(...args) {
      const target = this;
      acquisitionCalls += 1;
      return {
        lean: () => new Promise((resolve, reject) => {
          setTimeout(() => {
            try {
              // Do not feed the Mongoose Query into Promise.resolve: the query
              // is thenable, and adopting it would lose the .lean() method.
              const query = originalAcquire.apply(target, args);
              Promise.resolve(query.lean()).then(resolve, reject);
            } catch (err) {
              reject(err);
            }
          }, 100);
        }),
      };
    };
    try {
      const result = await runIntegrityRecoveryPass({
        ...quietRecovery(),
        owner: 'late-acquire-owner',
        leaseTtlMs: 60_000,
        waitTimeoutMs: 50,
        reaperTimeoutMs: 1_000,
        auditRepairTimeoutMs: 1_000,
      });
      assert.equal(result.skipped, 'lease-acquire-timeout');
      assert.equal(acquisitionCalls, 1);
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(
        await IntegrityRecoveryLease.countDocuments({ _id: INTEGRITY_RECOVERY_LEASE_ID }),
        0,
        'a late acquisition must release only its own token',
      );
    } finally {
      IntegrityRecoveryLease.findOneAndUpdate = originalAcquire;
      await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
      await resetPersistedRecoveryFence();
      resetRecoveryFence();
    }
  });

  it('★ lets a late lease release finish after the bounded pass returns', async () => {
    resetRecoveryFence();
    await resetPersistedRecoveryFence();
    await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
    const originalDelete = IntegrityRecoveryLease.deleteOne;
    let releaseCalls = 0;
    IntegrityRecoveryLease.deleteOne = function delayedRelease(...args) {
      const target = this;
      releaseCalls += 1;
      return new Promise((resolve, reject) => {
        setTimeout(() => {
          Promise.resolve(originalDelete.apply(target, args)).then(resolve, reject);
        }, 100);
      });
    };
    try {
      const result = await runIntegrityRecoveryPass({
        ...quietRecovery(),
        owner: 'late-release-owner',
        leaseTtlMs: 60_000,
        waitTimeoutMs: 50,
        reaperTimeoutMs: 1_000,
        auditRepairTimeoutMs: 1_000,
      });
      assert.equal(result.skipped, undefined);
      assert.equal(releaseCalls, 1);
      assert.equal(
        await IntegrityRecoveryLease.countDocuments({ _id: INTEGRITY_RECOVERY_LEASE_ID }),
        1,
        'the lease is retained until the late release actually completes',
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(
        await IntegrityRecoveryLease.countDocuments({ _id: INTEGRITY_RECOVERY_LEASE_ID }),
        0,
        'the late release completes without shortening the lease',
      );

      const next = await runIntegrityRecoveryPass({
        ...quietRecovery(),
        owner: 'late-release-next',
        leaseTtlMs: 60_000,
        waitTimeoutMs: 50,
        reaperTimeoutMs: 1_000,
        auditRepairTimeoutMs: 1_000,
      });
      assert.equal(next.skipped, undefined, 'a subsequent pass can acquire the released lease');
    } finally {
      IntegrityRecoveryLease.deleteOne = originalDelete;
      await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
      await resetPersistedRecoveryFence();
      resetRecoveryFence();
    }
  });

  it('★ bounds a hung lease release without shortening the lease', async () => {
    resetRecoveryFence();
    await resetPersistedRecoveryFence();
    await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
    const held = holdModelWrite(IntegrityRecoveryLease, 'deleteOne');
    const started = Date.now();
    try {
      const result = await runIntegrityRecoveryPass({
        ...quietRecovery(),
        owner: 'wait-release-owner',
        leaseTtlMs: 60_000,
        waitTimeoutMs: 50,
        reaperTimeoutMs: 1_000,
        auditRepairTimeoutMs: 1_000,
      });
      const elapsedMs = Date.now() - started;
      assert.equal(result.skipped, undefined);
      assert.ok(elapsedMs < 1_000, `a hung lease release held the pass for ${elapsedMs}ms`);
      assert.equal(await IntegrityRecoveryLease.countDocuments({ _id: INTEGRITY_RECOVERY_LEASE_ID }), 1);

      held.restore();
      const next = await runIntegrityRecoveryPass({
        ...quietRecovery(),
        owner: 'wait-release-next',
        leaseTtlMs: 60_000,
        waitTimeoutMs: 50,
        reaperTimeoutMs: 1_000,
        auditRepairTimeoutMs: 1_000,
      });
      assert.equal(next.skipped, 'lease-held', 'a later pass starts and sees the retained lease');
    } finally {
      held.restore();
      await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
      await resetPersistedRecoveryFence();
      resetRecoveryFence();
    }
  });

  it('★ bounds a hung post-pass health check', async () => {
    resetRecoveryFence();
    await resetPersistedRecoveryFence();
    await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
    const started = Date.now();
    try {
      const result = await runIntegrityRecoveryPass({
        ...quietRecovery({ monitorHealth: () => new Promise(() => {}) }),
        owner: 'wait-health-owner',
        leaseTtlMs: 60_000,
        waitTimeoutMs: 50,
        reaperTimeoutMs: 1_000,
        auditRepairTimeoutMs: 1_000,
      });
      const elapsedMs = Date.now() - started;
      assert.equal(result.auditHealth, null);
      assert.ok(elapsedMs < 1_000, `a hung health check held the pass for ${elapsedMs}ms`);
      assert.equal(await IntegrityRecoveryLease.countDocuments({ _id: INTEGRITY_RECOVERY_LEASE_ID }), 0);

      const next = await runIntegrityRecoveryPass({
        ...quietRecovery({ monitorHealth: async () => ({}) }),
        owner: 'wait-health-next',
        leaseTtlMs: 60_000,
        waitTimeoutMs: 50,
        reaperTimeoutMs: 1_000,
        auditRepairTimeoutMs: 1_000,
      });
      assert.ok(next.auditHealth, 'a later pass can complete its health read');
    } finally {
      await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
      await resetPersistedRecoveryFence();
      resetRecoveryFence();
    }
  });

  it('★ bounds a hung post-pass alert dispatch', async () => {
    resetRecoveryFence();
    await resetPersistedRecoveryFence();
    await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
    const started = Date.now();
    try {
      const result = await runIntegrityRecoveryPass({
        ...quietRecovery({
          monitorHealth: async () => ({}),
          dispatchAlerts: () => new Promise(() => {}),
        }),
        owner: 'wait-alert-owner',
        leaseTtlMs: 60_000,
        waitTimeoutMs: 50,
        reaperTimeoutMs: 1_000,
        auditRepairTimeoutMs: 1_000,
      });
      const elapsedMs = Date.now() - started;
      assert.ok(result.auditHealth, 'the alert call is reached after a successful health read');
      assert.ok(elapsedMs < 1_000, `a hung alert dispatch held the pass for ${elapsedMs}ms`);
      assert.equal(await IntegrityRecoveryLease.countDocuments({ _id: INTEGRITY_RECOVERY_LEASE_ID }), 0);
    } finally {
      await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
      await resetPersistedRecoveryFence();
      resetRecoveryFence();
    }
  });
});

dbSuite('TLI — delayed durable-fence races', dbOk, () => {
  it('★ a delayed clear cannot delete newer fence evidence', async () => {
    const now = Date.now();
    const before = new Date(now - 1_000);
    const older = {
      abandonedReaper: 'ledger-audits',
      abandonedAt: new Date(now - 5_000).toISOString(),
      drainMs: 2_001,
      leaseOwner: 'older-owner',
      leaseToken: 'older-token',
      leaseExpiresAt: new Date(now + 60_000).toISOString(),
    };
    const newer = {
      ...older,
      abandonedReaper: 'movements',
      abandonedAt: new Date(now).toISOString(),
      drainMs: 0,
      leaseOwner: 'newer-owner',
      leaseToken: 'newer-token',
    };
    resetRecoveryFence();
    await resetPersistedRecoveryFence();
    await persistRetainedRecoveryFence(older, { timeoutMs: 5_000 });
    const delayedDelete = deferModelWrite(RecoveryFence, 'deleteOne');
    try {
      const clear = clearPersistedRecoveryFence({ timeoutMs: 5_000, before });
      await delayedDelete.reached;
      // The clear has been started with its pass-start timestamp, but has not
      // reached MongoDB. A newer fence is written before it is released.
      await persistRetainedRecoveryFence(newer, { timeoutMs: 5_000 });
      await delayedDelete.release();
      await clear;

      const final = await RecoveryFence.findById(RECOVERY_FENCE_ID).lean();
      assert.ok(final, 'newer evidence must still exist');
      assert.equal(final.abandonedAt.toISOString(), newer.abandonedAt);
      assert.equal(final.abandonedReaper, 'movements');
      assert.equal(final.leaseOwner, 'newer-owner');
      assert.equal(final.leaseToken, 'newer-token');
    } finally {
      delayedDelete.restore();
      await resetPersistedRecoveryFence();
      resetRecoveryFence();
    }
  });

  it('★ a delayed persistence cannot replace newer fence evidence', async () => {
    const now = Date.now();
    const older = {
      abandonedReaper: 'ledger-audits',
      abandonedAt: new Date(now - 5_000).toISOString(),
      drainMs: 2_001,
      leaseOwner: 'older-owner',
      leaseToken: 'older-token',
      leaseExpiresAt: new Date(now + 60_000).toISOString(),
    };
    const newer = {
      abandonedReaper: 'movements',
      abandonedAt: new Date(now),
      drainMs: 0,
      leaseOwner: 'newer-owner',
      leaseToken: 'newer-token',
      leaseExpiresAt: new Date(now + 60_000),
    };
    resetRecoveryFence();
    await resetPersistedRecoveryFence();
    const delayedUpdate = deferModelWrite(RecoveryFence, 'updateOne');
    try {
      const delayed = persistRetainedRecoveryFence(older, { timeoutMs: 5_000 });
      await delayedUpdate.reached;
      // Write newer evidence directly through the native driver while the
      // older upsert is delayed. The older write must then fail (or be a no-op)
      // rather than moving the record backwards.
      await RecoveryFence.collection.updateOne(
        { _id: RECOVERY_FENCE_ID },
        { $set: newer },
        { upsert: true },
      );
      await delayedUpdate.release();
      await assert.rejects(
        delayed,
        (err) => err?.code === 11000 || /duplicate key/i.test(err?.message ?? ''),
        'the late older upsert must not overwrite newer evidence',
      );

      const final = await RecoveryFence.findById(RECOVERY_FENCE_ID).lean();
      assert.ok(final, 'newer evidence must still exist');
      assert.equal(final.abandonedAt.toISOString(), newer.abandonedAt.toISOString());
      assert.equal(final.abandonedReaper, 'movements');
      assert.equal(final.leaseOwner, 'newer-owner');
      assert.equal(final.leaseToken, 'newer-token');
    } finally {
      delayedUpdate.restore();
      await resetPersistedRecoveryFence();
      resetRecoveryFence();
    }
  });
});

dbSuite('TLI — real process death and two workers', dbOk, () => {
  it('★ kills a worker mid-write, blocks a second worker until lease expiry, then lets one take over', async () => {
    resetRecoveryFence();
    await resetPersistedRecoveryFence();
    await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
    const businessId = new ObjectId();
    const operationId = await seedCrashTransfer(businessId);
    const ownerA = `crash-a-${process.pid}-${Date.now()}`;
    const holder = startRecoveryWorker({
      CRASH_WORKER_HOLD: '1',
      CRASH_WORKER_OWNER: ownerA,
    });
    let second;
    let successor;
    try {
      await holder.waitFor('holding');
      second = startRecoveryWorker({
        CRASH_WORKER_HOLD: '0',
        CRASH_WORKER_OWNER: `crash-b-${process.pid}`,
      });
      const secondClosed = await second.closed;
      assert.equal(
        secondClosed.code,
        0,
        `second worker failed\n${secondClosed.stdout}\n${secondClosed.stderr}`,
      );
      assert.equal(secondClosed.result?.skipped, 'lease-held');
      assert.equal(secondClosed.result?.transfers, null);
      assert.equal(
        (await StockTransferOperation.findById(operationId).lean()).state,
        'DESTINATION_CREDITED',
        'the blocked worker must not perform the protected recovery write',
      );

      holder.child.kill('SIGKILL');
      const killed = await holder.closed;
      assert.ok(killed.signal, `worker exited normally (code ${killed.code}) instead of being killed`);
      assert.equal(
        await IntegrityRecoveryLease.countDocuments({ _id: INTEGRITY_RECOVERY_LEASE_ID }),
        1,
        'the killed worker leaves the lease behind',
      );

      // No waiting for a real 60-second TTL: explicitly move the stored lease
      // past its expiry, exactly as wall-clock time would.
      await IntegrityRecoveryLease.updateOne(
        { _id: INTEGRITY_RECOVERY_LEASE_ID },
        { $set: { expiresAt: new Date(Date.now() - 1_000) } },
      );
      successor = startRecoveryWorker({
        CRASH_WORKER_HOLD: '0',
        CRASH_WORKER_OWNER: `crash-c-${process.pid}`,
      });
      const successorClosed = await successor.closed;
      assert.equal(
        successorClosed.code,
        0,
        `successor failed\n${successorClosed.stdout}\n${successorClosed.stderr}`,
      );
      assert.equal(successorClosed.result?.lease?.acquired, true);
      assert.equal(successorClosed.result?.skipped, undefined);
      assert.equal(successorClosed.result?.transfers?.completed, 1);
      assert.equal(
        (await StockTransferOperation.findById(operationId).lean()).state,
        'COMPLETED',
      );
      assert.equal(
        await InventoryTransaction.countDocuments({ businessId, transferOperationId: operationId }),
        2,
        'takeover must write exactly the two transfer ledger legs',
      );
    } finally {
      for (const worker of [holder, second, successor]) {
        if (worker && worker.child.exitCode === null && !worker.child.killed) {
          worker.child.kill('SIGKILL');
        }
      }
      await cleanupCrashBusiness(businessId);
      await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
      await resetPersistedRecoveryFence();
      resetRecoveryFence();
    }
  });

  it('★ a separate process writes durable fence evidence and another reads it from audit health', async () => {
    resetRecoveryFence();
    await resetPersistedRecoveryFence();
    await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });

    const writer = startRecoveryWorker(
      {
        FENCE_WORKER_MODE: 'write',
        FENCE_WORKER_OWNER: `fence-writer-${process.pid}`,
        FENCE_WORKER_TOKEN: `fence-token-${Date.now()}`,
      },
      fenceWorkerPath,
    );
    let reader;
    try {
      await writer.waitFor('written');
      const writerClosed = await writer.closed;
      assert.equal(
        writerClosed.code,
        0,
        `fence writer failed\n${writerClosed.stdout}\n${writerClosed.stderr}`,
      );
      assert.equal(
        recoveryFenceSnapshot().state,
        'clear',
        'the parent process must not receive the writer child’s module state',
      );

      reader = startRecoveryWorker(
        { FENCE_WORKER_MODE: 'read' },
        fenceWorkerPath,
      );
      const message = await reader.waitFor('health');
      const readerClosed = await reader.closed;
      assert.equal(
        readerClosed.code,
        0,
        `fence reader failed\n${readerClosed.stdout}\n${readerClosed.stderr}`,
      );
      assert.equal(message.recoveryFence.state, 'fenced');
      assert.equal(message.recoveryFence.active, true);
      assert.equal(message.recoveryFence.abandonedReaper, 'ledger-audits');
      assert.equal(message.recoveryFence.drainMs, 2_001);
      assert.equal(message.recoveryFence.leaseOwner, `fence-writer-${process.pid}`);
      assert.ok(message.recoveryFence.leaseRemainingMs > 0);
      assert.equal(message.recoveryFenceSource, 'durable');
      assert.equal(message.pausedAlert, true);
    } finally {
      for (const worker of [writer, reader]) {
        if (worker && worker.child.exitCode === null && !worker.child.killed) {
          worker.child.kill('SIGKILL');
        }
      }
      await IntegrityRecoveryLease.deleteOne({ _id: INTEGRITY_RECOVERY_LEASE_ID });
      await resetPersistedRecoveryFence();
      resetRecoveryFence();
    }
  });
});

dbSuite('TLI — duplicate migration', dbOk, () => {
  it('refuses ambiguity before any write, then quarantines exact copies and builds the guard', async () => {
    const database = `inventoryai_mig_${process.pid}_${Date.now().toString(36)}`;
    const result = await runFixture({
      ...process.env,
      NODE_ENV: 'test',
      TEST_MODE: 'db',
      MIGRATION_DB_NAME: database,
    });
    assert.equal(
      result.code,
      0,
      `migration fixture failed (code ${result.code}, signal ${result.signal || 'none'})\n` +
        `${result.stderr.slice(0, 4000)}`
    );
    const report = JSON.parse(result.stdout.trim().split('\n').filter(Boolean).pop());
    assert.equal(report.blockedBeforeWrites, true);
    assert.equal(report.rowsAfterBlocked, 5);
    assert.equal(report.quarantineAfterBlocked, 0);
    assert.equal(report.conflictBlocked, true);
    assert.equal(report.conflictName, 'legacy_transfer_ledger_key');
    assert.equal(report.rowsAfterConflict, 3);
    assert.equal(report.quarantineAfterConflict, 0);
    assert.equal(report.cappedBlocked, true);
    assert.match(report.cappedReason, /--limit=1/);
    assert.equal(report.rowsAfterCapped, 3);
    assert.equal(report.quarantined, 2);
    assert.equal(report.remainingGroupRows, 1);
    assert.equal(report.ordinaryRowsAccepted, 3);
    assert.equal(report.duplicateRejected, true);
    assert.equal(report.indexUnique, true);
    assert.equal(report.indexPartialField, 'transferOperationId');
  });
});
