/**
 * Recovery-fence evidence: why a retained recovery lease is fencing later work.
 *
 * The lease itself is the durable mutex in `integrity_recovery_leases`; this
 * service never releases or extends it. Process-local evidence is kept so a
 * serving process can report an abandonment immediately. The same evidence is
 * also written to the `integrity_recovery_fences` singleton, which is what makes
 * it visible after a restart and from another serving instance.
 *
 * The durable record is reconciled with the CURRENT lease before it is trusted:
 * an active record is `fenced` only while the lease token and owner still match.
 * If a later owner has taken over, the record is `stale` (never misleadingly
 * `clear`, and never misleadingly `fenced`). If its copied expiry has passed it
 * is `expired`, unless the same lease is still current and was renewed past that
 * copy; a later successful pass clears the record after acquisition.
 */

import IntegrityRecoveryLease from '../models/integrityRecoveryLease.model.ts';
import RecoveryFence from '../models/recoveryFence.model.ts';

export const RECOVERY_FENCE_ID = 'integrity-recovery';

export type RecoveryFenceState = 'clear' | 'fenced' | 'expired' | 'stale';

export type RecoveryFenceRecord = {
  abandonedReaper: string;
  abandonedAt: string;
  drainMs: number;
  leaseOwner: string;
  /** The lease token that was retained. Required for durable reconciliation. */
  leaseToken?: string | null;
  leaseExpiresAt: string;
};

export type RecoveryFenceSnapshot = {
  state: RecoveryFenceState;
  /** True while the retained lease still prevents a later pass from starting. */
  active: boolean;
  abandonedReaper: string | null;
  abandonedAt: string | null;
  drainMs: number | null;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  /** Milliseconds until expiry, or null when clear/expired/stale. Never negative. */
  leaseRemainingMs: number | null;
};

type LocalFenceRecord = RecoveryFenceRecord & { leaseToken: string | null };

let fence: LocalFenceRecord | null = null;

/**
 * A fence write is best-effort evidence, never the lease itself. Bound both the
 * client wait and the server-side operation so a wedged driver call cannot keep
 * a recovery pass (and the scheduler's `running` flag) alive indefinitely.
 */
export const DEFAULT_RECOVERY_FENCE_WRITE_TIMEOUT_MS = 2_000;

export class RecoveryFenceWriteTimeoutError extends Error {
  constructor(operation: string, timeoutMs: number) {
    super(`recovery fence ${operation} exceeded ${timeoutMs}ms`);
    this.name = 'RecoveryFenceWriteTimeoutError';
  }
}

type FenceWriteOptions = { timeoutMs?: number };

type FenceClearOptions = FenceWriteOptions & { before?: Date };

/**
 * Bound the wait for one evidence write. `maxTimeMS` is passed to MongoDB as a
 * server-side cap; the race is still required because a driver call can hang
 * after it has been handed to the server and cannot be cancelled by the caller.
 * The operation's rejection is consumed by `settled`, so a late failure cannot
 * become an unhandled rejection after the deadline wins.
 */
async function withFenceWriteDeadline<T>(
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
      new Promise<{ ok: false; error: RecoveryFenceWriteTimeoutError }>((resolve) => {
        timer = setTimeout(
          () => resolve({
            ok: false,
            error: new RecoveryFenceWriteTimeoutError(operationName, budget),
          }),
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

const CLEAR_SNAPSHOT: RecoveryFenceSnapshot = {
  state: 'clear',
  active: false,
  abandonedReaper: null,
  abandonedAt: null,
  drainMs: null,
  leaseOwner: null,
  leaseExpiresAt: null,
  leaseRemainingMs: null,
};

function snapshotFromRecord(record: LocalFenceRecord, now: Date): RecoveryFenceSnapshot {
  const expiresAt = new Date(record.leaseExpiresAt);
  const remainingMs = expiresAt.getTime() - now.getTime();
  const active = Number.isFinite(remainingMs) && remainingMs > 0;
  return {
    state: active ? 'fenced' : 'expired',
    active,
    abandonedReaper: record.abandonedReaper,
    abandonedAt: record.abandonedAt,
    drainMs: record.drainMs,
    leaseOwner: record.leaseOwner,
    leaseExpiresAt: record.leaseExpiresAt,
    leaseRemainingMs: active ? Math.max(0, remainingMs) : null,
  };
}

function staleSnapshot(record: LocalFenceRecord): RecoveryFenceSnapshot {
  return {
    state: 'stale',
    active: false,
    abandonedReaper: record.abandonedReaper,
    abandonedAt: record.abandonedAt,
    drainMs: record.drainMs,
    leaseOwner: record.leaseOwner,
    leaseExpiresAt: record.leaseExpiresAt,
    leaseRemainingMs: null,
  };
}

/** Record process-local evidence immediately. Never writes to MongoDB. */
export function recordRetainedRecoveryFence(input: RecoveryFenceRecord): RecoveryFenceSnapshot {
  fence = { ...input, leaseToken: input.leaseToken ?? null };
  return recoveryFenceSnapshot();
}

/** Clear process-local evidence. The durable record is cleared separately. */
export function clearRecoveryFence(): RecoveryFenceSnapshot {
  fence = null;
  return recoveryFenceSnapshot();
}

export function recoveryFenceSnapshot({
  now = new Date(),
}: {
  now?: Date;
} = {}): RecoveryFenceSnapshot {
  if (!fence) return { ...CLEAR_SNAPSHOT };
  return snapshotFromRecord(fence, now);
}

/**
 * Persist the evidence, then return the process-local snapshot. The write is a
 * bounded, monotonic upsert on the singleton id; a failure or timeout is thrown
 * to the caller, which may keep the local evidence and log the durability
 * failure without releasing the lease. An older delayed write cannot replace
 * newer evidence because the filter rejects a later `abandonedAt`.
 */
export async function persistRetainedRecoveryFence(
  input: RecoveryFenceRecord,
  { timeoutMs = DEFAULT_RECOVERY_FENCE_WRITE_TIMEOUT_MS }: FenceWriteOptions = {},
): Promise<RecoveryFenceSnapshot> {
  const local = recordRetainedRecoveryFence(input);
  const abandonedAt = new Date(input.abandonedAt);
  const leaseExpiresAt = new Date(input.leaseExpiresAt);
  if (
    Number.isNaN(abandonedAt.getTime()) ||
    Number.isNaN(leaseExpiresAt.getTime())
  ) {
    throw new Error('recovery fence evidence has an invalid timestamp');
  }
  const budget = Math.max(1, Math.floor(timeoutMs));
  // Never let an older, delayed write replace newer evidence. With a bounded
  // wait the caller may return while this write is still outstanding; if a later
  // pass has already written a newer fence, the upsert collides on `_id` and is
  // reported as a failed persistence instead of moving the evidence backwards.
  await withFenceWriteDeadline(
    RecoveryFence.updateOne(
      {
        _id: RECOVERY_FENCE_ID,
        $or: [
          { abandonedAt: { $lte: abandonedAt } },
          { abandonedAt: { $exists: false } },
        ],
      },
      {
        $set: {
          abandonedReaper: input.abandonedReaper.slice(0, 200),
          abandonedAt,
          drainMs: Math.max(0, Math.floor(input.drainMs)),
          leaseOwner: input.leaseOwner.slice(0, 200),
          // A caller that cannot supply a token gets a value that can never match
          // an actual lease; the durable record is then stale rather than falsely active.
          leaseToken: input.leaseToken ?? 'unknown',
          leaseExpiresAt,
        },
      },
      { upsert: true, maxTimeMS: budget },
    ),
    budget,
    'persistence',
  );
  return local;
}

/**
 * Read durable evidence and reconcile it with the current lease. Returns null
 * when no evidence has ever been written (not the same as a cleared fence).
 */
export async function readPersistedRecoveryFence({
  now = new Date(),
}: {
  now?: Date;
} = {}): Promise<RecoveryFenceSnapshot | null> {
  const document = await RecoveryFence.findById(RECOVERY_FENCE_ID).lean();
  if (!document) return null;

  const record: LocalFenceRecord = {
    abandonedReaper: document.abandonedReaper,
    abandonedAt: document.abandonedAt.toISOString(),
    drainMs: document.drainMs,
    leaseOwner: document.leaseOwner,
    leaseToken: document.leaseToken,
    leaseExpiresAt: document.leaseExpiresAt.toISOString(),
  };
  const snapshot = snapshotFromRecord(record, now);
  const lease = await IntegrityRecoveryLease.findById(RECOVERY_FENCE_ID).lean();
  // Evidence outlives the process that wrote it. It is allowed to describe an
  // active pause only while the SAME lease is still current; otherwise a later
  // owner has taken over and this is historical evidence.
  if (
    !lease ||
    !record.leaseToken ||
    lease.token !== record.leaseToken ||
    lease.owner !== record.leaseOwner
  ) {
    return snapshot.active ? staleSnapshot(record) : snapshot;
  }
  // The lease is the mutex, so its CURRENT expiry decides whether work is still
  // fenced. Evidence expiry is only a copy taken when the stage was abandoned;
  // a renewal after that copy must not make an active lease look expired.
  return snapshotFromRecord(
    { ...record, leaseExpiresAt: lease.expiresAt.toISOString() },
    now,
  );
}

/**
 * Remove durable evidence. Used after a later pass acquires the lease.
 *
 * `before` makes the delete conditional on the evidence having existed when the
 * pass started. A clear whose client-side wait timed out may still reach MongoDB
 * later; without this fence it could delete a fresh record written by the same
 * pass after an abandoned audit stage.
 */
export async function clearPersistedRecoveryFence({
  timeoutMs = DEFAULT_RECOVERY_FENCE_WRITE_TIMEOUT_MS,
  before,
}: FenceClearOptions = {}): Promise<void> {
  const budget = Math.max(1, Math.floor(timeoutMs));
  const filter: Record<string, unknown> = { _id: RECOVERY_FENCE_ID };
  if (before !== undefined) filter.abandonedAt = { $lte: before };
  await withFenceWriteDeadline(
    RecoveryFence.deleteOne(filter, { maxTimeMS: budget }),
    budget,
    'clearing',
  );
}

/** Test seam: a suite can start without another test's retained fence. */
export function resetRecoveryFence(): void {
  fence = null;
}

/** Test seam for durable evidence; production clears it through a pass. */
export async function resetPersistedRecoveryFence(): Promise<void> {
  await RecoveryFence.deleteOne({ _id: RECOVERY_FENCE_ID });
}

export default {
  clearPersistedRecoveryFence,
  clearRecoveryFence,
  persistRetainedRecoveryFence,
  readPersistedRecoveryFence,
  recordRetainedRecoveryFence,
  recoveryFenceSnapshot,
  resetPersistedRecoveryFence,
  resetRecoveryFence,
};