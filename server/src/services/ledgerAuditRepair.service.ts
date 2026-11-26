import mongoose from 'mongoose';

import { AUDIT_ACTIONS, AUDIT_ENTITY_TYPES } from '../constants/audit.ts';
import AuditLog from '../models/auditLog.model.ts';
import InventoryTransaction from '../models/inventoryTransaction.model.ts';
import { recordAuditOnce } from './audit.service.ts';
import {
  assertRecoveryBudget,
  createRecoveryBudget,
  isRecoveryBudgetExceeded,
  isRecoveryBudgetExhausted,
  remainingMaxTimeMS,
} from './recoveryBudget.service.ts';

type IdLike = string | mongoose.Types.ObjectId;

/**
 * A crashed or failed direct audit must not be retried while its request may
 * still be inserting it. Five minutes is far longer than one request and keeps
 * a late original audit ahead of the repair, so the scan confirms it instead of
 * appending a second row.
 */
export const LEDGER_AUDIT_REPAIR_GRACE_MS = 5 * 60_000;

/** One scan's database work is bounded even when the batch is full. */
export const LEDGER_AUDIT_REPAIR_TIMEOUT_MS = 10_000;

const ACTION_BY_TYPE: Record<string, string> = {
  STOCK_IN: AUDIT_ACTIONS.INVENTORY_STOCK_IN,
  STOCK_OUT: AUDIT_ACTIONS.INVENTORY_STOCK_OUT,
  ADJUSTMENT: AUDIT_ACTIONS.INVENTORY_ADJUSTED,
};

type LedgerRow = {
  _id: mongoose.Types.ObjectId;
  businessId: mongoose.Types.ObjectId;
  userId?: mongoose.Types.ObjectId | null;
  productId: mongoose.Types.ObjectId;
  locationId: mongoose.Types.ObjectId;
  type: string;
  quantity: number;
  previousQuantity: number;
  newQuantity: number;
  auditEnqueuedAt: Date;
};

export type LedgerAuditRepairSummary = {
  scanned: number;
  /** A late-arriving audit already existed and was confirmed on the ledger row. */
  confirmed: number;
  /** No audit existed; the scan inserted it and confirmed the ledger row. */
  repaired: number;
  /** Suppressed/deleted before confirmation, or a row this scan cannot audit. */
  skipped: number;
  failed: number;
};

function oid(value: IdLike): mongoose.Types.ObjectId {
  return value instanceof mongoose.Types.ObjectId
    ? value
    : new mongoose.Types.ObjectId(String(value));
}

function auditMetadata(row: LedgerRow) {
  return {
    productId: String(row.productId),
    locationId: String(row.locationId),
    inventoryTransactionId: String(row._id),
    type: row.type,
    quantity: row.quantity,
    previousQuantity: row.previousQuantity,
    newQuantity: row.newQuantity,
  };
}

/**
 * Confirm the audit against the still-present, non-suppressed ledger row. If the
 * row was suppressed or removed meanwhile, remove the audit just confirmed: a
 * compensated movement must not leave an audit behind, in either arrival order.
 */
async function confirmAndKeep(
  row: LedgerRow,
  auditId: mongoose.Types.ObjectId,
  now: Date,
  maxTimeMS: number,
): Promise<boolean> {
  const confirmed = await InventoryTransaction.findOneAndUpdate(
    {
      _id: row._id,
      businessId: row.businessId,
      auditSuppressed: { $ne: true },
    },
    { $set: { auditRecordedAt: now } },
    { returnDocument: 'after', maxTimeMS },
  ).lean();
  if (confirmed) return true;
  await AuditLog.deleteOne({ _id: auditId, businessId: row.businessId }, { maxTimeMS }).catch(
    () => undefined,
  );
  return false;
}

/**
 * Repair direct ledger audits that never reached a confirmed hand-off.
 *
 * The ledger row is the source of truth. The scan selects only rows whose
 * `auditEnqueuedAt` is old enough to rule out an in-flight request, then:
 *   1. looks for an audit that landed late (unkeyed historical rows included);
 *      if found, it confirms that row instead of inserting a duplicate;
 *   2. otherwise inserts with `ledger:<transactionId>:direct`, the same key the
 *      normal direct path uses, so a concurrent/retried insert is a no-op;
 *   3. confirms against the ledger row and deletes the audit if the row was
 *      suppressed or removed in the meantime.
 *
 * Bounded by `limit`, an age fence and `maxTimeMS`. It never deletes a ledger
 * row and never invents a movement: a missing or suppressed row is skipped.
 */
export async function repairLedgerAudits({
  olderThanMs = LEDGER_AUDIT_REPAIR_GRACE_MS,
  now = new Date(),
  limit = 50,
  businessId,
  maxTimeMS = LEDGER_AUDIT_REPAIR_TIMEOUT_MS,
  signal,
  deadlineAt,
}: {
  olderThanMs?: number;
  now?: Date;
  limit?: number;
  businessId?: IdLike;
  maxTimeMS?: number;
  signal?: AbortSignal;
  deadlineAt?: number;
} = {}): Promise<LedgerAuditRepairSummary> {
  const empty: LedgerAuditRepairSummary = {
    scanned: 0, confirmed: 0, repaired: 0, skipped: 0, failed: 0,
  };
  const budget = createRecoveryBudget({ signal, deadlineAt, maxTimeMS });
  if (isRecoveryBudgetExhausted(budget)) return empty;
  assertRecoveryBudget(budget);
  const cutoff = new Date(now.getTime() - Math.max(0, olderThanMs));
  const filter: Record<string, unknown> = {
    auditEnqueuedAt: { $type: 'date', $lte: cutoff },
    auditRecordedAt: null,
    auditSuppressed: { $ne: true },
  };
  if (businessId) filter.businessId = oid(businessId);

  const rows = await InventoryTransaction.find(filter)
    .sort({ auditEnqueuedAt: 1, _id: 1 })
    .limit(Math.max(0, Math.min(limit, 500)))
    .select(
      '_id businessId userId productId locationId type quantity previousQuantity newQuantity auditEnqueuedAt',
    )
    .maxTimeMS(remainingMaxTimeMS(budget) ?? maxTimeMS)
    .lean<LedgerRow[]>();

  const summary: LedgerAuditRepairSummary = {
    scanned: rows.length,
    confirmed: 0,
    repaired: 0,
    skipped: 0,
    failed: 0,
  };

  for (const row of rows) {
    assertRecoveryBudget(budget);
    const action = ACTION_BY_TYPE[row.type];
    if (!action) {
      summary.skipped += 1;
      continue;
    }
    try {
      const operationMaxTimeMS = remainingMaxTimeMS(budget) ?? maxTimeMS;
      const existing = await AuditLog.findOne({
        businessId: row.businessId,
        entityType: AUDIT_ENTITY_TYPES.INVENTORY_TRANSACTION,
        entityId: String(row._id),
        // A transfer audit names the first leg as its entity. It is a different
        // fact from that leg's own movement audit, so it must never satisfy the
        // direct-ledger repair for the leg.
        action,
      })
        .select('_id')
        .maxTimeMS(operationMaxTimeMS)
        .lean<{ _id: mongoose.Types.ObjectId } | null>();

      let auditId: mongoose.Types.ObjectId;
      if (existing) {
        auditId = existing._id;
      } else {
        const audit = await recordAuditOnce(
          {
            businessId: row.businessId,
            userId: row.userId ?? null,
            action,
            entityType: AUDIT_ENTITY_TYPES.INVENTORY_TRANSACTION,
            entityId: row._id,
            metadata: auditMetadata(row),
            dedupeKey: `ledger:${String(row._id)}:direct`,
          },
          { maxTimeMS: operationMaxTimeMS },
        );
        auditId = audit._id as mongoose.Types.ObjectId;
      }

      if (await confirmAndKeep(row, auditId, now, remainingMaxTimeMS(budget) ?? maxTimeMS)) {
        if (existing) summary.confirmed += 1;
        else summary.repaired += 1;
      } else {
        summary.skipped += 1;
      }
    } catch (err) {
      if (isRecoveryBudgetExceeded(err)) throw err;
      summary.failed += 1;
      console.error(
        `[ledger-audit-repair] txn ${String(row._id)} could not be repaired: ${
          err instanceof Error ? err.message : 'unknown error'
        }`,
      );
    }
  }

  return summary;
}

export default { repairLedgerAudits };
