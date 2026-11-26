/**
 * The deadline a recovery reaper and its individual operations share.
 *
 * `deadlineAt` is absolute, not a fresh timeout per row: a batch that has used
 * 55 of its 60 seconds cannot grant the next row another 60. `maxTimeMS` is the
 * cap the scheduler also hands to Mongo, so a query that reaches the server is
 * cancelled there even if the callback never checks the signal again.
 */
export type RecoveryBudget = {
  signal?: AbortSignal;
  deadlineAt: number;
  maxTimeMS?: number;
};

export class RecoveryBudgetExceeded extends Error {
  readonly code = 'RECOVERY_BUDGET_EXCEEDED';

  constructor(message = 'recovery operation exceeded its deadline') {
    super(message);
    this.name = 'RecoveryBudgetExceeded';
  }
}

export function createRecoveryBudget({
  signal,
  deadlineAt,
  maxTimeMS,
}: {
  signal?: AbortSignal;
  deadlineAt?: number;
  maxTimeMS?: number;
} = {}): RecoveryBudget | undefined {
  if (signal === undefined && deadlineAt === undefined && maxTimeMS === undefined) {
    return undefined;
  }
  const cap =
    maxTimeMS === undefined ? undefined : Math.max(1, Math.floor(maxTimeMS));
  return {
    signal,
    deadlineAt: deadlineAt ?? Date.now() + (cap ?? 60_000),
    maxTimeMS: cap,
  };
}

export function isRecoveryBudgetExceeded(err: unknown): boolean {
  return (
    err instanceof RecoveryBudgetExceeded ||
    (err as { code?: unknown } | null)?.code === 'RECOVERY_BUDGET_EXCEEDED'
  );
}

/**
 * Refuse to start the next observation or write after the pass was told to
 * stop. This is deliberately a throw rather than a silent return: callers that
 * are mid-reconciliation must not mark a row completed, failed or flagged when
 * they did not finish proving it.
 */
export function assertRecoveryBudget(budget?: RecoveryBudget): void {
  if (!budget) return;
  if (budget.signal?.aborted) {
    throw new RecoveryBudgetExceeded('recovery pass was aborted');
  }
  if (Date.now() >= budget.deadlineAt) {
    throw new RecoveryBudgetExceeded('recovery pass reached its deadline');
  }
}

export function isRecoveryBudgetExhausted(budget?: RecoveryBudget): boolean {
  if (!budget) return false;
  return Boolean(budget.signal?.aborted) || Date.now() >= budget.deadlineAt;
}

/**
 * The largest `maxTimeMS` that still fits this pass. Each operation gets the
 * remaining wall clock, never a fresh copy of the reaper's total budget.
 */
export function remainingMaxTimeMS(budget?: RecoveryBudget): number | undefined {
  if (!budget || budget.maxTimeMS === undefined) return undefined;
  const remaining = budget.deadlineAt - Date.now();
  if (remaining <= 0) return 1;
  return Math.max(1, Math.min(budget.maxTimeMS, Math.floor(remaining)));
}
