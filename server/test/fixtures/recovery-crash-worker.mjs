// Test child for a real process-death recovery case. The parent seeds one
// transfer journal in the test database, starts this worker, and kills it while
// the worker is inside the first ledger write. No production code imports this
// file. The worker acquires the real recovery lease before it reaches the
// failpoint, so the retained lease is the evidence the parent's second worker
// has to respect.

import mongoose from 'mongoose';

import { connectDatabase } from '../../src/config/db.ts';
import InventoryTransaction from '../../src/models/inventoryTransaction.model.ts';
import { recoverStaleTransferOperations } from '../../src/services/stockTransferRecovery.service.ts';
import { runIntegrityRecoveryPass } from '../../src/services/recoveryScheduler.ts';
import { holdModelWrite } from '../helpers/modelWriteFailpoint.mjs';

const EMPTY_CLAIMS = { scanned: 0, released: 0, undone: 0, receipted: 0, flagged: 0, failed: 0 };
const EMPTY_MOVEMENTS = { scanned: 0, completed: 0, flagged: 0, blocked: 0, failed: 0 };
const EMPTY_MOVEMENT_AUDITS = { scanned: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 };
const EMPTY_PO_AUDITS = { scanned: 0, groups: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 };
const EMPTY_IMPORTS = { scanned: 0, enqueued: 0, delivered: 0, failed: 0 };
const EMPTY_MUTATIONS = { scanned: 0, delivered: 0, pending: 0, failed: 0 };
const EMPTY_OUTBOX = { scanned: 0, delivered: 0, failed: 0 };

function send(message) {
  process.send?.(message);
}

async function main() {
  const connected = await connectDatabase();
  if (!connected) throw new Error('worker could not connect to MongoDB');
  const hold = process.env.CRASH_WORKER_HOLD === '1';
  const failpoint = hold ? holdModelWrite(InventoryTransaction, 'create') : null;
  if (failpoint) {
    void failpoint.reached.then(() => send({ type: 'holding' }));
  }
  send({ type: 'ready' });

  const result = await runIntegrityRecoveryPass({
    owner: process.env.CRASH_WORKER_OWNER,
    leaseTtlMs: 60_000,
    reaperTimeoutMs: 60_000,
    recoverTransfers: recoverStaleTransferOperations,
    recoverClaims: async () => EMPTY_CLAIMS,
    recoverMovements: async () => EMPTY_MOVEMENTS,
    recoverMovementAudits: async () => EMPTY_MOVEMENT_AUDITS,
    recoverLedgerAudits: async () => ({ scanned: 0, repaired: 0, confirmed: 0, skipped: 0, failed: 0 }),
    recoverPoAudits: async () => EMPTY_PO_AUDITS,
    recoverImportAudits: async () => EMPTY_IMPORTS,
    recoverMutationAudits: async () => EMPTY_MUTATIONS,
    flushOutbox: async () => EMPTY_OUTBOX,
    monitorHealth: null,
    dispatchAlerts: null,
  });
  send({ type: 'result', result });
  await mongoose.disconnect();
}

main().catch(async (err) => {
  send({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});