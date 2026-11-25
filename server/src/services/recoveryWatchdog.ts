/**
 * Deadlines for one integrity-recovery pass.
 *
 * WHY THIS EXISTS. The three reapers are independently caught, so a rejection in
 * one never stops the others — but a promise that never settles is not a
 * rejection. Before this module a hung transfer, PO-claim or movement-receipt
 * scan held the pass (and its Mongo lease) open indefinitely: the five-minute
 * scheduler never started another pass because the single-flight guard was still
 * set, and the lease heartbeat kept renewing, so "lease held" looked healthy
 * forever while no recovery happened. Lease acquisition is bounded by the same
 * pass budget, so a hung lease query cannot pin the pass either.
 *
 * WHAT A DEADLINE CAN AND CANNOT DO. A Mongo query has no client-side cancel
 * here, so a timed-out step is ABANDONED, not stopped: it may still finish later
 * and perform its guarded, idempotent writes. That is why a pass with a timed-out
 * job leaves its lease to expire instead of releasing it early — a second pass
 * must not overlap a query that is still in flight. The deadline bounds how long
 * the pass waits and lets the remaining jobs run; it does not make an abandoned
 * job harmless, which is why the reapers' own guards remain the correctness
 * boundary.
 */

export const DEFAULT_RECOVERY_JOB_TIMEOUT_MS = 60_000;
export const DEFAULT_RECOVERY_PASS_TIMEOUT_MS = 240_000;

export type RecoveryLogger = {
  log: (message: string) => void;
  error: (message: string) => void;
};

export type RecoveryPassDeadline = {
  readonly expired: boolean;
  /** Milliseconds left before the pass budget is exhausted; never negative. */
  remainingMs: () => number;
  dispose: () => void;
};

export type RecoveryJobOutcome = 'ok' | 'timeout' | 'error' | 'deadline';

export type RecoveryJobResult<T> = {
  outcome: RecoveryJobOutcome;
  value: T | null;
  /** Present only when `outcome` is `error`; lets a caller rethrow the original failure. */
  error?: unknown;
  /** The effective deadline for a `timeout`, after the pass budget cap. */
  budgetMs?: number;
};

class RecoveryJobTimeout extends Error {
  readonly budgetMs: number;

  constructor(budgetMs: number) {
    super(`recovery job exceeded ${budgetMs}ms`);
    this.name = 'RecoveryJobTimeout';
    this.budgetMs = budgetMs;
  }
}

/**
 * Start the pass-level budget. The timer is unref'd, like every other recovery
 * timer, so it never keeps the process alive. `onExpire` runs at most once and
 * its failure cannot take down the pass.
 */
export function startRecoveryPassWatchdog({
  timeoutMs = DEFAULT_RECOVERY_PASS_TIMEOUT_MS,
  onExpire,
  now = Date.now,
}: {
  timeoutMs?: number;
  onExpire?: (elapsedMs: number) => void;
  now?: () => number;
} = {}): RecoveryPassDeadline {
  const budgetMs = Math.max(1, Math.floor(timeoutMs));
  const startedAt = now();
  let expired = false;
  let disposed = false;

  const timer = setTimeout(() => {
    if (disposed || expired) return;
    expired = true;
    try {
      onExpire?.(Math.max(0, now() - startedAt));
    } catch {
      // A watchdog that throws would be the failure it exists to report.
    }
  }, budgetMs);
  timer.unref?.();

  return {
    get expired() {
      return expired;
    },
    remainingMs: () => (expired ? 0 : Math.max(0, budgetMs - (now() - startedAt))),
    dispose: () => {
      disposed = true;
      clearTimeout(timer);
    },
  };
}

/**
 * Run one step under a deadline, capped by the remaining pass budget. It never
 * rejects: a timeout returns `timeout`, a rejection returns `error` with the
 * original error attached, and an exhausted pass budget returns `deadline`
 * without starting the step at all.
 *
 * Logging is deliberately left to the caller: a job timeout means "continue
 * without it", while a lease-acquisition timeout means "this pass did nothing".
 */
export async function runRecoveryStep<T>({
  run,
  timeoutMs = DEFAULT_RECOVERY_JOB_TIMEOUT_MS,
  deadline = null,
}: {
  run: () => Promise<T>;
  timeoutMs?: number;
  deadline?: RecoveryPassDeadline | null;
}): Promise<RecoveryJobResult<T>> {
  const remaining = deadline
    ? deadline.remainingMs()
    : Math.max(1, Math.floor(timeoutMs));

  if (remaining <= 0) {
    return { outcome: 'deadline', value: null };
  }

  const budgetMs = Math.max(1, Math.floor(Math.min(timeoutMs, remaining)));
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const value = await Promise.race([
      Promise.resolve().then(run),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new RecoveryJobTimeout(budgetMs)), budgetMs);
        timer.unref?.();
      }),
    ]);
    return { outcome: 'ok', value };
  } catch (err) {
    if (err instanceof RecoveryJobTimeout) {
      return { outcome: 'timeout', value: null, budgetMs: err.budgetMs };
    }
    return { outcome: 'error', value: null, error: err };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Run one reaper under a deadline and log its outcome. A timeout is one bounded
 * line and does not reject; a rejection is contained as `error`.
 */
export async function runRecoveryJob<T>({
  label,
  run,
  timeoutMs = DEFAULT_RECOVERY_JOB_TIMEOUT_MS,
  deadline = null,
  logger = console,
}: {
  label: string;
  run: () => Promise<T>;
  timeoutMs?: number;
  deadline?: RecoveryPassDeadline | null;
  logger?: RecoveryLogger;
}): Promise<RecoveryJobResult<T>> {
  const result = await runRecoveryStep({ run, timeoutMs, deadline });

  if (result.outcome === 'timeout') {
    logger.error(
      `[integrity-recovery] ${label} pass exceeded its ${result.budgetMs}ms deadline; ` +
        'the pass continues without it.',
    );
  } else if (result.outcome === 'error') {
    logger.error(
      `[integrity-recovery] ${label} pass failed: ${
        result.error instanceof Error ? result.error.message : 'unknown error'
      }`,
    );
  } else if (result.outcome === 'deadline') {
    logger.error(
      `[integrity-recovery] ${label} pass skipped: the pass budget is exhausted.`,
    );
  }

  return result;
}

/**
 * A timed-out job may still be running, so the lease must be left to expire
 * rather than released into another pass. A failed job did finish, so its lease
 * is released normally.
 */
export function recoveryLeaseDisposition(
  outcomes: readonly RecoveryJobOutcome[],
): 'release' | 'expire' {
  return outcomes.some((outcome) => outcome === 'timeout' || outcome === 'deadline')
    ? 'expire'
    : 'release';
}

export default {
  DEFAULT_RECOVERY_JOB_TIMEOUT_MS,
  DEFAULT_RECOVERY_PASS_TIMEOUT_MS,
  recoveryLeaseDisposition,
  runRecoveryJob,
  runRecoveryStep,
  startRecoveryPassWatchdog,
};
