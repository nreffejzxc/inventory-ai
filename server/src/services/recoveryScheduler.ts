import mongoose from 'mongoose';

import { INSTANCE_ID } from '../config/instanceIdentity.ts';
import { recoverStaleTransferOperations } from './stockTransferRecovery.service.ts';
import { recoverStalePurchaseOrderClaims } from './purchaseOrderClaimRecovery.service.ts';
import { recoverStaleMovementReceipts } from './stockMovementReceiptRecovery.service.ts';
import {
  acquireIntegrityRecoveryLease,
  DEFAULT_INTEGRITY_RECOVERY_LEASE_MS,
} from './integrityRecoveryLease.service.ts';
import {
  DEFAULT_RECOVERY_JOB_TIMEOUT_MS,
  DEFAULT_RECOVERY_PASS_TIMEOUT_MS,
  recoveryLeaseDisposition,
  runRecoveryJob,
  runRecoveryStep,
  startRecoveryPassWatchdog,
  type RecoveryJobOutcome,
  type RecoveryLogger,
} from './recoveryWatchdog.ts';

const DEFAULT_INTERVAL_MS = 5 * 60_000;
const DEFAULT_INITIAL_DELAY_MS = 30_000;

export type RecoveryJobName = 'transfers' | 'claims' | 'movements';

export type IntegrityRecoveryHandle = {
  stop: () => void;
  runNow: () => Promise<IntegrityRecoveryTotals | null>;
};

export type IntegrityRecoveryTotals = {
  transfers: Awaited<ReturnType<typeof recoverStaleTransferOperations>> | null;
  claims: Awaited<ReturnType<typeof recoverStalePurchaseOrderClaims>> | null;
  movements: Awaited<ReturnType<typeof recoverStaleMovementReceipts>> | null;
  lease: { acquired: boolean; owner?: string; expiresAt?: string } | null;
  /** Set when the pass deliberately did nothing; never a claim that recovery is clean. */
  skipped?: 'not-connected' | 'lease-held' | 'lease-timeout';
  /** Jobs that exceeded their own or the pass deadline; the pass ended without their result. */
  timedOut?: RecoveryJobName[];
  /** Wall-clock duration of the pass, including lease acquisition and every job. */
  durationMs?: number;
};

/**
 * One reconciliation pass. All three reapers are independently bounded and
 * idempotent, so a failure in one never prevents the other from running. Only
 * meaningful activity is logged; an empty pass stays silent.
 *
 * The pass owns a Mongo-backed lease for its whole duration. Two serving
 * instances therefore cannot scan the same rows together, and a process that
 * dies leaves only a lease that expires. The reapers and the unique ledger
 * guard remain safe even if a lease is lost mid-pass; the lease prevents waste
 * and duplicate recovery audits, it is not the correctness boundary.
 *
 * DEADLINES. Lease acquisition and every job are bounded by `jobTimeoutMs` and
 * by the remaining `passTimeoutMs` budget, and the pass watchdog logs one line
 * if the whole budget expires. Each step gets an AbortSignal and a `maxTimeMS`
 * budget; a timeout aborts the signal and Mongo cancels a query at the server.
 * Reapers stop between rows when the signal aborts. A query already unwinding
 * can briefly outlive the pass, so the lease is still left to expire rather than
 * released into a second pass. That keeps a stuck scan from blocking recovery
 * forever without allowing two passes to overlap a cancelled query.
 */
export async function runIntegrityRecoveryPass({
  owner = INSTANCE_ID,
  leaseTtlMs = DEFAULT_INTEGRITY_RECOVERY_LEASE_MS,
  jobTimeoutMs = DEFAULT_RECOVERY_JOB_TIMEOUT_MS,
  passTimeoutMs = DEFAULT_RECOVERY_PASS_TIMEOUT_MS,
  acquireLease = acquireIntegrityRecoveryLease,
  isConnected = () => mongoose.connection.readyState === 1,
  logger = console,
  recoverTransfers = recoverStaleTransferOperations,
  recoverClaims = recoverStalePurchaseOrderClaims,
  recoverMovements = recoverStaleMovementReceipts,
}: {
  owner?: string;
  leaseTtlMs?: number;
  jobTimeoutMs?: number;
  passTimeoutMs?: number;
  acquireLease?: typeof acquireIntegrityRecoveryLease;
  isConnected?: () => boolean;
  logger?: RecoveryLogger;
  recoverTransfers?: typeof recoverStaleTransferOperations;
  recoverClaims?: typeof recoverStalePurchaseOrderClaims;
  recoverMovements?: typeof recoverStaleMovementReceipts;
} = {}): Promise<IntegrityRecoveryTotals> {
  if (!isConnected()) {
    return { transfers: null, claims: null, movements: null, lease: null, skipped: 'not-connected' };
  }

  const startedAt = Date.now();
  const watchdog = startRecoveryPassWatchdog({
    timeoutMs: passTimeoutMs,
    onExpire: (elapsedMs) => {
      logger.error(
        `[integrity-recovery] pass exceeded its ${passTimeoutMs}ms budget after ${elapsedMs}ms; ` +
          'remaining jobs are skipped.',
      );
    },
  });

  const leaseStep = await runRecoveryStep({
    run: ({ signal, maxTimeMS }) =>
      acquireLease({ owner, ttlMs: leaseTtlMs, maxTimeMS, signal }),
    timeoutMs: jobTimeoutMs,
    deadline: watchdog,
  });
  if (leaseStep.outcome === 'error') {
    watchdog.dispose();
    throw leaseStep.error;
  }
  if (leaseStep.outcome === 'timeout' || leaseStep.outcome === 'deadline') {
    watchdog.dispose();
    logger.error(
      '[integrity-recovery] lease acquisition did not finish within its deadline; ' +
        'this pass did nothing. A query that acquires late is left to expire without a heartbeat.',
    );
    return {
      transfers: null,
      claims: null,
      movements: null,
      lease: { acquired: false },
      skipped: 'lease-timeout',
      durationMs: Date.now() - startedAt,
    };
  }
  const lease = leaseStep.value;
  if (!lease) {
    watchdog.dispose();
    return { transfers: null, claims: null, movements: null, lease: { acquired: false }, skipped: 'lease-held' };
  }

  const heartbeatController = new AbortController();
  const heartbeat = setInterval(() => {
    void lease
      .renew(undefined, {
        maxTimeMS: jobTimeoutMs,
        signal: heartbeatController.signal,
      })
      .then(
      (stillOwner) => {
        if (!stillOwner) {
          logger.error('[integrity-recovery] the lease was taken over; the current pass will finish on guarded writes');
        }
      },
      (err: unknown) => {
        logger.error(
          `[integrity-recovery] could not renew the lease: ${err instanceof Error ? err.message : 'unknown error'}`,
        );
      },
    );
  }, Math.max(30_000, Math.floor(leaseTtlMs / 3)));
  heartbeat.unref?.();

  let transfers: IntegrityRecoveryTotals['transfers'];
  let claims: IntegrityRecoveryTotals['claims'];
  let movements: IntegrityRecoveryTotals['movements'];
  const outcomes: RecoveryJobOutcome[] = [];
  try {
    const transferJob = await runRecoveryJob({
      label: 'transfer',
      run: (context) => recoverTransfers(context),
      timeoutMs: jobTimeoutMs,
      deadline: watchdog,
      logger,
    });
    outcomes.push(transferJob.outcome);
    transfers = transferJob.value;

    const claimJob = await runRecoveryJob({
      label: 'PO claim',
      run: (context) => recoverClaims(context),
      timeoutMs: jobTimeoutMs,
      deadline: watchdog,
      logger,
    });
    outcomes.push(claimJob.outcome);
    claims = claimJob.value;

    const movementJob = await runRecoveryJob({
      label: 'movement receipt',
      run: (context) => recoverMovements(context),
      timeoutMs: jobTimeoutMs,
      deadline: watchdog,
      logger,
    });
    outcomes.push(movementJob.outcome);
    movements = movementJob.value;

    const transferWork =
      (transfers?.completed ?? 0) +
      (transfers?.compensated ?? 0) +
      (transfers?.flagged ?? 0) +
      (transfers?.failed ?? 0);
    const claimWork =
      (claims?.released ?? 0) +
      (claims?.undone ?? 0) +
      (claims?.receipted ?? 0) +
      (claims?.flagged ?? 0) +
      (claims?.failed ?? 0);
    const movementWork =
      (movements?.completed ?? 0) +
      (movements?.flagged ?? 0) +
      (movements?.blocked ?? 0) +
      (movements?.failed ?? 0);
    const auditWork =
      (movements?.auditRepair?.enqueued ?? 0) +
      (movements?.auditRepair?.delivered ?? 0) +
      (movements?.auditRepair?.alreadyAudited ?? 0) +
      (movements?.auditRepair?.failed ?? 0);
    if (transferWork > 0) {
      logger.log(
        `[integrity-recovery] transfers scanned=${transfers?.scanned ?? 0} completed=${transfers?.completed ?? 0} compensated=${transfers?.compensated ?? 0} flagged=${transfers?.flagged ?? 0} failed=${transfers?.failed ?? 0}`,
      );
    }
    if (claimWork > 0) {
      logger.log(
        `[integrity-recovery] PO claims scanned=${claims?.scanned ?? 0} released=${claims?.released ?? 0} undone=${claims?.undone ?? 0} receipted=${claims?.receipted ?? 0} flagged=${claims?.flagged ?? 0} failed=${claims?.failed ?? 0}`,
      );
    }
    if (movementWork > 0 || auditWork > 0) {
      logger.log(
        `[integrity-recovery] movement receipts scanned=${movements?.scanned ?? 0} completed=${movements?.completed ?? 0} flagged=${movements?.flagged ?? 0} blocked=${movements?.blocked ?? 0} failed=${movements?.failed ?? 0} ` +
          `auditEnqueued=${movements?.auditRepair?.enqueued ?? 0} auditDelivered=${movements?.auditRepair?.delivered ?? 0} ` +
          `auditAlreadyPresent=${movements?.auditRepair?.alreadyAudited ?? 0} auditFailed=${movements?.auditRepair?.failed ?? 0}`,
      );
    }

    const names: RecoveryJobName[] = ['transfers', 'claims', 'movements'];
    const timedOut = names.filter((_, index) => {
      const outcome = outcomes[index];
      return outcome === 'timeout' || outcome === 'deadline';
    });

    return {
      transfers,
      claims,
      movements,
      lease: { acquired: true, owner: lease.owner, expiresAt: lease.expiresAt.toISOString() },
      durationMs: Date.now() - startedAt,
      ...(timedOut.length > 0 ? { timedOut } : {}),
    };
  } finally {
    watchdog.dispose();
    // Stop a renewal that is already in flight. Without this, a heartbeat that
    // started just before the deadline could extend the lease after the pass has
    // returned, defeating the "leave it to expire" rule for a timed-out job.
    heartbeatController.abort();
    clearInterval(heartbeat);
    if (recoveryLeaseDisposition(outcomes) === 'expire') {
      // The abandoned query may still be running. Releasing here would let a
      // second pass overlap it; letting the lease expire keeps passes serialized.
      logger.error(
        '[integrity-recovery] a job exceeded its deadline; the lease is left to expire ' +
          'instead of being released early, so a still-running scan cannot overlap another pass.',
      );
    } else {
      // Releasing is itself a lease query; it must not turn a completed pass into
      // an unbounded wait. On timeout the lease is left to expire normally.
      const releaseStep = await runRecoveryStep({
        run: ({ maxTimeMS }) => lease.release({ maxTimeMS }),
        timeoutMs: Math.min(jobTimeoutMs, 10_000),
      });
      if (releaseStep.outcome === 'timeout') {
        logger.error(
          '[integrity-recovery] lease release exceeded its deadline; the lease is left to expire.',
        );
      } else if (releaseStep.outcome === 'error') {
        logger.error(
          `[integrity-recovery] could not release the lease: ${
            releaseStep.error instanceof Error ? releaseStep.error.message : 'unknown error'
          }`,
        );
      }
    }
  }
}

/**
 * Schedule recovery in a serving process. Timers are unref'd: recovery never
 * keeps a process alive. `stop()` clears both timers and prevents a new pass; an
 * already-running pass is bounded by its own deadlines and leaves its lease to
 * expire if it cannot finish. Passes never overlap, so a slow database cannot
 * stack scans on top of one another.
 */
export function startIntegrityRecovery({
  intervalMs = DEFAULT_INTERVAL_MS,
  initialDelayMs = DEFAULT_INITIAL_DELAY_MS,
  logger = console,
}: {
  intervalMs?: number;
  initialDelayMs?: number;
  logger?: RecoveryLogger;
} = {}): IntegrityRecoveryHandle {
  let running = false;
  let stopped = false;

  const runNow = async (): Promise<IntegrityRecoveryTotals | null> => {
    if (running || stopped) return null;
    running = true;
    try {
      return await runIntegrityRecoveryPass({ logger });
    } catch (err) {
      logger.error(
        `[integrity-recovery] unexpected pass failure: ${err instanceof Error ? err.message : 'unknown error'}`,
      );
      return null;
    } finally {
      running = false;
    }
  };

  const initial = setTimeout(() => {
    void runNow();
  }, Math.max(0, initialDelayMs));
  initial.unref?.();

  const interval = setInterval(() => {
    void runNow();
  }, Math.max(1000, intervalMs));
  interval.unref?.();

  logger.log(
    `Integrity recovery scheduled every ${Math.max(1, Math.round(intervalMs / 60_000))}m; first pass in ${Math.max(0, Math.round(initialDelayMs / 1000))}s.`,
  );

  return {
    stop: () => {
      stopped = true;
      clearTimeout(initial);
      clearInterval(interval);
    },
    runNow,
  };
}
