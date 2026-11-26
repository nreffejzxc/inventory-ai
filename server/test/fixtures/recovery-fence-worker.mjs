// Test child for real cross-process durable-fence evidence.
//
// `FENCE_WORKER_MODE=write` acquires the real recovery lease and writes the
// durable evidence, then exits without clearing it. `FENCE_WORKER_MODE=read`
// starts with no process-local fence and reads the same evidence through audit
// health. The parent deliberately uses two separate children so a module-state
// reset cannot stand in for a restart or another serving instance.
//
// No production code imports this fixture.

import mongoose from 'mongoose';

import { connectDatabase } from '../../src/config/db.ts';
import { readAuditHealth } from '../../src/services/auditHealth.service.ts';
import {
  persistRetainedRecoveryFence,
} from '../../src/services/recoveryFence.service.ts';
import {
  acquireIntegrityRecoveryLease,
} from '../../src/services/integrityRecoveryLease.service.ts';

function send(message) {
  process.send?.(message);
}

async function main() {
  const connected = await connectDatabase();
  if (!connected) throw new Error('fence worker could not connect to MongoDB');

  const mode = String(process.env.FENCE_WORKER_MODE || '').trim();
  if (mode === 'write') {
    const owner = String(process.env.FENCE_WORKER_OWNER || '').trim();
    if (!owner) throw new Error('FENCE_WORKER_OWNER is required for the writer');
    const lease = await acquireIntegrityRecoveryLease({
      owner,
      ttlMs: 60_000,
      token: process.env.FENCE_WORKER_TOKEN || undefined,
    });
    if (!lease) throw new Error('fence writer could not acquire the recovery lease');

    const now = new Date();
    await persistRetainedRecoveryFence({
      abandonedReaper: 'ledger-audits',
      abandonedAt: new Date(now.getTime() - 2_500).toISOString(),
      drainMs: 2_001,
      leaseOwner: lease.owner,
      leaseToken: lease.token,
      leaseExpiresAt: lease.expiresAt.toISOString(),
    });
    send({
      type: 'written',
      owner: lease.owner,
      token: lease.token,
      expiresAt: lease.expiresAt.toISOString(),
    });
  } else if (mode === 'read') {
    const health = await readAuditHealth({ now: new Date() });
    send({
      type: 'health',
      recoveryFence: health.recoveryFence,
      recoveryFenceSource: health.recoveryFenceSource,
      pausedAlert: health.alerts.some((alert) => /Recovery is paused/.test(alert)),
    });
  } else {
    throw new Error(`unknown FENCE_WORKER_MODE: ${mode || '(empty)'}`);
  }

  await mongoose.disconnect();
}

main().catch(async (err) => {
  send({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});
