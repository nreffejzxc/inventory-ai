import mongoose from 'mongoose';

import { AUDIT_ACTIONS, AUDIT_ENTITY_TYPES } from '../constants/audit.ts';
import AuditLog from '../models/auditLog.model.ts';
import AuditOutbox from '../models/auditOutbox.model.ts';
import InventoryTransaction from '../models/inventoryTransaction.model.ts';
import StockMovementOperation from '../models/stockMovementOperation.model.ts';
import { recordAuditOnce } from './audit.service.ts';
import {
  recoveryQueryOptions,
  throwIfRecoveryAborted,
  withRecoveryTimeout,
  type RecoveryQueryOptions,
} from './recoveryWatchdog.ts';

/**
 * Durable audit hand-off for a committed inventory ledger row.
 *
 * WHY THIS EXISTS. `recordMovement` writes the ledger row, then the audit row.
 * The business write is deliberately never rolled back when the audit cannot be
 * written (doing so would invite a retry that applies the movement twice), so a
 * process death, a deadline, or a provider/database failure between those two
 * writes used to leave a committed movement with no stock-in audit forever.
 *
 * THE GUARANTEE. Every ledger row written by `recordMovement` records the
 * moment its audit hand-off became durable in `auditEnqueuedAt`. The repair
 * scan reads rows where that marker is still null, so the marker itself is the
 * durable work queue: if the request dies before it is set, the next scheduled
 * pass finds the committed ledger row and enqueues the missing event. If the
 * request dies after it is set, the outbox row is already durable and the same
 * pass delivers it.
 *
 * EXACTLY ONCE. Two independent unique keys meet here:
 *   - `audit_outbox (businessId, dedupeKey)` makes enqueueing one event
 *     idempotent across concurrent repair passes;
 *   - `audit_logs (businessId, dedupeKey)` makes the audit insert itself
 *     idempotent, including when a retry races a delivery whose response was
 *     lost.
 * Delivery also checks for a pre-existing audit row before inserting, which
 * covers historical rows whose audit predates dedupe keys. Retries never append
 * a second stock-in event.
 */

/** Ledger types `recordMovement` writes. TRANSFER writes its own pair directly. */
const MOVEMENT_AUDIT_ACTION_BY_TYPE = {
  STOCK_IN: AUDIT_ACTIONS.INVENTORY_STOCK_IN,
  STOCK_OUT: AUDIT_ACTIONS.INVENTORY_STOCK_OUT,
  ADJUSTMENT: AUDIT_ACTIONS.INVENTORY_ADJUSTED,
} as const;

type MovementAuditType = keyof typeof MOVEMENT_AUDIT_ACTION_BY_TYPE;

export const MOVEMENT_AUDIT_DEDUPE_PREFIX = 'movement-audit:';
export const AUDIT_OUTBOX_SENDING_STALE_MS = 5 * 60_000;
export const AUDIT_OUTBOX_RETRY_BASE_MS = 30_000;
export const AUDIT_OUTBOX_RETRY_MAX_MS = 60 * 60_000;

const MOVEMENT_AUDIT_TYPES = Object.keys(MOVEMENT_AUDIT_ACTION_BY_TYPE) as MovementAuditType[];

/** The ledger fields the hand-off and repair scan read. */
export type MovementAuditTransaction = {
  _id: unknown;
  businessId: unknown;
  userId?: unknown;
  productId: unknown;
  locationId: unknown;
  type: string;
  quantity: number;
  previousQuantity: number;
  newQuantity: number;
  movementOperationId?: unknown;
  auditEnqueuedAt?: Date | null;
};

export type MovementAuditRepairSummary = {
  scanned: number;
  enqueued: number;
  delivered: number;
  failed: number;
  skipped: number;
  alreadyAudited: number;
};

export type AuditOutboxDeliveryResult = {
  outcome: 'delivered' | 'failed' | 'skipped';
  attempts?: number;
  error?: string;
};

type AuditOutboxRecord = {
  _id: mongoose.Types.ObjectId;
  businessId: mongoose.Types.ObjectId;
  dedupeKey: string;
  action: string;
  entityType: string;
  entityId?: string | null;
  userId?: mongoose.Types.ObjectId | null;
  metadata?: unknown;
  status: string;
  attempts: number;
  failedAt?: Date | null;
};

type AuditOutboxIdRow = { _id: mongoose.Types.ObjectId };
type AuditIdRow = { _id: mongoose.Types.ObjectId };
type LedgerIdRow = { _id: unknown; movementOperationId?: unknown };

type RepairOptions = RecoveryQueryOptions & {
  now?: Date;
  limit?: number;
  businessId?: string;
};

type DeliveryOptions = RecoveryQueryOptions & {
  now?: Date;
};

function isDuplicateKey(err: unknown) {
  return (err as { code?: unknown } | null | undefined)?.code === 11000;
}

function asObjectId(value: unknown): mongoose.Types.ObjectId {
  return new mongoose.Types.ObjectId(String(value));
}

function businessScope(businessId?: string): Record<string, unknown> {
  return businessId ? { businessId: asObjectId(businessId) } : {};
}

/** The deterministic key for one movement's stock-in/out/adjustment audit. */
export function movementAuditDedupeKey(transactionId: unknown): string {
  return `${MOVEMENT_AUDIT_DEDUPE_PREFIX}${String(transactionId)}`;
}

export function movementAuditActionFor(type: string): string | null {
  return type in MOVEMENT_AUDIT_ACTION_BY_TYPE
    ? MOVEMENT_AUDIT_ACTION_BY_TYPE[type as MovementAuditType]
    : null;
}

/** The same metadata the original inline audit recorded, rebuilt from the ledger. */
export function movementAuditMetadata(txn: MovementAuditTransaction) {
  return {
    productId: String(txn.productId),
    locationId: String(txn.locationId),
    inventoryTransactionId: String(txn._id),
    type: txn.type,
    quantity: txn.quantity,
    previousQuantity: txn.previousQuantity,
    newQuantity: txn.newQuantity,
  };
}

/**
 * Enqueue one movement audit, returning the durable outbox row.
 *
 * The upsert is what makes two repairers safe: both may find no row and race to
 * insert, but the unique `(businessId, dedupeKey)` index allows one and the
 * loser reads the winner back. The outbox row is written before its ledger
 * marker, never after, so a crash between the two is recoverable.
 */
export async function enqueueMovementAudit(
  txn: MovementAuditTransaction,
  { now = new Date() }: { now?: Date } = {},
): Promise<AuditOutboxRecord> {
  const action = movementAuditActionFor(txn.type);
  if (!action) {
    throw new Error(`No movement audit action exists for ledger type ${txn.type}`);
  }
  const dedupeKey = movementAuditDedupeKey(txn._id);
  const businessId = asObjectId(txn.businessId);

  try {
    const row = await AuditOutbox.findOneAndUpdate(
      { businessId, dedupeKey },
      {
        $setOnInsert: {
          businessId,
          dedupeKey,
          action,
          entityType: AUDIT_ENTITY_TYPES.INVENTORY_TRANSACTION,
          entityId: String(txn._id),
          ...(txn.userId == null ? {} : { userId: asObjectId(txn.userId) }),
          metadata: movementAuditMetadata(txn),
          status: 'PENDING',
          attempts: 0,
          availableAt: now,
        },
      },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
    ).lean();
    if (!row) throw new Error('The audit outbox row could not be read after enqueueing');
    return row as unknown as AuditOutboxRecord;
  } catch (err) {
    if (!isDuplicateKey(err)) throw err;
    const existing = await AuditOutbox.findOne({ businessId, dedupeKey }).lean();
    if (!existing) throw err;
    return existing as unknown as AuditOutboxRecord;
  }
}

/**
 * Record that this ledger row's audit hand-off is durable. A missing marker is
 * the repair scan's only candidate filter, so it is set only after the outbox
 * row exists (or after an existing audit was observed). The movement receipt,
 * when one owns the row, gets the same marker so audit health does not report a
 * completed receipt whose hand-off actually happened.
 */
export async function markMovementAuditEnqueued(
  transactionId: unknown,
  movementOperationId?: unknown,
  { now = new Date() }: { now?: Date } = {},
): Promise<void> {
  // Write the receipt marker first. If this secondary write fails, the ledger
  // marker is still null and remains the repair queue. The reverse order could
  // set the ledger marker and then fail the receipt marker, leaving audit health
  // with a permanent false "unmarked receipt" alert for a completed hand-off.
  if (movementOperationId != null) {
    await StockMovementOperation.updateOne(
      { _id: movementOperationId, auditEnqueuedAt: null },
      { $set: { auditEnqueuedAt: now } },
    );
  }
  await InventoryTransaction.updateOne(
    { _id: transactionId, auditEnqueuedAt: null },
    { $set: { auditEnqueuedAt: now } },
  );
}

/**
 * Remove the durable hand-off for a movement that was deliberately compensated
 * and whose ledger row has been deleted. Without this, a PENDING or FAILED
 * outbox row keeps retrying a movement that no longer exists and becomes a
 * permanent AUDIT_ENTITY_MISSING alert. The caller already deletes the audit
 * row; this removes only the retry state.
 */
export async function discardMovementAudit(
  businessId: unknown,
  transactionId: unknown,
  { maxTimeMS }: { maxTimeMS?: number } = {},
): Promise<void> {
  await AuditOutbox.deleteOne(
    {
      businessId: asObjectId(businessId),
      dedupeKey: movementAuditDedupeKey(transactionId),
    },
    recoveryQueryOptions({ maxTimeMS }),
  );
}

function errorLabel(err: unknown): string {
  if (typeof err === 'string') return err.slice(0, 200);
  const name = (err as { name?: unknown } | null | undefined)?.name;
  return (typeof name === 'string' && name.trim() ? name : 'Error').slice(0, 200);
}

function retryDelayMs(attempts: number): number {
  const exponent = Math.max(0, Math.min(attempts - 1, 6));
  return Math.min(AUDIT_OUTBOX_RETRY_MAX_MS, AUDIT_OUTBOX_RETRY_BASE_MS * 2 ** exponent);
}

async function failDelivery(
  row: AuditOutboxRecord,
  err: unknown,
  now: Date,
): Promise<AuditOutboxDeliveryResult> {
  const lastError = errorLabel(err);
  const availableAt = new Date(now.getTime() + retryDelayMs(row.attempts));
  try {
    await AuditOutbox.updateOne(
      { _id: row._id, status: 'SENDING' },
      {
        $set: { status: 'FAILED', lastError, availableAt },
        $min: { failedAt: now },
        $unset: { claimedAt: 1 },
      },
    );
  } catch (updateErr) {
    // The row is still SENDING; a later pass reclaims it after the stale window.
    console.error(
      `[movement-audit] could not record delivery failure for ${String(row._id)}: ${
        updateErr instanceof Error ? updateErr.message : 'unknown error'
      }`,
    );
  }
  return { outcome: 'failed', attempts: row.attempts, error: lastError };
}

async function markDelivered(row: AuditOutboxRecord, now: Date): Promise<void> {
  try {
    await AuditOutbox.updateOne(
      { _id: row._id, status: 'SENDING' },
      {
        $set: { status: 'DELIVERED', deliveredAt: now },
        $unset: { claimedAt: 1, failedAt: 1, lastError: 1 },
      },
    );
  } catch (err) {
    // The audit exists; a later delivery sees it and marks the row delivered.
    console.error(
      `[movement-audit] could not mark outbox ${String(row._id)} delivered: ${
        err instanceof Error ? err.message : 'unknown error'
      }`,
    );
  }
}

/**
 * Claim and deliver one durable movement-audit row.
 *
 * A delivery NEVER writes the audit for a ledger row that does not exist. This
 * matters for the tiny crash window before the ledger insert: the outbox row
 * may be durable while the movement is not. The next pass rechecks; a truly
 * absent row becomes visible as `AUDIT_ENTITY_MISSING` rather than fabricating
 * an audit for a movement that never committed.
 */
export async function deliverAuditOutboxRow(
  id: unknown,
  { now = new Date(), signal }: DeliveryOptions = {},
): Promise<AuditOutboxDeliveryResult> {
  // A timed-out recovery pass must not start an audit write after its deadline.
  // Returning a skip is deliberate: the row remains PENDING (or SENDING if a
  // claim raced the abort) and a later pass handles it.
  if (signal?.aborted) return { outcome: 'skipped', error: 'aborted' };
  const staleBefore = new Date(now.getTime() - AUDIT_OUTBOX_SENDING_STALE_MS);
  let row: AuditOutboxRecord | null;
  try {
    row = (await AuditOutbox.findOneAndUpdate(
      {
        _id: id,
        $or: [
          { status: { $in: ['PENDING', 'FAILED'] }, availableAt: { $lte: now } },
          { status: 'SENDING', claimedAt: { $lte: staleBefore } },
        ],
      },
      { $set: { status: 'SENDING', claimedAt: now }, $inc: { attempts: 1 } },
      { returnDocument: 'after' },
    ).lean()) as unknown as AuditOutboxRecord | null;
  } catch (err) {
    return { outcome: 'skipped', error: errorLabel(err) };
  }
  if (!row) return { outcome: 'skipped' };

  try {
    if (signal?.aborted) return { outcome: 'skipped', error: 'aborted' };
    const txn = await InventoryTransaction.findOne({
      _id: row.entityId,
      businessId: row.businessId,
    })
      .select('type')
      .lean<{ type?: string } | null>();
    if (!txn) {
      return await failDelivery(row, 'AUDIT_ENTITY_MISSING', now);
    }
    const expectedAction = txn.type ? movementAuditActionFor(txn.type) : null;
    if (expectedAction == null || expectedAction !== row.action) {
      return await failDelivery(row, 'AUDIT_ACTION_MISMATCH', now);
    }
    if (signal?.aborted) return { outcome: 'skipped', error: 'aborted' };

    // Historical movement audits predate dedupe keys. Finding one here means the
    // event already exists, so the retry marks the hand-off complete instead of
    // appending a second row. The dedupe key remains the race-proof fallback for
    // records created after this path.
    const existing = await AuditLog.findOne({
      businessId: row.businessId,
      $or: [
        { dedupeKey: row.dedupeKey },
        {
          action: row.action,
          entityType: row.entityType,
          entityId: row.entityId,
        },
      ],
    })
      .select('_id')
      .lean<AuditIdRow | null>();
    if (!existing) {
      if (signal?.aborted) return { outcome: 'skipped', error: 'aborted' };
      await recordAuditOnce({
        businessId: row.businessId,
        userId: row.userId ?? null,
        action: row.action,
        entityType: row.entityType,
        entityId: row.entityId,
        metadata: row.metadata,
        dedupeKey: row.dedupeKey,
      });
    }
    if (signal?.aborted) return { outcome: 'skipped', error: 'aborted' };
    await markDelivered(row, now);
    return { outcome: 'delivered', attempts: row.attempts };
  } catch (err) {
    // Do not write a FAILED/retry update after the pass deadline. The row's
    // claim is left for the normal stale-SENDING reclaim instead.
    if (signal?.aborted) return { outcome: 'skipped', error: errorLabel(err) };
    return await failDelivery(row, err, now);
  }
}

/**
 * Deliver every due movement-audit outbox row. A stale SENDING claim is
 * reclaimed: the process that claimed it may have died after its audit write,
 * so the audit pre-check and unique dedupe key make the retry safe.
 */
export async function flushMovementAuditOutbox({
  now = new Date(),
  limit = 50,
  businessId,
  signal,
  maxTimeMS,
}: RepairOptions = {}): Promise<{
  scanned: number;
  delivered: number;
  failed: number;
  skipped: number;
}> {
  throwIfRecoveryAborted(signal);
  const batch = Math.max(0, limit);
  if (batch === 0) return { scanned: 0, delivered: 0, failed: 0, skipped: 0 };
  const staleBefore = new Date(now.getTime() - AUDIT_OUTBOX_SENDING_STALE_MS);
  const query = AuditOutbox.find({
    ...businessScope(businessId),
    dedupeKey: { $regex: `^${MOVEMENT_AUDIT_DEDUPE_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}` },
    $or: [
      { status: { $in: ['PENDING', 'FAILED'] }, availableAt: { $lte: now } },
      { status: 'SENDING', claimedAt: { $lte: staleBefore } },
    ],
  })
    .sort({ availableAt: 1, _id: 1 })
    .limit(batch)
    .select('_id');
  const rows = (await withRecoveryTimeout(query, { maxTimeMS }).lean()) as unknown as AuditOutboxIdRow[];

  let delivered = 0;
  let failed = 0;
  let skipped = 0;
  for (const row of rows) {
    throwIfRecoveryAborted(signal);
    const result = await deliverAuditOutboxRow(row._id, { now, signal });
    if (result.outcome === 'delivered') delivered += 1;
    else if (result.outcome === 'failed') failed += 1;
    else skipped += 1;
  }
  return { scanned: rows.length, delivered, failed, skipped };
}

/**
 * Reconcile every committed ledger row whose audit hand-off is not durable.
 *
 * The scan is bounded but not windowed by age: old rows are selected first and
 * their marker is set after reconciliation, so repeated passes make progress
 * through a backlog instead of rescanning the same prefix. Existing audits are
 * detected and marked without creating an outbox event.
 */
export async function repairCommittedMovementAudits({
  now = new Date(),
  limit = 50,
  businessId,
  signal,
  maxTimeMS,
}: RepairOptions = {}): Promise<MovementAuditRepairSummary> {
  throwIfRecoveryAborted(signal);
  const batch = Math.max(0, limit);
  const summary: MovementAuditRepairSummary = {
    scanned: 0,
    enqueued: 0,
    delivered: 0,
    failed: 0,
    skipped: 0,
    alreadyAudited: 0,
  };
  if (batch === 0) return summary;

  const query = InventoryTransaction.find({
    ...businessScope(businessId),
    type: { $in: MOVEMENT_AUDIT_TYPES },
    auditEnqueuedAt: null,
  })
    .sort({ createdAt: 1, _id: 1 })
    .limit(batch)
    .select(
      'businessId userId productId locationId type quantity previousQuantity newQuantity movementOperationId auditEnqueuedAt',
    );
  const rows = (await withRecoveryTimeout(query, { maxTimeMS }).lean()) as unknown as MovementAuditTransaction[];
  summary.scanned = rows.length;

  for (const txn of rows) {
    throwIfRecoveryAborted(signal);
    try {
      const action = movementAuditActionFor(txn.type);
      if (!action) continue;

      const existing = await AuditLog.findOne({
        businessId: asObjectId(txn.businessId),
        action,
        entityType: AUDIT_ENTITY_TYPES.INVENTORY_TRANSACTION,
        entityId: String(txn._id),
      })
        .select('_id')
        .lean<LedgerIdRow | null>();
      if (existing) {
        await markMovementAuditEnqueued(txn._id, txn.movementOperationId, { now });
        summary.alreadyAudited += 1;
        continue;
      }

      const outbox = await enqueueMovementAudit(txn, { now });
      summary.enqueued += 1;
      await markMovementAuditEnqueued(txn._id, txn.movementOperationId, { now });
      const result = await deliverAuditOutboxRow(outbox._id, { now, signal });
      if (result.outcome === 'delivered') summary.delivered += 1;
      else if (result.outcome === 'failed') summary.failed += 1;
      else summary.skipped += 1;
    } catch (err) {
      summary.failed += 1;
      console.error(
        `[movement-audit] ledger row ${String(txn._id)} could not be reconciled: ${
          err instanceof Error ? err.message : 'unknown error'
        }`,
      );
    }
  }

  try {
    const flushed = await flushMovementAuditOutbox({
      now,
      limit: batch,
      ...(businessId ? { businessId } : {}),
      ...(signal ? { signal } : {}),
      ...(maxTimeMS !== undefined ? { maxTimeMS } : {}),
    });
    summary.delivered += flushed.delivered;
    summary.failed += flushed.failed;
    summary.skipped += flushed.skipped;
  } catch (err) {
    if (signal?.aborted) throw err;
    summary.failed += 1;
    console.error(
      `[movement-audit] outbox flush failed: ${
        err instanceof Error ? err.message : 'unknown error'
      }`,
    );
  }

  return summary;
}
