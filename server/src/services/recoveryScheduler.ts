import { randomUUID } from 'node:crypto';

import mongoose from 'mongoose';

import { INSTANCE_ID } from '../config/instanceIdentity.ts';
import { recoverStaleTransferOperations } from './stockTransferRecovery.service.ts';
import { recoverStalePurchaseOrderClaims } from './purchaseOrderClaimRecovery.service.ts';
import { recoverStaleMovementReceipts } from './stockMovementReceiptRecovery.service.ts';
import { recoverMovementAudits } from './stockMovementAudit.service.ts';
import { repairLedgerAudits } from './ledgerAuditRepair.service.ts';
import { recoverPoReceiveAudits } from './purchaseOrderReceiveAudit.service.ts';
import { recoverProductImportAudits } from './productImportAudit.service.ts';
import { recoverAuditIntents } from './auditIntent.service.ts';
import { flushAuditOutbox } from './auditOutbox.service.ts';
import {
  monitorAuditHealth,
  recordAuditRepairPass,
  type AuditHealthSnapshot,
} from './auditHealth.service.ts';
import {
  auditAlertConfig,
  auditAlertConfigurationLine,
  dispatchAuditAlert,
} from './auditAlert.service.ts';
import {
  acquireIntegrityRecoveryLease,
  DEFAULT_INTEGRITY_RECOVERY_LEASE_MS,
} from './integrityRecoveryLease.service.ts';
import {
  clearPersistedRecoveryFence,
  clearRecoveryFence,
  DEFAULT_RECOVERY_FENCE_WRITE_TIMEOUT_MS,
  persistRetainedRecoveryFence,
  recordRetainedRecoveryFence,
} from './recoveryFence.service.ts';
import { isRecoveryBudgetExceeded } from './recoveryBudget.service.ts';

const DEFAULT_INTERVAL_MS = 5 * 60_000;
const DEFAULT_INITIAL_DELAY_MS = 30_000;

/**
 * A single reaper must finish inside this budget. The wall clock is the
 * guarantee: a wedged query or driver call cannot keep the pass — and its
 * lease renewal — alive forever. Each reaper also receives the same budget as
 * Mongo `maxTimeMS`, so a query that reaches the server is cancelled there.
 */
export const DEFAULT_RECOVERY_REAPER_TIMEOUT_MS = 60_000;

/**
 * Bounds the non-reaper operations a pass awaits: lease acquisition, lease
 * release, the post-pass health read and alert dispatch. These operations are
 * not part of the reaper budget, but a wedged driver or provider call must not
 * keep the scheduler's `running` flag set indefinitely.
 */
export const DEFAULT_RECOVERY_WAIT_TIMEOUT_MS = 10_000;

/**
 * All six audit repair/outbox stages share ONE absolute deadline. This is not a
 * per-stage timeout: if the first stage consumes the budget, the remaining
 * stages are recorded as timed out and never start.
 */
export const DEFAULT_RECOVERY_AUDIT_REPAIR_TIMEOUT_MS = 60_000;

export type RecoveryReaperName = 'transfers' | 'claims' | 'movements';

export type RecoveryReaperOutcome = {
  name: RecoveryReaperName;
  /** `abandoned` means the callback did not settle after abort, so the lease was retained. */
  status: 'completed' | 'timed_out' | 'failed' | 'abandoned';
  durationMs: number;
  /** Time spent waiting for a timed-out callback to settle after abort. */
  drainMs?: number;
};

export type RecoveryAuditRepairName =
  | 'movement-audits'
  | 'ledger-audits'
  | 'po-receive-audits'
  | 'import-audits'
  | 'mutation-audits'
  | 'audit-outbox';

export type RecoveryAuditRepairOutcome = {
  name: RecoveryAuditRepairName;
  /** `abandoned` means the stage did not settle after abort, so the lease was retained. */
  status: 'completed' | 'timed_out' | 'failed' | 'abandoned';
  durationMs: number;
  /** Time spent waiting for a timed-out stage to settle after abort. */
  drainMs?: number;
};

export type IntegrityRecoveryHandle = {
  stop: () => void;
  runNow: () => Promise<IntegrityRecoveryTotals | null>;
};

export type IntegrityRecoveryTotals = {
  transfers: Awaited<ReturnType<typeof recoverStaleTransferOperations>> | null;
  claims: Awaited<ReturnType<typeof recoverStalePurchaseOrderClaims>> | null;
  movements: Awaited<ReturnType<typeof recoverStaleMovementReceipts>> | null;
  /** Completed keyed movements that never got a durable audit hand-off. */
  movementAudits: Awaited<ReturnType<typeof recoverMovementAudits>> | null;
  /** Direct ledger audits that never got a confirmed hand-off. */
  ledgerAudits: Awaited<ReturnType<typeof repairLedgerAudits>> | null;
  /** Finalized PO receipts that never got a durable audit hand-off. */
  poAudits: Awaited<ReturnType<typeof recoverPoReceiveAudits>> | null;
  /** Completed imports that never got a durable audit hand-off. */
  importAudits: Awaited<ReturnType<typeof recoverProductImportAudits>> | null;
  /** Durable audit intents embedded in product/reference/PO mutations. */
  mutationAudits: Awaited<ReturnType<typeof recoverAuditIntents>> | null;
  /** Pending, failed or abandoned audit-outbox deliveries. */
  auditOutbox: Awaited<ReturnType<typeof flushAuditOutbox>> | null;
  /** Aggregate outbox/repair health and any overdue alerts for this pass. */
  auditHealth: AuditHealthSnapshot | null;
  lease: {
    acquired: boolean;
    owner?: string;
    expiresAt?: string;
    /** True when an abandoned callback kept the lease fenced until it expires. */
    retained?: boolean;
  } | null;
  /** Per-reaper deadline result for this pass. */
  watchdog: { timeoutMs: number; outcomes: RecoveryReaperOutcome[] } | null;
  /** One shared deadline/abort result for the six audit-repair stages. */
  auditRepair: {
    timeoutMs: number;
    outcomes: RecoveryAuditRepairOutcome[];
  } | null;
  /** Set when the pass deliberately did nothing; never a claim that recovery is clean. */
  skipped?:
    | 'not-connected'
    | 'lease-held'
    | 'reaper-abandoned'
    | 'audit-repair-abandoned'
    | 'audit-repair-timeout'
    | 'lease-acquire-timeout';
};

class RecoveryWaitTimeout extends Error {
  constructor(operation: string, timeoutMs: number) {
    super(`[integrity-recovery] ${operation} exceeded ${timeoutMs}ms`);
    this.name = 'RecoveryWaitTimeout';
  }
}

/**
 * Bound one non-reaper await while consuming a late rejection. A timeout never
 * cancels the underlying driver/provider call; callers decide whether a late
 * success is safe (a late lease acquisition is released by its own token).
 */
async function withRecoveryWait<T>(
  operation: Promise<T>,
  timeoutMs: number,
  operationName: string,
): Promise<T> {
  const budget = Math.max(1, Math.floor(timeoutMs));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settled = operation.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  try {
    const result = await Promise.race([
      settled,
      new Promise<{ ok: false; error: RecoveryWaitTimeout }>((resolve) => {
        timer = setTimeout(
          () => resolve({ ok: false, error: new RecoveryWaitTimeout(operationName, budget) }),
          budget,
        );
        timer.unref?.();
      }),
    ]);
    if (!result.ok) throw result.error;
    return result.value;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

class ReaperDeadlineExceeded extends Error {
  constructor(name: string, timeoutMs: number) {
    super(`[integrity-recovery] ${name} reaper exceeded ${timeoutMs}ms`);
    this.name = 'ReaperDeadlineExceeded';
  }
}

class AuditRepairDeadlineExceeded extends Error {
  constructor(name: string, timeoutMs: number) {
    super(`[integrity-recovery] ${name} exceeded the shared ${timeoutMs}ms audit-repair budget`);
    this.name = 'AuditRepairDeadlineExceeded';
  }
}

/** How long a timed-out callback gets to notice the abort and settle. */
export const REAPER_ABORT_DRAIN_MS = 2_000;

/**
 * Run one reaper under a wall clock + server-side cap. Never throws.
 *
 * A timeout aborts the callback and then gives it a short drain window. If it
 * settles, the next reaper may start and the lease may be released. If it does
 * not, the caller MUST retain the lease: the abandoned promise may still write,
 * and releasing the lease would let a later pass overlap it.
 */
export async function runReaper<T>(
  name: RecoveryReaperName,
  timeoutMs: number,
  run: (signal: AbortSignal, maxTimeMS: number, deadlineAt: number) => Promise<T>,
): Promise<{ value: T | null; outcome: RecoveryReaperOutcome; abandoned: boolean }> {
  const budgetMs = Math.max(1, Math.floor(timeoutMs));
  const startedAt = Date.now();
  const deadlineAt = startedAt + budgetMs;
  const controller = new AbortController();
  const running = Promise.resolve().then(() => run(controller.signal, budgetMs, deadlineAt));
  const settled = running.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      settled,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new ReaperDeadlineExceeded(name, budgetMs)),
          budgetMs,
        );
        timer.unref?.();
      }),
    ]);
    if (!result.ok) throw result.error;
    return {
      value: result.value,
      outcome: { name, status: 'completed', durationMs: Date.now() - startedAt },
      abandoned: false,
    };
  } catch (err) {
    const timedOut = err instanceof ReaperDeadlineExceeded;
    if (timedOut) {
      controller.abort(err);
      const drainStartedAt = Date.now();
      const drained = await new Promise<boolean>((resolve) => {
        const drainTimer = setTimeout(() => resolve(false), REAPER_ABORT_DRAIN_MS);
        drainTimer.unref?.();
        void settled.then(() => {
          clearTimeout(drainTimer);
          resolve(true);
        });
      });
      const drainMs = Date.now() - drainStartedAt;
      if (!drained) {
        console.error(
          `[integrity-recovery] ${name} reaper did not settle within ${REAPER_ABORT_DRAIN_MS}ms of abort ` +
            `(drainMs=${drainMs}); retaining the lease to fence it from the next pass`,
        );
      }
      return {
        value: null,
        outcome: {
          name,
          status: drained ? 'timed_out' : 'abandoned',
          durationMs: Date.now() - startedAt,
          drainMs,
        },
        abandoned: !drained,
      };
    }
    console.error(
      `[integrity-recovery] ${name} reaper failed: ${err instanceof Error ? err.message : 'unknown error'}`,
    );
    return {
      value: null,
      outcome: {
        name,
        status: 'failed',
        durationMs: Date.now() - startedAt,
      },
      abandoned: false,
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Run one audit-repair stage inside the batch's shared absolute deadline. Never
 * throws. The shared controller is aborted when the deadline expires; a stage
 * that settles during the drain is timed out and the pass may release its
 * lease, while one that ignores abort is abandoned and MUST retain it.
 */
export async function runAuditRepairStage<T>(
  name: RecoveryAuditRepairName,
  timeoutMs: number,
  deadlineAt: number,
  controller: AbortController,
  run: (signal: AbortSignal, maxTimeMS: number, deadlineAt: number) => Promise<T>,
): Promise<{ value: T | null; outcome: RecoveryAuditRepairOutcome; abandoned: boolean }> {
  const startedAt = Date.now();
  const remainingMs = deadlineAt - startedAt;
  if (remainingMs <= 0) {
    return {
      value: null,
      outcome: { name, status: 'timed_out', durationMs: 0 },
      abandoned: false,
    };
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const running = Promise.resolve().then(() =>
    run(controller.signal, Math.max(1, remainingMs), deadlineAt),
  );
  const settled = running.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );

  try {
    const result = await Promise.race([
      settled,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new AuditRepairDeadlineExceeded(name, timeoutMs)), remainingMs);
        timer.unref?.();
      }),
    ]);
    if (!result.ok) throw result.error;
    return {
      value: result.value,
      outcome: { name, status: 'completed', durationMs: Date.now() - startedAt },
      abandoned: false,
    };
  } catch (err) {
    const timedOut =
      err instanceof AuditRepairDeadlineExceeded || isRecoveryBudgetExceeded(err);
    if (timedOut) {
      controller.abort(err);
      const drainStartedAt = Date.now();
      const drained = await new Promise<boolean>((resolve) => {
        const drainTimer = setTimeout(() => resolve(false), REAPER_ABORT_DRAIN_MS);
        drainTimer.unref?.();
        void settled.then(() => {
          clearTimeout(drainTimer);
          resolve(true);
        });
      });
      const drainMs = Date.now() - drainStartedAt;
      if (!drained) {
        console.error(
          `[integrity-recovery] ${name} audit stage did not settle within ` +
            `${REAPER_ABORT_DRAIN_MS}ms of the shared deadline abort (drainMs=${drainMs}); ` +
            'retaining the lease to fence it from the next pass',
        );
      }
      return {
        value: null,
        outcome: {
          name,
          status: drained ? 'timed_out' : 'abandoned',
          durationMs: Date.now() - startedAt,
          drainMs,
        },
        abandoned: !drained,
      };
    }
    console.error(
      `[integrity-recovery] ${name} audit stage failed: ${
        err instanceof Error ? err.message : 'unknown error'
      }`,
    );
    return {
      value: null,
      outcome: { name, status: 'failed', durationMs: Date.now() - startedAt },
      abandoned: false,
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * One reconciliation pass. Both reapers are independently bounded and
 * idempotent, so a failure in one never prevents the other from running. Only
 * meaningful activity is logged; an empty pass stays silent.
 *
 * The pass owns a Mongo-backed lease for its whole duration. Two serving
 * instances therefore cannot scan the same rows together, and a process that
 * dies leaves only a lease that expires. The reapers and the unique ledger
 * guard remain safe even if a lease is lost mid-pass; the lease prevents waste
 * and duplicate recovery audits, it is not the correctness boundary.
 */
export async function runIntegrityRecoveryPass({
  owner = INSTANCE_ID,
  leaseTtlMs = DEFAULT_INTEGRITY_RECOVERY_LEASE_MS,
  reaperTimeoutMs = DEFAULT_RECOVERY_REAPER_TIMEOUT_MS,
  auditRepairTimeoutMs = DEFAULT_RECOVERY_AUDIT_REPAIR_TIMEOUT_MS,
  fenceWriteTimeoutMs = DEFAULT_RECOVERY_FENCE_WRITE_TIMEOUT_MS,
  waitTimeoutMs = DEFAULT_RECOVERY_WAIT_TIMEOUT_MS,
  recoverTransfers = recoverStaleTransferOperations,
  recoverClaims = recoverStalePurchaseOrderClaims,
  recoverMovements = recoverStaleMovementReceipts,
  recoverMovementAudits: recoverMovementAuditsFn = recoverMovementAudits,
  recoverLedgerAudits: recoverLedgerAuditsFn = repairLedgerAudits,
  recoverPoAudits = recoverPoReceiveAudits,
  recoverImportAudits = recoverProductImportAudits,
  recoverMutationAudits = recoverAuditIntents,
  flushOutbox = flushAuditOutbox,
  monitorHealth = monitorAuditHealth,
  dispatchAlerts = dispatchAuditAlert,
}: {
  owner?: string;
  leaseTtlMs?: number;
  reaperTimeoutMs?: number;
  /** One absolute deadline shared by all six audit-repair/outbox stages. */
  auditRepairTimeoutMs?: number;
  /**
   * Bound for the best-effort durable fence write/clear. The lease remains the
   * mutex; a timeout leaves local evidence and never releases a retained lease.
   */
  fenceWriteTimeoutMs?: number;
  /** Bound for lease acquisition/release and the post-pass health/alert calls. */
  waitTimeoutMs?: number;
  recoverTransfers?: typeof recoverStaleTransferOperations;
  recoverClaims?: typeof recoverStalePurchaseOrderClaims;
  recoverMovements?: typeof recoverStaleMovementReceipts;
  recoverMovementAudits?: typeof recoverMovementAudits;
  recoverLedgerAudits?: typeof repairLedgerAudits;
  recoverPoAudits?: typeof recoverPoReceiveAudits;
  recoverImportAudits?: typeof recoverProductImportAudits;
  recoverMutationAudits?: typeof recoverAuditIntents;
  flushOutbox?: typeof flushAuditOutbox;
  monitorHealth?: typeof monitorAuditHealth | null;
  /**
   * Route the snapshot to the configured audit-alert recipients. The default is the real
   * dispatcher; `null` disables it, which the one-shot `recover:integrity` command uses so a
   * manual recovery pass cannot duplicate the serving scheduler's mail. Test processes are
   * already skipped inside the dispatcher.
   */
  dispatchAlerts?: typeof dispatchAuditAlert | null;
} = {}): Promise<IntegrityRecoveryTotals> {
  if (mongoose.connection.readyState !== 1) {
    return {
      transfers: null,
      claims: null,
      movements: null,
      movementAudits: null,
      ledgerAudits: null,
      poAudits: null,
      importAudits: null,
      mutationAudits: null,
      auditOutbox: null,
      auditHealth: null,
      lease: null,
      watchdog: null,
      auditRepair: null,
      skipped: 'not-connected',
    };
  }

  const waitTimeout = Math.max(1, Math.floor(waitTimeoutMs));
  const acquireToken = randomUUID();
  const acquisition = acquireIntegrityRecoveryLease({
    owner,
    ttlMs: leaseTtlMs,
    token: acquireToken,
  });
  let lease: Awaited<typeof acquisition>;
  try {
    lease = await withRecoveryWait(acquisition, waitTimeout, 'lease acquisition');
  } catch (err) {
    if (!(err instanceof RecoveryWaitTimeout)) throw err;
    // A driver call can succeed after its client-side wait expires. The token
    // was generated for this pass, so release only that token: a different
    // owner's live lease is never touched. This is not a retained fence, so the
    // cleanup does not shorten or release a lease retained by another pass.
    void acquisition.then(
      async (lateLease) => {
        if (!lateLease) return;
        try {
          await withRecoveryWait(lateLease.release(), waitTimeout, 'late lease release');
        } catch (releaseErr) {
          console.error(
            `[integrity-recovery] late lease acquisition could not be released within ` +
              `${waitTimeout}ms: ${releaseErr instanceof Error ? releaseErr.message : 'unknown error'}; ` +
              'the lease remains until its normal expiry',
          );
        }
      },
      () => undefined,
    );
    console.error(
      `[integrity-recovery] lease acquisition did not settle within ${waitTimeout}ms; ` +
        'this pass did not start. The lease TTL was not changed.',
    );
    return {
      transfers: null,
      claims: null,
      movements: null,
      movementAudits: null,
      ledgerAudits: null,
      poAudits: null,
      importAudits: null,
      mutationAudits: null,
      auditOutbox: null,
      auditHealth: null,
      lease: { acquired: false },
      watchdog: null,
      auditRepair: null,
      skipped: 'lease-acquire-timeout',
    };
  }
  if (!lease) {
    return {
      transfers: null,
      claims: null,
      movements: null,
      movementAudits: null,
      ledgerAudits: null,
      poAudits: null,
      importAudits: null,
      mutationAudits: null,
      auditOutbox: null,
      auditHealth: null,
      lease: { acquired: false },
      watchdog: null,
      auditRepair: null,
      skipped: 'lease-held',
    };
  }

  const heartbeat = setInterval(() => {
    void lease.renew().then(
      (stillOwner) => {
        if (!stillOwner) {
          console.error('[integrity-recovery] the lease was taken over; the current pass will finish on guarded writes');
        }
      },
      (err: unknown) => {
        console.error(
          `[integrity-recovery] could not renew the lease: ${err instanceof Error ? err.message : 'unknown error'}`,
        );
      },
    );
  }, Math.max(30_000, Math.floor(leaseTtlMs / 3)));
  heartbeat.unref?.();

  let transfers: IntegrityRecoveryTotals['transfers'];
  let claims: IntegrityRecoveryTotals['claims'] = null;
  let movements: IntegrityRecoveryTotals['movements'] = null;
  let movementAudits: IntegrityRecoveryTotals['movementAudits'] = null;
  let ledgerAudits: IntegrityRecoveryTotals['ledgerAudits'] = null;
  let poAudits: IntegrityRecoveryTotals['poAudits'] = null;
  let importAudits: IntegrityRecoveryTotals['importAudits'] = null;
  let mutationAudits: IntegrityRecoveryTotals['mutationAudits'] = null;
  const fenceWriteTimeout = Math.max(1, Math.floor(fenceWriteTimeoutMs));
  const fenceClearBefore = new Date();
  // This pass now owns the lease, so an earlier retained fence has been
  // overtaken by expiry and takeover. Clearing local and durable evidence here
  // keeps health from naming a lease that is no longer blocking recovery. The
  // durable write is fail-soft and bounded: if it fails or times out, token
  // reconciliation reports the record as stale rather than active, and a late
  // delete cannot remove a newer fence written by this pass.
  clearRecoveryFence();
  try {
    await clearPersistedRecoveryFence({
      timeoutMs: fenceWriteTimeout,
      before: fenceClearBefore,
    });
  } catch (err) {
    console.error(
      `[integrity-recovery] could not clear durable recovery-fence evidence within ` +
        `${fenceWriteTimeout}ms: ${err instanceof Error ? err.message : 'unknown error'}`,
    );
  }

  let auditOutbox: IntegrityRecoveryTotals['auditOutbox'] = null;
  let auditHealth: IntegrityRecoveryTotals['auditHealth'] = null;
  let retainLease = false;
  let abandonedOutcome: { name: string; drainMs?: number } | null = null;
  const auditRepairTimeout = Math.max(1, Math.floor(auditRepairTimeoutMs));
  const auditRepairController = new AbortController();
  const auditRepairOutcomes: RecoveryAuditRepairOutcome[] = [];
  let auditRepairAbandoned = false;
  let auditRepairTimedOut = false;
  try {
    const transferRun = await runReaper('transfers', reaperTimeoutMs, (signal, maxTimeMS, deadlineAt) =>
      recoverTransfers({ signal, maxTimeMS, deadlineAt }),
    );
    transfers = transferRun.value;
    const transferWatchdog = { timeoutMs: Math.max(1, Math.floor(reaperTimeoutMs)), outcomes: [transferRun.outcome] };
    if (transferRun.abandoned) {
      retainLease = true;
      abandonedOutcome = transferRun.outcome;
      return {
        transfers,
        claims,
        movements,
        movementAudits,
        ledgerAudits,
        poAudits,
        importAudits,
        mutationAudits,
        auditOutbox,
        auditHealth,
        lease: { acquired: true, owner: lease.owner, expiresAt: lease.expiresAt.toISOString(), retained: true },
        watchdog: transferWatchdog,
        auditRepair: null,
        skipped: 'reaper-abandoned',
      };
    }
    const claimRun = await runReaper('claims', reaperTimeoutMs, (signal, maxTimeMS, deadlineAt) =>
      recoverClaims({ signal, maxTimeMS, deadlineAt }),
    );
    claims = claimRun.value;
    const claimWatchdog = {
      timeoutMs: transferWatchdog.timeoutMs,
      outcomes: [transferRun.outcome, claimRun.outcome],
    };
    if (claimRun.abandoned) {
      retainLease = true;
      abandonedOutcome = claimRun.outcome;
      return {
        transfers,
        claims,
        movements,
        movementAudits,
        ledgerAudits,
        poAudits,
        importAudits,
        mutationAudits,
        auditOutbox,
        auditHealth,
        lease: { acquired: true, owner: lease.owner, expiresAt: lease.expiresAt.toISOString(), retained: true },
        watchdog: claimWatchdog,
        auditRepair: null,
        skipped: 'reaper-abandoned',
      };
    }
    const movementRun = await runReaper('movements', reaperTimeoutMs, (signal, maxTimeMS, deadlineAt) =>
      recoverMovements({ signal, maxTimeMS, deadlineAt }),
    );
    movements = movementRun.value;
    const watchdog = {
      timeoutMs: transferWatchdog.timeoutMs,
      outcomes: [transferRun.outcome, claimRun.outcome, movementRun.outcome],
    };
    if (movementRun.abandoned) {
      retainLease = true;
      abandonedOutcome = movementRun.outcome;
      return {
        transfers,
        claims,
        movements,
        movementAudits,
        ledgerAudits,
        poAudits,
        importAudits,
        mutationAudits,
        auditOutbox,
        auditHealth,
        lease: { acquired: true, owner: lease.owner, expiresAt: lease.expiresAt.toISOString(), retained: true },
        watchdog,
        auditRepair: null,
        skipped: 'reaper-abandoned',
      };
    }
    // All six stages share one absolute deadline and one abort signal. The
    // deadline starts with the audit batch, not with the pass: slow reapers must
    // not consume the repair budget before the first repair stage can start.
    // They run sequentially, so a stage that consumes the budget prevents every
    // later stage from starting; a stage that ignores abort fences the lease.
    const auditRepairDeadlineAt = Date.now() + auditRepairTimeout;
    const auditStages: Array<{
      name: RecoveryAuditRepairName;
      run: (options: { signal: AbortSignal; maxTimeMS: number; deadlineAt: number }) => Promise<unknown>;
    }> = [
      {
        name: 'movement-audits',
        run: (options) => recoverMovementAuditsFn({ limit: 20, ...options }),
      },
      {
        name: 'ledger-audits',
        run: (options) => recoverLedgerAuditsFn({ limit: 20, ...options }),
      },
      {
        name: 'po-receive-audits',
        run: (options) => recoverPoAudits({ limit: 20, ...options }),
      },
      {
        name: 'import-audits',
        run: (options) => recoverImportAudits({ limit: 20, ...options }),
      },
      {
        name: 'mutation-audits',
        run: (options) => recoverMutationAudits({ limit: 50, ...options }),
      },
      {
        name: 'audit-outbox',
        run: (options) => flushOutbox({ limit: 50, ...options }),
      },
    ];

    for (const stage of auditStages) {
      const result = await runAuditRepairStage(
        stage.name,
        auditRepairTimeout,
        auditRepairDeadlineAt,
        auditRepairController,
        (signal, maxTimeMS, stageDeadlineAt) =>
          stage.run({ signal, maxTimeMS, deadlineAt: stageDeadlineAt }),
      );
      auditRepairOutcomes.push(result.outcome);
      if (result.value !== null) {
        switch (stage.name) {
          case 'movement-audits':
            movementAudits = result.value as IntegrityRecoveryTotals['movementAudits'];
            break;
          case 'ledger-audits':
            ledgerAudits = result.value as IntegrityRecoveryTotals['ledgerAudits'];
            break;
          case 'po-receive-audits':
            poAudits = result.value as IntegrityRecoveryTotals['poAudits'];
            break;
          case 'import-audits':
            importAudits = result.value as IntegrityRecoveryTotals['importAudits'];
            break;
          case 'mutation-audits':
            mutationAudits = result.value as IntegrityRecoveryTotals['mutationAudits'];
            break;
          case 'audit-outbox':
            auditOutbox = result.value as IntegrityRecoveryTotals['auditOutbox'];
            break;
        }
      }
      if (result.abandoned) {
        auditRepairAbandoned = true;
        retainLease = true;
        abandonedOutcome = { name: stage.name, drainMs: result.outcome.drainMs };
        break;
      }
      if (result.outcome.status === 'timed_out') {
        auditRepairTimedOut = true;
        console.error(
          `[integrity-recovery] audit repair batch exhausted its ${auditRepairTimeout}ms shared ` +
            `deadline at ${stage.name}; later audit-repair stages will run on the next pass`,
        );
        break;
      }
    }

    if (auditRepairAbandoned || auditRepairTimedOut) {
      return {
        transfers,
        claims,
        movements,
        movementAudits,
        ledgerAudits,
        poAudits,
        importAudits,
        mutationAudits,
        auditOutbox,
        auditHealth,
        lease: auditRepairAbandoned
          ? { acquired: true, owner: lease.owner, expiresAt: lease.expiresAt.toISOString(), retained: true }
          : { acquired: true, owner: lease.owner, expiresAt: lease.expiresAt.toISOString() },
        watchdog,
        auditRepair: { timeoutMs: auditRepairTimeout, outcomes: auditRepairOutcomes },
        skipped: auditRepairAbandoned ? 'audit-repair-abandoned' : 'audit-repair-timeout',
      };
    }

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
    if (transferWork > 0) {
      console.log(
        `[integrity-recovery] transfers scanned=${transfers?.scanned ?? 0} completed=${transfers?.completed ?? 0} compensated=${transfers?.compensated ?? 0} flagged=${transfers?.flagged ?? 0} failed=${transfers?.failed ?? 0}`,
      );
    }
    if (claimWork > 0) {
      console.log(
        `[integrity-recovery] PO claims scanned=${claims?.scanned ?? 0} released=${claims?.released ?? 0} undone=${claims?.undone ?? 0} receipted=${claims?.receipted ?? 0} flagged=${claims?.flagged ?? 0} failed=${claims?.failed ?? 0}`,
      );
    }
    if (movementWork > 0) {
      console.log(
        `[integrity-recovery] movement receipts scanned=${movements?.scanned ?? 0} completed=${movements?.completed ?? 0} flagged=${movements?.flagged ?? 0} blocked=${movements?.blocked ?? 0} failed=${movements?.failed ?? 0}`,
      );
    }
    if ((movementAudits?.enqueued ?? 0) > 0 || (movementAudits?.failed ?? 0) > 0) {
      console.log(
        `[integrity-recovery] movement audits scanned=${movementAudits?.scanned ?? 0} enqueued=${movementAudits?.enqueued ?? 0} delivered=${movementAudits?.delivered ?? 0} failed=${movementAudits?.failed ?? 0}`,
      );
    }
    if (
      (ledgerAudits?.repaired ?? 0) > 0 ||
      (ledgerAudits?.confirmed ?? 0) > 0 ||
      (ledgerAudits?.failed ?? 0) > 0
    ) {
      console.log(
        `[integrity-recovery] ledger audits scanned=${ledgerAudits?.scanned ?? 0} confirmed=${ledgerAudits?.confirmed ?? 0} repaired=${ledgerAudits?.repaired ?? 0} skipped=${ledgerAudits?.skipped ?? 0} failed=${ledgerAudits?.failed ?? 0}`,
      );
    }
    if ((poAudits?.enqueued ?? 0) > 0 || (poAudits?.failed ?? 0) > 0) {
      console.log(
        `[integrity-recovery] PO receive audits scanned=${poAudits?.scanned ?? 0} groups=${poAudits?.groups ?? 0} enqueued=${poAudits?.enqueued ?? 0} delivered=${poAudits?.delivered ?? 0} failed=${poAudits?.failed ?? 0}`,
      );
    }
    if ((importAudits?.enqueued ?? 0) > 0 || (importAudits?.failed ?? 0) > 0) {
      console.log(
        `[integrity-recovery] import audits scanned=${importAudits?.scanned ?? 0} enqueued=${importAudits?.enqueued ?? 0} delivered=${importAudits?.delivered ?? 0} failed=${importAudits?.failed ?? 0}`,
      );
    }
    if ((mutationAudits?.scanned ?? 0) > 0) {
      console.log(
        `[integrity-recovery] mutation audits scanned=${mutationAudits?.scanned ?? 0} delivered=${mutationAudits?.delivered ?? 0} pending=${mutationAudits?.pending ?? 0} failed=${mutationAudits?.failed ?? 0}`,
      );
    }
    if ((auditOutbox?.delivered ?? 0) > 0 || (auditOutbox?.failed ?? 0) > 0) {
      console.log(
        `[integrity-recovery] audit outbox scanned=${auditOutbox?.scanned ?? 0} delivered=${auditOutbox?.delivered ?? 0} failed=${auditOutbox?.failed ?? 0}`,
      );
    }
    recordAuditRepairPass({
      movementAudits,
      ledgerAudits,
      poAudits,
      importAudits,
      auditOutbox,
    });
    if (monitorHealth) {
      try {
        auditHealth = await withRecoveryWait(
          Promise.resolve().then(() => monitorHealth()),
          waitTimeout,
          'audit health check',
        );
      } catch (err) {
        console.error(
          `[integrity-recovery] audit health check failed: ${err instanceof Error ? err.message : 'unknown error'}`,
        );
      }
    }
    // Mail is a notification channel BESIDE the log, never a replacement for it: the
    // dispatcher catches per-recipient transport failures, and this catch keeps an unexpected
    // routing bug from turning a completed health read into a failed recovery pass.
    const healthForAlerts = auditHealth;
    if (healthForAlerts && dispatchAlerts) {
      try {
        await withRecoveryWait(
          Promise.resolve().then(() => dispatchAlerts(healthForAlerts)),
          waitTimeout,
          'audit alert dispatch',
        );
      } catch (err) {
        console.error(
          `[integrity-recovery] audit alert dispatch failed: ${err instanceof Error ? err.message : 'unknown error'}`,
        );
      }
    }
    return {
      transfers,
      claims,
      movements,
      movementAudits,
      ledgerAudits,
      poAudits,
      importAudits,
      mutationAudits,
      auditOutbox,
      auditHealth,
      lease: { acquired: true, owner: lease.owner, expiresAt: lease.expiresAt.toISOString() },
      watchdog,
      auditRepair: { timeoutMs: auditRepairTimeout, outcomes: auditRepairOutcomes },
    };
  } finally {
    clearInterval(heartbeat);
    if (retainLease) {
      const fenceInput = {
        abandonedReaper: abandonedOutcome?.name ?? 'unknown',
        // Recorded after the drain, when the callback has been declared
        // abandoned — not when the reaper started.
        abandonedAt: new Date().toISOString(),
        drainMs: abandonedOutcome?.drainMs ?? 0,
        leaseOwner: lease.owner,
        leaseToken: lease.token,
        leaseExpiresAt: lease.expiresAt.toISOString(),
      };
      const fence = recordRetainedRecoveryFence(fenceInput);
      try {
        await persistRetainedRecoveryFence(fenceInput, {
          timeoutMs: fenceWriteTimeout,
        });
      } catch (err) {
        console.error(
          `[integrity-recovery] could not persist recovery-fence evidence within ` +
            `${fenceWriteTimeout}ms: ${err instanceof Error ? err.message : 'unknown error'}; ` +
            'the lease is still retained and local evidence remains available',
        );
      }
      console.error(
        `[integrity-recovery] FENCED abandonedReaper=${fence.abandonedReaper} ` +
          `drainMs=${fence.drainMs} leaseOwner=${fence.leaseOwner ?? 'unknown'} ` +
          `leaseExpiresAt=${fence.leaseExpiresAt ?? 'unknown'} ` +
          `leaseRemainingMs=${fence.leaseRemainingMs ?? 'unknown'}; ` +
          'no later pass may overlap the abandoned reaper until the lease expires',
      );
    } else {
      try {
        await withRecoveryWait(lease.release(), waitTimeout, 'lease release');
      } catch (err) {
        console.error(
          `[integrity-recovery] could not release the lease within ${waitTimeout}ms: ` +
            `${err instanceof Error ? err.message : 'unknown error'}; ` +
            'the lease remains until its normal expiry, not shortened by this timeout',
        );
      }
    }
  }
}

/**
 * Schedule recovery in a serving process. Timers are unref'd: recovery never
 * keeps a process alive, and a shutdown that closes the database simply makes
 * the next pass a no-op. Passes never overlap, so a slow database cannot stack
 * scans on top of one another.
 */
export function startIntegrityRecovery({
  intervalMs = DEFAULT_INTERVAL_MS,
  initialDelayMs = DEFAULT_INITIAL_DELAY_MS,
  logger = console,
  passOptions = {},
}: {
  intervalMs?: number;
  initialDelayMs?: number;
  logger?: { log: (message: string) => void; error: (message: string) => void };
  /** Test seam: one scheduler owns the same bounds/injections for every pass. */
  passOptions?: Parameters<typeof runIntegrityRecoveryPass>[0];
} = {}): IntegrityRecoveryHandle {
  // State the alert routing once, where an operator is already reading the boot log. It
  // names roles and settings, never an address. A missing owner is an error only when a
  // backup is configured (the alert would still be delivered, but not to the accountable
  // person); an entirely unconfigured integration is the legal log-only state.
  const alertConfig = auditAlertConfig();
  logger.log(auditAlertConfigurationLine(alertConfig));
  for (const problem of alertConfig.problems) {
    logger.error(`[config] warning: ${problem.message}`);
  }

  let running = false;
  let stopped = false;

  const runNow = async (): Promise<IntegrityRecoveryTotals | null> => {
    if (running || stopped) return null;
    running = true;
    try {
      return await runIntegrityRecoveryPass(passOptions);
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
