import mongoose from 'mongoose';

import AuditOutbox from '../models/auditOutbox.model.ts';
import { recordAuditOnce } from './audit.service.ts';
import {
  assertRecoveryBudget,
  createRecoveryBudget,
  isRecoveryBudgetExhausted,
  remainingMaxTimeMS,
} from './recoveryBudget.service.ts';

/** A crashed worker's claim is reclaimable after this window. */
export const AUDIT_OUTBOX_CLAIM_STALE_MS = 60_000;
export const AUDIT_OUTBOX_MAX_BACKOFF_MS = 5 * 60_000;

/**
 * Recovery deadline for one row delivery. A stalled database or audit write
 * must not hold a recovery pass open past this budget; the remaining work is
 * left to the next pass through the normal stale-claim reclaim.
 */
export const AUDIT_OUTBOX_DELIVERY_TIMEOUT_MS = 10_000;

type IdLike = string | mongoose.Types.ObjectId;

export type AuditOutboxEvent = {
  businessId: IdLike;
  userId?: IdLike | null;
  action: string;
  entityType: string;
  entityId?: IdLike | null;
  metadata?: unknown;
  dedupeKey: string;
};

type OutboxRow = {
  _id: mongoose.Types.ObjectId;
  businessId: mongoose.Types.ObjectId;
  dedupeKey: string;
  action: string;
  entityType: string;
  entityId?: string;
  userId?: mongoose.Types.ObjectId;
  metadata?: unknown;
  status: string;
  attempts: number;
  availableAt: Date;
  claimedAt?: Date;
  failedAt?: Date;
};

export type DeliveryResult = 'delivered' | 'failed' | 'pending' | 'missing';
type EnqueuedOutboxRow = Pick<OutboxRow, '_id' | 'status'>;

function oid(value: IdLike): mongoose.Types.ObjectId {
  return value instanceof mongoose.Types.ObjectId
    ? value
    : new mongoose.Types.ObjectId(String(value));
}

function isDuplicateKey(err: unknown): boolean {
  return (err as { code?: unknown } | null | undefined)?.code === 11000;
}

function errorCode(err: unknown): string {
  const name = (err as { name?: unknown } | null | undefined)?.name;
  return typeof name === 'string' && name ? name.slice(0, 200) : 'Error';
}

function backoffFor(attempts: number): number {
  const exponent = Math.min(Math.max(attempts, 1), 8);
  return Math.min(AUDIT_OUTBOX_MAX_BACKOFF_MS, 1_000 * 2 ** exponent);
}

/**
 * Persist one event before attempting delivery. The unique `(businessId,
 * dedupeKey)` index is the arbiter: a concurrent enqueue returns the winner's
 * row instead of creating a second copy. This function never overwrites a
 * DELIVERED row, and a FAILED row remains eligible for the flusher.
 */
export async function enqueueAuditOnce(event: AuditOutboxEvent) {
  const dedupeKey = event.dedupeKey.trim();
  if (!dedupeKey) throw new Error('enqueueAuditOnce requires a non-empty dedupeKey');
  try {
    return await AuditOutbox.create({
      businessId: oid(event.businessId),
      dedupeKey,
      action: event.action,
      entityType: event.entityType,
      entityId: event.entityId == null ? undefined : String(event.entityId),
      userId: event.userId == null ? undefined : oid(event.userId),
      metadata: event.metadata,
      status: 'PENDING',
      attempts: 0,
      availableAt: new Date(),
    });
  } catch (err) {
    if (!isDuplicateKey(err)) throw err;
    const existing = await AuditOutbox.findOne({
      businessId: oid(event.businessId),
      dedupeKey,
    });
    if (!existing) throw err;
    return existing;
  }
}

function claimFilter({
  id,
  businessId,
  dedupeKey,
  now,
  staleSendingMs,
}: {
  id?: IdLike;
  businessId?: IdLike;
  dedupeKey?: string;
  now: Date;
  staleSendingMs: number;
}): Record<string, unknown> {
  const filter: Record<string, unknown> = {
    $or: [
      { status: { $in: ['PENDING', 'FAILED'] }, availableAt: { $lte: now } },
      {
        status: 'SENDING',
        claimedAt: { $lte: new Date(now.getTime() - staleSendingMs) },
      },
    ],
  };
  if (id) filter._id = oid(id);
  if (businessId) filter.businessId = oid(businessId);
  if (dedupeKey) filter.dedupeKey = dedupeKey.trim();
  return filter;
}

async function claimOne(options: {
  id?: IdLike;
  businessId?: IdLike;
  dedupeKey?: string;
  now: Date;
  staleSendingMs: number;
  maxTimeMS?: number;
}): Promise<OutboxRow | null> {
  return AuditOutbox.findOneAndUpdate(
    claimFilter(options),
    { $set: { status: 'SENDING', claimedAt: options.now }, $inc: { attempts: 1 } },
    {
      returnDocument: 'after',
      ...(options.maxTimeMS !== undefined ? { maxTimeMS: options.maxTimeMS } : {}),
    },
  ).lean<OutboxRow>();
}

/** The audit insert, injectable so the deadline can be pinned with a stalled writer. */
type AuditWriter = typeof recordAuditOnce;

type DeliveryBudget = {
  /** Aborted at the deadline so a step between writes starts no further work. */
  signal: AbortSignal;
  /** Server-side cap for every Mongo query and status write in this delivery. */
  maxTimeMS: number;
};

class AuditDeliveryDeadlineExceeded extends Error {
  readonly budgetMs: number;

  constructor(budgetMs: number) {
    super(`audit outbox delivery exceeded ${budgetMs}ms`);
    this.name = 'AuditDeliveryDeadlineExceeded';
    this.budgetMs = budgetMs;
  }
}

/**
 * Run one row delivery under a wall-clock deadline. The deadline is the
 * guarantee: Mongo's `maxTimeMS` cancels a query that reaches the server, but a
 * connection that never answers would otherwise hold the recovery pass — and
 * its lease — open forever. A timeout aborts the budget and returns without
 * writing FAILED; the row keeps its SENDING claim for the stale reclaim.
 */
async function runWithinDeliveryDeadline<T>(
  run: (budget: DeliveryBudget) => Promise<T>,
  timeoutMs: number,
): Promise<{ timedOut: false; value: T } | { timedOut: true }> {
  const budgetMs = Math.max(1, Math.floor(timeoutMs));
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const value = await Promise.race([
      Promise.resolve().then(() =>
        run({ signal: controller.signal, maxTimeMS: budgetMs }),
      ),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new AuditDeliveryDeadlineExceeded(budgetMs)),
          budgetMs,
        );
        timer.unref?.();
      }),
    ]);
    return { timedOut: false, value };
  } catch (err) {
    if (err instanceof AuditDeliveryDeadlineExceeded) {
      controller.abort(err);
      return { timedOut: true };
    }
    throw err;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Deliver one claimed row. `recordAuditOnce` makes the audit insert itself
 * idempotent, so a crash after the AuditLog write but before this status update
 * is harmless: the reclaim repeats the insert as a no-op and then stores
 * DELIVERED. Only the error class is retained; upstream messages can contain
 * connection strings or customer data.
 *
 * The audit insert carries the budget too: `recordAuditOnce` forwards
 * `maxTimeMS` to a direct collection insert because Mongoose's save path drops
 * the option. A late or timed-out insert is harmless because the dedupe key
 * makes the retry a no-op. Every read and write here carries the budget.
 */
async function deliverAuditOutboxRow(
  row: OutboxRow,
  now: Date,
  { signal, maxTimeMS, writeAudit }: DeliveryBudget & { writeAudit: AuditWriter },
): Promise<DeliveryResult> {
  if (signal.aborted) return 'pending';
  try {
    await writeAudit(
      {
        businessId: row.businessId,
        userId: row.userId ?? null,
        action: row.action,
        entityType: row.entityType,
        entityId: row.entityId,
        metadata: row.metadata,
        dedupeKey: row.dedupeKey,
      },
      { maxTimeMS },
    );
    // A delivery the deadline interrupted must not record success it did not
    // observe; the claim is left for the next reclaim to finish.
    if (signal.aborted) return 'pending';
    await AuditOutbox.updateOne(
      { _id: row._id, status: 'SENDING' },
      {
        $set: { status: 'DELIVERED', deliveredAt: now },
        $unset: { lastError: 1, failedAt: 1 },
      },
      { maxTimeMS },
    );
    return 'delivered';
  } catch (err) {
    if (signal.aborted) return 'pending';
    const availableAt = new Date(Date.now() + backoffFor(row.attempts));
    await AuditOutbox.updateOne(
      { _id: row._id, status: 'SENDING' },
      {
        $set: {
          status: 'FAILED',
          // Preserve the first failure in this streak. The claim carries it forward from a
          // previous FAILED attempt; only a delivered row clears it.
          failedAt: row.failedAt ?? now,
          lastError: errorCode(err),
          availableAt,
        },
      },
      { maxTimeMS },
    ).catch(() => undefined);
    console.error(`[audit-outbox] ${row.action} could not be delivered (${errorCode(err)})`);
    return 'failed';
  }
}

/**
 * Attempt one event by its natural key. Used by the operation that just wrote
 * the business row; the caller has already enqueued it, so this only claims and
 * delivers. A missing or currently-claimed row is not an error: the flusher
 * owns it. The claim and the delivery share one deadline, so a wedged database
 * costs one budget rather than one per operation.
 */
export async function deliverAuditOutbox({
  id,
  businessId,
  dedupeKey,
  now = new Date(),
  staleSendingMs = AUDIT_OUTBOX_CLAIM_STALE_MS,
  timeoutMs = AUDIT_OUTBOX_DELIVERY_TIMEOUT_MS,
  writeAudit = recordAuditOnce,
}: {
  id?: IdLike;
  businessId?: IdLike;
  dedupeKey?: string;
  now?: Date;
  staleSendingMs?: number;
  timeoutMs?: number;
  writeAudit?: AuditWriter;
} = {}): Promise<DeliveryResult> {
  if (!id && !dedupeKey) throw new Error('deliverAuditOutbox requires an id or dedupeKey');
  const outcome = await runWithinDeliveryDeadline(async ({ signal, maxTimeMS }) => {
    const claimed = await claimOne({
      id,
      businessId,
      dedupeKey,
      now,
      staleSendingMs,
      maxTimeMS,
    });
    if (claimed) {
      return deliverAuditOutboxRow(claimed, now, { signal, maxTimeMS, writeAudit });
    }

    const existing = await AuditOutbox.findOne({
      ...(id ? { _id: oid(id) } : {}),
      ...(businessId ? { businessId: oid(businessId) } : {}),
      ...(dedupeKey ? { dedupeKey: dedupeKey.trim() } : {}),
    })
      .select('status')
      .maxTimeMS(maxTimeMS)
      .lean<{ status?: string }>();
    if (!existing) return 'missing';
    return existing.status === 'DELIVERED' ? 'delivered' : 'pending';
  }, timeoutMs);
  return outcome.timedOut ? 'pending' : outcome.value;
}

/**
 * Enqueue, run an optional post-enqueue marker, then try delivery once. The
 * marker runs only after the outbox row is durable, which is the ordering every
 * producer's repair fence depends on. A marker failure is thrown: the row is
 * already durable, so the caller reports the hand-off as failed and recovery
 * marks the receipt on its next pass.
 */
export async function enqueueAndDeliverAudit(
  event: AuditOutboxEvent,
  options: {
    staleSendingMs?: number;
    timeoutMs?: number;
    onEnqueued?: (row: EnqueuedOutboxRow) => Promise<void>;
  } = {},
): Promise<DeliveryResult> {
  const row = await enqueueAuditOnce(event);
  if (options.onEnqueued) await options.onEnqueued(row);
  if (row.status === 'DELIVERED') return 'delivered';
  // The row's availableAt is written during enqueue, after any caller-supplied
  // clock was captured. Attempt it on the current clock so a just-created row is
  // eligible immediately.
  return deliverAuditOutbox({
    id: row._id,
    businessId: event.businessId,
    dedupeKey: event.dedupeKey,
    now: new Date(),
    staleSendingMs: options.staleSendingMs,
    timeoutMs: options.timeoutMs,
  });
}

/**
 * Retry due work, including rows whose last attempt failed and claims left by a
 * crashed process. Bounded by `limit`; every row is claimed atomically so two
 * serving instances cannot deliver the same event concurrently.
 */
export async function flushAuditOutbox({
  limit = 50,
  businessId,
  now = new Date(),
  staleSendingMs = AUDIT_OUTBOX_CLAIM_STALE_MS,
  timeoutMs = AUDIT_OUTBOX_DELIVERY_TIMEOUT_MS,
  signal,
  deadlineAt,
  maxTimeMS,
}: {
  limit?: number;
  businessId?: IdLike;
  now?: Date;
  staleSendingMs?: number;
  /** Per-row recovery budget; a timed-out row is retried by a later pass. */
  timeoutMs?: number;
  signal?: AbortSignal;
  deadlineAt?: number;
  maxTimeMS?: number;
} = {}): Promise<{ scanned: number; delivered: number; failed: number }> {
  const budget = createRecoveryBudget({ signal, deadlineAt, maxTimeMS: maxTimeMS ?? timeoutMs });
  if (!budget || isRecoveryBudgetExhausted(budget)) return { scanned: 0, delivered: 0, failed: 0 };
  assertRecoveryBudget(budget);
  const query = AuditOutbox.find(
    claimFilter({ businessId, now, staleSendingMs }),
  )
    .sort({ availableAt: 1, _id: 1 })
    .limit(Math.max(0, limit))
    .select('_id');
  const queryBudget = remainingMaxTimeMS(budget);
  if (queryBudget !== undefined) query.maxTimeMS(queryBudget);
  const candidates = await query.lean<Array<{ _id: mongoose.Types.ObjectId }>>();

  let delivered = 0;
  let failed = 0;
  for (const candidate of candidates) {
    assertRecoveryBudget(budget);
    const remainingMs = Math.max(1, budget.deadlineAt - Date.now());
    const outcome = await runWithinDeliveryDeadline(async ({ signal, maxTimeMS }) => {
      const claimed = await claimOne({
        id: candidate._id,
        businessId,
        now,
        staleSendingMs,
        maxTimeMS,
      });
      if (!claimed) return null;
      return deliverAuditOutboxRow(claimed, now, {
        signal,
        maxTimeMS,
        writeAudit: recordAuditOnce,
      });
    }, Math.min(timeoutMs, remainingMs));
    // A timed-out or still-pending row is retried on the next pass; counting it
    // as failed keeps the pass summary honest without writing a status the pass
    // did not observe.
    if (outcome.timedOut) {
      failed += 1;
      continue;
    }
    if (outcome.value === 'delivered') delivered += 1;
    else if (outcome.value === 'failed') failed += 1;
  }
  return { scanned: candidates.length, delivered, failed };
}
