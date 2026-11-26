import mongoose from 'mongoose';

import { AUDIT_ENTITY_TYPES } from '../constants/audit.ts';
import Category from '../models/category.model.ts';
import Location from '../models/location.model.ts';
import Product from '../models/product.model.ts';
import PurchaseOrder from '../models/purchaseOrder.model.ts';
import Supplier from '../models/supplier.model.ts';
import type { AuditIntent } from '../models/auditIntent.schema.ts';
import { enqueueAndDeliverAudit, type DeliveryResult } from './auditOutbox.service.ts';
import {
  assertRecoveryBudget,
  createRecoveryBudget,
  isRecoveryBudgetExceeded,
  isRecoveryBudgetExhausted,
  remainingMaxTimeMS,
  type RecoveryBudget,
} from './recoveryBudget.service.ts';

type IdLike = string | mongoose.Types.ObjectId;

type IntentDocument = {
  _id: unknown;
  businessId: unknown;
  auditIntents?: AuditIntent[];
};

type IntentQuery = {
  select(fields: string): IntentQuery;
  limit(value: number): IntentQuery;
  maxTimeMS(value: number): IntentQuery;
  lean(): Promise<IntentDocument[]>;
};

type IntentModel = {
  find(filter: Record<string, unknown>): IntentQuery;
};

export type RecoverAuditIntentsResult = {
  scanned: number;
  delivered: number;
  pending: number;
  failed: number;
};

function oid(value: IdLike): mongoose.Types.ObjectId {
  return value instanceof mongoose.Types.ObjectId
    ? value
    : new mongoose.Types.ObjectId(String(value));
}

/** Build the intent that must be written in the mutation's own update. */
export function createAuditIntent({
  action,
  userId,
  metadata,
}: {
  action: string;
  userId?: IdLike | null;
  metadata?: unknown;
}): AuditIntent {
  return {
    eventId: new mongoose.Types.ObjectId().toHexString(),
    action,
    ...(userId == null ? {} : { userId: oid(userId) }),
    ...(metadata === undefined ? {} : { metadata }),
    createdAt: new Date(),
  };
}

/**
 * Enqueue one intent, clear it only after the outbox row is durable, and try a
 * delivery. Clearing after enqueue is what makes a crash between the enqueue
 * and the clear harmless: the next recovery pass enqueues the same dedupe key
 * and `recordAuditOnce` returns the existing audit row.
 */
export async function deliverAuditIntent({
  businessId,
  entityId,
  entityType,
  intent,
  clearIntent,
}: {
  businessId: IdLike;
  entityId: IdLike;
  entityType: string;
  intent: AuditIntent;
  clearIntent: () => Promise<unknown>;
}): Promise<DeliveryResult> {
  return enqueueAndDeliverAudit(
    {
      businessId,
      userId: intent.userId ?? null,
      action: intent.action,
      entityType,
      entityId,
      metadata: intent.metadata,
      dedupeKey: `${entityType}:${String(entityId)}:${intent.eventId}`,
    },
    {
      onEnqueued: async () => {
        try {
          await clearIntent();
        } catch (err) {
          // The outbox row is already durable. A failed marker clear must not
          // turn a successful enqueue into a lost event; the next recovery
          // pass will retry the same key and the outbox dedupes it.
          console.error(
            `[audit-intent] could not clear ${entityType}:${String(entityId)}: ` +
              `${err instanceof Error ? err.message : 'unknown error'}`,
          );
        }
      },
    },
  );
}

function intentClear(
  model: { updateOne(filter: Record<string, unknown>, update: Record<string, unknown>): Promise<unknown> },
  businessId: IdLike,
  entityId: IdLike,
  eventId: string,
) {
  return () =>
    model.updateOne(
      { _id: oid(entityId), businessId: oid(businessId), 'auditIntents.eventId': eventId },
      { $pull: { auditIntents: { eventId } } },
    );
}

async function recoverModel(
  model: IntentModel,
  entityType: string,
  clearIntent: (businessId: IdLike, entityId: IdLike, eventId: string) => () => Promise<unknown>,
  limit: number,
  result: RecoverAuditIntentsResult,
  budget?: RecoveryBudget,
) {
  assertRecoveryBudget(budget);
  const query = model
    .find({ 'auditIntents.0': { $exists: true } })
    .select('_id businessId auditIntents')
    .limit(limit);
  const queryBudget = remainingMaxTimeMS(budget);
  if (queryBudget !== undefined) query.maxTimeMS(queryBudget);
  const docs = await query.lean();
  for (const doc of docs) {
    for (const intent of doc.auditIntents ?? []) {
      assertRecoveryBudget(budget);
      result.scanned += 1;
      try {
        const delivery = await deliverAuditIntent({
          businessId: doc.businessId as IdLike,
          entityId: doc._id as IdLike,
          entityType,
          intent,
          clearIntent: clearIntent(doc.businessId as IdLike, doc._id as IdLike, intent.eventId),
        });
        if (delivery === 'delivered') result.delivered += 1;
        else if (delivery === 'failed') result.failed += 1;
        else result.pending += 1;
      } catch (err) {
        if (isRecoveryBudgetExceeded(err)) throw err;
        result.failed += 1;
        console.error(
          `[audit-intent] recovery failed for ${entityType}:${String(doc._id)}: ` +
            `${err instanceof Error ? err.message : 'unknown error'}`,
        );
      }
    }
  }
}

/**
 * Recover intents left by a process death after a business commit and before
 * the outbox hand-off. Bounded per model; replay is safe because the key is
 * derived from the durable event id. The existing recovery scheduler calls
 * this alongside the receipt repair passes.
 */
export async function recoverAuditIntents({
  limit = 50,
  signal,
  deadlineAt,
  maxTimeMS,
}: {
  limit?: number;
  signal?: AbortSignal;
  deadlineAt?: number;
  maxTimeMS?: number;
} = {}): Promise<RecoverAuditIntentsResult> {
  const result: RecoverAuditIntentsResult = { scanned: 0, delivered: 0, pending: 0, failed: 0 };
  const budget = createRecoveryBudget({ signal, deadlineAt, maxTimeMS });
  if (isRecoveryBudgetExhausted(budget)) return result;
  assertRecoveryBudget(budget);
  const perModel = Math.max(1, Math.min(limit, 1_000));
  await recoverModel(
    Product as unknown as IntentModel,
    AUDIT_ENTITY_TYPES.PRODUCT,
    (businessId, entityId, eventId) =>
      intentClear(Product as unknown as Parameters<typeof intentClear>[0], businessId, entityId, eventId),
    perModel,
    result,
    budget,
  );
  await recoverModel(
    Category as unknown as IntentModel,
    AUDIT_ENTITY_TYPES.CATEGORY,
    (businessId, entityId, eventId) =>
      intentClear(Category as unknown as Parameters<typeof intentClear>[0], businessId, entityId, eventId),
    perModel,
    result,
    budget,
  );
  await recoverModel(
    Location as unknown as IntentModel,
    AUDIT_ENTITY_TYPES.LOCATION,
    (businessId, entityId, eventId) =>
      intentClear(Location as unknown as Parameters<typeof intentClear>[0], businessId, entityId, eventId),
    perModel,
    result,
    budget,
  );
  await recoverModel(
    Supplier as unknown as IntentModel,
    AUDIT_ENTITY_TYPES.SUPPLIER,
    (businessId, entityId, eventId) =>
      intentClear(Supplier as unknown as Parameters<typeof intentClear>[0], businessId, entityId, eventId),
    perModel,
    result,
    budget,
  );
  await recoverModel(
    PurchaseOrder as unknown as IntentModel,
    AUDIT_ENTITY_TYPES.PURCHASE_ORDER,
    (businessId, entityId, eventId) =>
      intentClear(PurchaseOrder as unknown as Parameters<typeof intentClear>[0], businessId, entityId, eventId),
    perModel,
    result,
    budget,
  );
  return result;
}

export default {
  createAuditIntent,
  deliverAuditIntent,
  recoverAuditIntents,
};
