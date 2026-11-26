import mongoose from 'mongoose';

import PurchaseOrder from '../models/purchaseOrder.model.ts';
import Inventory from '../models/inventory.model.ts';
import InventoryTransaction from '../models/inventoryTransaction.model.ts';
import { AUDIT_ACTIONS, AUDIT_ENTITY_TYPES } from '../constants/audit.ts';
import { monitorAuditFailure } from './auditFailure.service.ts';
import { createAuditIntent, deliverAuditIntent } from './auditIntent.service.ts';
import type { AuditIntent } from '../models/auditIntent.schema.ts';
import { suppressMovementAudit } from './inventory.service.ts';
import { releaseClaim } from './purchase-orders.service.ts';
import {
  assertRecoveryBudget,
  createRecoveryBudget,
  isRecoveryBudgetExceeded,
  isRecoveryBudgetExhausted,
  remainingMaxTimeMS,
  type RecoveryBudget,
} from './recoveryBudget.service.ts';

const { ObjectId } = mongoose.Types;

/**
 * A claim older than this is abandoned. It is deliberately longer than any
 * normal receive request: a live request holds its claim only across two
 * database writes, while a crashed one is never coming back.
 */
export const PO_CLAIM_RECOVERY_AFTER_MS = 10 * 60_000;

type Claim = {
  _id?: mongoose.Types.ObjectId;
  productId?: mongoose.Types.ObjectId;
  quantity?: unknown;
  phase?: unknown;
  inventoryTransactionId?: mongoose.Types.ObjectId;
  createdAt?: unknown;
};

type PoRow = {
  _id: mongoose.Types.ObjectId;
  businessId: mongoose.Types.ObjectId;
  number?: string;
  claims?: Claim[];
  receipts?: Array<{ lines?: Array<{ inventoryTransactionId?: mongoose.Types.ObjectId }> }>;
};

type TxnRow = {
  _id: mongoose.Types.ObjectId;
  businessId: mongoose.Types.ObjectId;
  productId: mongoose.Types.ObjectId;
  locationId: mongoose.Types.ObjectId;
  quantity: number;
  previousQuantity: number;
  newQuantity: number;
  userId: mongoose.Types.ObjectId;
};

export type ClaimRecoverySummary = {
  scanned: number;
  released: number;
  undone: number;
  receipted: number;
  flagged: number;
  failed: number;
};

function asObjectId(value: unknown): mongoose.Types.ObjectId | null {
  if (value == null || !ObjectId.isValid(String(value))) return null;
  return new ObjectId(String(value));
}

function bounded<T extends { maxTimeMS(ms: number): T }>(query: T, budget?: RecoveryBudget): T {
  const maxTimeMS = remainingMaxTimeMS(budget);
  return maxTimeMS === undefined ? query : query.maxTimeMS(maxTimeMS);
}

function boundedOptions(budget?: RecoveryBudget): { maxTimeMS?: number } {
  const maxTimeMS = remainingMaxTimeMS(budget);
  return maxTimeMS === undefined ? {} : { maxTimeMS };
}

function claimRecoveryIntent(
  po: PoRow,
  claimId: mongoose.Types.ObjectId,
  userId: mongoose.Types.ObjectId | undefined,
  metadata: Record<string, unknown>,
): AuditIntent {
  return createAuditIntent({
    action: AUDIT_ACTIONS.PURCHASE_ORDER_CLAIM_RECOVERED,
    userId,
    metadata: { number: po.number, claimId: String(claimId), ...metadata },
  });
}

async function deliverClaimRecovery(po: PoRow, intent: AuditIntent, budget?: RecoveryBudget) {
  // The intent was written atomically with the claim release. If the pass has
  // already used its budget, leave it for the intent repair scan; do not start
  // a delivery on an aborted pass.
  if (isRecoveryBudgetExhausted(budget)) return;
  try {
    const result = await deliverAuditIntent({
      businessId: po.businessId,
      entityId: po._id,
      entityType: AUDIT_ENTITY_TYPES.PURCHASE_ORDER,
      intent,
      clearIntent: () =>
        PurchaseOrder.updateOne(
          { _id: po._id, businessId: po.businessId, 'auditIntents.eventId': intent.eventId },
          { $pull: { auditIntents: { eventId: intent.eventId } } },
        ),
    });
    if (result === 'failed') {
      await monitorAuditFailure({
        businessId: po.businessId,
        action: intent.action,
        entityType: AUDIT_ENTITY_TYPES.PURCHASE_ORDER,
        entityId: po._id,
        error: new Error('AUDIT_OUTBOX_DELIVERY_FAILED'),
      });
    }
  } catch (err) {
    await monitorAuditFailure({
      businessId: po.businessId,
      action: intent.action,
      entityType: AUDIT_ENTITY_TYPES.PURCHASE_ORDER,
      entityId: po._id,
      error: err,
    });
  }
}

async function releaseWithRecoveryAudit({
  po,
  claimId,
  productId,
  quantity,
  userId,
  metadata,
  budget,
}: {
  po: PoRow;
  claimId: mongoose.Types.ObjectId;
  productId: mongoose.Types.ObjectId;
  quantity: number;
  userId?: mongoose.Types.ObjectId;
  metadata: Record<string, unknown>;
  budget?: RecoveryBudget;
}) {
  assertRecoveryBudget(budget);
  const intent = claimRecoveryIntent(po, claimId, userId, metadata);
  const released = await releaseClaim({
    poId: po._id,
    oidBiz: po.businessId,
    productId,
    quantity,
    claimId,
    auditIntent: intent,
    maxTimeMS: remainingMaxTimeMS(budget),
  });
  // Only the update that actually removed the claim wrote the intent. A losing
  // concurrent reaper gets modifiedCount 0 and must not deliver a second event.
  if (released.modifiedCount === 1) await deliverClaimRecovery(po, intent, budget);
  return released.modifiedCount === 1;
}

async function flagClaim(
  poId: mongoose.Types.ObjectId,
  businessId: mongoose.Types.ObjectId,
  claimId: mongoose.Types.ObjectId,
  reason: string,
  budget?: RecoveryBudget,
) {
  assertRecoveryBudget(budget);
  await PurchaseOrder.updateOne(
    { _id: poId, businessId, 'claims._id': claimId },
    {
      $set: {
        'claims.$.phase': 'REQUIRES_ATTENTION',
        'claims.$.lastAttemptAt': new Date(),
      },
    },
    boundedOptions(budget),
  );
  console.error(
    `[po-claim-recovery] claim ${String(claimId)} on PO ${String(poId)} requires attention: ${reason}`,
  );
}

/**
 * Reconcile abandoned receive claims (one PO line reservation each).
 *
 * The proof order is strict:
 *   1. A receipt already references the stock-in -> the receive committed; drop
 *      only the redundant claim and its reservation (never move stock).
 *   2. A stock-in transaction carrying this claim id exists -> it is the only
 *      write this claim could have made, so undo it only while the inventory row
 *      is still exactly at that transaction's newQuantity, then remove the
 *      transaction/audit and release the claim.
 *   3. No transaction exists -> no stock moved, so release the reservation.
 *   4. A claim marked MOVED with no transaction is contradictory -> flag it.
 *
 * The reaper never guesses. If a row has moved since the stock-in, the exact
 * undo no-ops and the claim is flagged for a human instead of overwriting newer
 * stock.
 */
export async function recoverStalePurchaseOrderClaims({
  olderThanMs = PO_CLAIM_RECOVERY_AFTER_MS,
  now = new Date(),
  limit = 50,
  signal,
  maxTimeMS,
  deadlineAt,
}: {
  olderThanMs?: number;
  now?: Date;
  limit?: number;
  signal?: AbortSignal;
  maxTimeMS?: number;
  /** Absolute deadline shared with the scheduler watchdog. */
  deadlineAt?: number;
} = {}): Promise<ClaimRecoverySummary> {
  const budget = createRecoveryBudget({ signal, deadlineAt, maxTimeMS });
  const empty: ClaimRecoverySummary = {
    scanned: 0,
    released: 0,
    undone: 0,
    receipted: 0,
    flagged: 0,
    failed: 0,
  };
  if (isRecoveryBudgetExhausted(budget)) return empty;
  const cutoff = new Date(now.getTime() - olderThanMs);
  const query = bounded(PurchaseOrder.find({
    'claims.createdAt': { $lte: cutoff },
  }), budget)
    .select('_id businessId number claims receipts')
    .limit(limit);
  const rows = (await query.lean()) as unknown as PoRow[];

  const summary: ClaimRecoverySummary = {
    scanned: 0,
    released: 0,
    undone: 0,
    receipted: 0,
    flagged: 0,
    failed: 0,
  };

  for (const po of rows) {
    if (isRecoveryBudgetExhausted(budget)) break;
    for (const claim of po.claims ?? []) {
      if (isRecoveryBudgetExhausted(budget)) break;
      const createdAt = claim.createdAt instanceof Date ? claim.createdAt : null;
      if (!createdAt || createdAt > cutoff) continue;
      summary.scanned += 1;
      const claimId = asObjectId(claim._id);
      const productId = asObjectId(claim.productId);
      const quantity = Number(claim.quantity);
      if (!claimId || !productId || !Number.isInteger(quantity) || quantity < 1) {
        summary.failed += 1;
        continue;
      }

      try {
        const txn = (await bounded(InventoryTransaction.findOne({
          businessId: po.businessId,
          purchaseOrderClaimId: claimId,
        }), budget).lean()) as unknown as TxnRow | null;

        const receipted = (po.receipts ?? []).some((receipt) =>
          (receipt.lines ?? []).some(
            (line) => line.inventoryTransactionId != null && String(line.inventoryTransactionId) === String(txn?._id)
          )
        );

        if (txn && receipted) {
          // The receipt is authoritative and already includes this quantity.
          // Removing the duplicate reservation moves committed back to received.
          await releaseWithRecoveryAudit({
            po,
            claimId,
            productId,
            quantity,
            userId: txn.userId,
            budget,
            metadata: {
              recovery: 'RECEIPT_ALREADY_EXISTS',
              productId: String(productId),
              quantity,
              inventoryTransactionId: String(txn._id),
            },
          });
          summary.receipted += 1;
          continue;
        }

        if (!txn) {
          if (claim.phase === 'MOVED') {
            await flagClaim(po._id, po.businessId, claimId, 'claim is MOVED but its stock-in does not exist', budget);
            summary.flagged += 1;
            continue;
          }
          await releaseWithRecoveryAudit({
            po,
            claimId,
            productId,
            quantity,
            budget,
            metadata: {
              recovery: 'CLAIM_RELEASED',
              productId: String(productId),
              quantity,
            },
          });
          summary.released += 1;
          continue;
        }

        if (claim.phase === 'REQUIRES_ATTENTION') {
          summary.flagged += 1;
          continue;
        }

        // Undo the exact stock-in this claim made. The quantity guard is the
        // safety property: a row that any later movement touched is left alone.
        assertRecoveryBudget(budget);
        const undo = await Inventory.updateOne(
          {
            businessId: po.businessId,
            productId,
            locationId: txn.locationId,
            quantity: txn.newQuantity,
          },
          { $set: { quantity: txn.previousQuantity } },
          boundedOptions(budget),
        );
        if (undo.modifiedCount !== 1) {
          await flagClaim(
            po._id,
            po.businessId,
            claimId,
            'inventory row moved after the abandoned stock-in; exact undo refused',
            budget,
          );
          summary.flagged += 1;
          continue;
        }

        // Suppress the audit before the ledger row goes, so a stock-in whose
        // direct audit is still in flight removes its own row instead of
        // leaving an audit for a movement this reaper just undid.
        assertRecoveryBudget(budget);
        await suppressMovementAudit(po.businessId, txn._id, remainingMaxTimeMS(budget));
        await InventoryTransaction.deleteOne(
          {
            _id: txn._id,
            businessId: po.businessId,
            purchaseOrderClaimId: claimId,
          },
          boundedOptions(budget),
        );
        await releaseWithRecoveryAudit({
          po,
          claimId,
          productId,
          quantity,
          userId: txn.userId,
          budget,
          metadata: {
            recovery: 'STOCK_IN_UNDONE',
            productId: String(productId),
            quantity,
            inventoryTransactionId: String(txn._id),
            previousQuantity: txn.previousQuantity,
            restoredQuantity: txn.previousQuantity,
          },
        });
        summary.undone += 1;
      } catch (err) {
        if (isRecoveryBudgetExceeded(err)) break;
        summary.failed += 1;
        console.error(
          `[po-claim-recovery] claim ${String(claim._id)} on PO ${String(po._id)} failed: ${err instanceof Error ? err.message : 'unknown error'}`,
        );
      }
    }
  }

  return summary;
}
