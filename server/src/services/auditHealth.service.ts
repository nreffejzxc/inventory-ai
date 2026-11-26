import mongoose from 'mongoose';

import AuditOutbox from '../models/auditOutbox.model.ts';
import InventoryTransaction from '../models/inventoryTransaction.model.ts';
import ProductImport from '../models/productImport.model.ts';
import PurchaseOrder from '../models/purchaseOrder.model.ts';
import StockMovementOperation from '../models/stockMovementOperation.model.ts';
import {
  readPersistedRecoveryFence,
  recoveryFenceSnapshot,
  type RecoveryFenceSnapshot,
} from './recoveryFence.service.ts';

const { ObjectId } = mongoose.Types;

export const AUDIT_OUTBOX_STATUSES = ['PENDING', 'SENDING', 'DELIVERED', 'FAILED'] as const;
export type AuditOutboxStatus = (typeof AUDIT_OUTBOX_STATUSES)[number];

/** A FAILED row that has been failing for this long is treated as overdue. */
export const AUDIT_FAILED_OVERDUE_MS = 15 * 60_000;
/** A FAILED row still stuck after this long is paged to the accountable owner. */
export const AUDIT_FAILED_ESCALATION_MS = 60 * 60_000;
/** A FAILED row at this many attempts is P3 even when its last retry is fresh. */
export const AUDIT_FAILED_ATTENTION_ATTEMPTS = 3;
/** A FAILED row at this many attempts is P2 even when its last retry is fresh. */
export const AUDIT_FAILED_PAGE_ATTEMPTS = 6;
/** A completed receipt with no audit hand-off after this long is overdue. */
export const AUDIT_UNMARKED_OVERDUE_MS = 10 * 60_000;
/** A direct-ledger row still unconfirmed after this long is a repair backlog. */
export const AUDIT_LEDGER_UNCONFIRMED_OVERDUE_MS = 15 * 60_000;

type IdLike = string | mongoose.Types.ObjectId;

type SummaryCounts = {
  scanned?: number;
  groups?: number;
  enqueued?: number;
  delivered?: number;
  failed?: number;
  skipped?: number;
  repaired?: number;
  confirmed?: number;
};

export type AuditRepairPassInput = {
  movementAudits?: SummaryCounts | null;
  ledgerAudits?: SummaryCounts | null;
  poAudits?: SummaryCounts | null;
  importAudits?: SummaryCounts | null;
  auditOutbox?: SummaryCounts | null;
};

type RepairTotals = {
  scanned: number;
  groups: number;
  enqueued: number;
  delivered: number;
  failed: number;
  skipped: number;
  repaired: number;
  confirmed: number;
};

export type AuditRepairTotals = {
  passes: number;
  lastPassAt: string | null;
  movement: RepairTotals;
  ledger: RepairTotals;
  po: RepairTotals;
  imports: RepairTotals;
  outbox: RepairTotals;
};

export type AuditHealthSnapshot = {
  now: string;
  outbox: {
    counts: Record<AuditOutboxStatus, number>;
    oldest: Record<
      AuditOutboxStatus,
      { at: string | null; ageMs: number | null; statusSince: string | null; statusAgeMs: number | null }
    >;
  };
  failedOverdue: {
    count: number;
    thresholdMs: number;
    oldestAt: string | null;
    oldestAgeMs: number | null;
  };
  /** Retry-count signals, independent of the last `updatedAt` or first-failure age. */
  failedAttempts: {
    attentionThreshold: number;
    pageThreshold: number;
    atLeast3: number;
    atLeast6: number;
    max: number;
  };
  failedEscalated: {
    count: number;
    thresholdMs: number;
    oldestAt: string | null;
    oldestAgeMs: number | null;
  };
  unmarked: {
    total: number;
    overdue: number;
    thresholdMs: number;
    oldestAt: string | null;
    oldestAgeMs: number | null;
    overdueOldestAt: string | null;
    overdueOldestAgeMs: number | null;
    byProducer: {
      productImports: number;
      movements: number;
      poReceipts: number;
    };
    overdueByProducer: {
      productImports: number;
      movements: number;
      poReceipts: number;
    };
  };
  /**
   * Durable direct-ledger backlog plus the process-local repair counters. The
   * pending/overdue/oldest fields come from `inventory_transactions`; the four
   * counters are the totals recorded by the scheduled repair pass since boot.
   */
  ledgerRepair: {
    pending: number;
    overdue: number;
    thresholdMs: number;
    oldestAt: string | null;
    oldestAgeMs: number | null;
    scanned: number;
    repaired: number;
    confirmed: number;
    failed: number;
  };
  /**
   * Fencing state. `fenced` means an abandoned stage retained the lease and later
   * passes are paused until it expires; `expired` preserves the evidence until a
   * later pass takes the lease over. `stale` means a later owner already holds a
   * different lease, so the historical record is not a live pause.
   */
  recoveryFence: RecoveryFenceSnapshot;
  /** Where the fence snapshot came from: durable evidence, this process, or none. */
  recoveryFenceSource: 'durable' | 'process' | 'none';
  repair: AuditRepairTotals;
  alerts: string[];
};

function emptyRepairTotals(): RepairTotals {
  return {
    scanned: 0,
    groups: 0,
    enqueued: 0,
    delivered: 0,
    failed: 0,
    skipped: 0,
    repaired: 0,
    confirmed: 0,
  };
}

function emptyAuditRepairTotals(): AuditRepairTotals {
  return {
    passes: 0,
    lastPassAt: null,
    movement: emptyRepairTotals(),
    ledger: emptyRepairTotals(),
    po: emptyRepairTotals(),
    imports: emptyRepairTotals(),
    outbox: emptyRepairTotals(),
  };
}

let repairTotals = emptyAuditRepairTotals();

function addCounts(target: RepairTotals, source: SummaryCounts | null | undefined): void {
  if (!source) return;
  for (const key of Object.keys(target) as Array<keyof RepairTotals>) {
    const value = source[key];
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      target[key] += value;
    }
  }
}

/**
 * Record one scheduled repair pass. The totals are process-local by design:
 * they describe what this serving process has attempted since boot and are
 * emitted with the same health record as the database snapshot. They are never
 * a substitute for the durable receipt/outbox rows.
 */
export function recordAuditRepairPass(input: AuditRepairPassInput): AuditRepairTotals {
  repairTotals.passes += 1;
  repairTotals.lastPassAt = new Date().toISOString();
  addCounts(repairTotals.movement, input.movementAudits);
  addCounts(repairTotals.ledger, input.ledgerAudits);
  addCounts(repairTotals.po, input.poAudits);
  addCounts(repairTotals.imports, input.importAudits);
  addCounts(repairTotals.outbox, input.auditOutbox);
  return auditRepairTotals();
}

/** Return a copy so a caller cannot mutate the process-local totals. */
export function auditRepairTotals(): AuditRepairTotals {
  return {
    passes: repairTotals.passes,
    lastPassAt: repairTotals.lastPassAt,
    movement: { ...repairTotals.movement },
    ledger: { ...repairTotals.ledger },
    po: { ...repairTotals.po },
    imports: { ...repairTotals.imports },
    outbox: { ...repairTotals.outbox },
  };
}

/** Test seam: a suite can start from a known set of pass totals. */
export function resetAuditRepairTotals(): void {
  repairTotals = emptyAuditRepairTotals();
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asDate(value: unknown): Date | null {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value : null;
}

function ageMs(value: Date | null, now: Date): number | null {
  return value ? Math.max(0, now.getTime() - value.getTime()) : null;
}

function oldestDate(values: Array<Date | null>): Date | null {
  const present = values.filter((value): value is Date => value != null);
  if (present.length === 0) return null;
  return new Date(Math.min(...present.map((value) => value.getTime())));
}

function businessFilter(businessId?: IdLike): Record<string, unknown> {
  return businessId ? { businessId: new ObjectId(String(businessId)) } : {};
}

type CountFacet = {
  total: number;
  overdue: number;
  oldest: Date | null;
  overdueOldest: Date | null;
};

function facetResult(row: unknown): CountFacet {
  const root = record(row);
  const allRows = Array.isArray(root?.all) ? root.all : [];
  const overdueRows = Array.isArray(root?.overdue) ? root.overdue : [];
  const all = record(allRows[0]);
  const overdue = record(overdueRows[0]);
  const total = Number(all?.count);
  const overdueCount = Number(overdue?.count);
  return {
    total: Number.isFinite(total) && total > 0 ? total : 0,
    overdue: Number.isFinite(overdueCount) && overdueCount > 0 ? overdueCount : 0,
    oldest: asDate(all?.oldest),
    overdueOldest: asDate(overdue?.oldest),
  };
}

type CountModel = {
  aggregate: (pipeline: Record<string, unknown>[]) => Promise<unknown[]>;
};

async function countFacet(
  model: CountModel,
  filter: Record<string, unknown>,
  cutoff: Date,
): Promise<CountFacet> {
  const rows = await model.aggregate([
    { $match: filter },
    {
      $facet: {
        all: [{ $group: { _id: null, count: { $sum: 1 }, oldest: { $min: '$updatedAt' } } }],
        overdue: [
          { $match: { updatedAt: { $lte: cutoff } } },
          { $group: { _id: null, count: { $sum: 1 }, oldest: { $min: '$updatedAt' } } },
        ],
      },
    },
  ]);
  return facetResult(rows[0]);
}

/** Count direct-ledger rows whose audit hand-off was never confirmed. */
async function ledgerUnconfirmedFacet(
  filter: Record<string, unknown>,
  cutoff: Date,
): Promise<CountFacet> {
  const rows = await InventoryTransaction.aggregate([
    { $match: filter },
    {
      $facet: {
        all: [
          {
            $group: {
              _id: null,
              count: { $sum: 1 },
              oldest: { $min: '$auditEnqueuedAt' },
            },
          },
        ],
        overdue: [
          { $match: { auditEnqueuedAt: { $lte: cutoff } } },
          {
            $group: {
              _id: null,
              count: { $sum: 1 },
              oldest: { $min: '$auditEnqueuedAt' },
            },
          },
        ],
      },
    },
  ]);
  return facetResult(rows[0]);
}

/**
 * Count UNMARKED PO RECEIPTS, not purchase orders. One order can carry several
 * finalized batches; a `$elemMatch` over the embedded array would count that
 * whole order once and understate the repair backlog. Each batch is its own
 * audit event (`receiveId`), so each batch is its own unit here. Age comes from
 * the receipt's own `receivedAt`, not the order's later `updatedAt`, which a
 * later marked receipt can advance.
 */
async function countPoReceiptFacet(
  filter: Record<string, unknown>,
  cutoff: Date,
): Promise<CountFacet> {
  const rows = await PurchaseOrder.aggregate([
    { $match: filter },
    { $unwind: '$receipts' },
    {
      $match: {
        'receipts.receiveId': { $exists: true },
        'receipts.auditEnqueuedAt': null,
      },
    },
    {
      $facet: {
        all: [
          {
            $group: {
              _id: null,
              count: { $sum: 1 },
              oldest: { $min: '$receipts.receivedAt' },
            },
          },
        ],
        overdue: [
          { $match: { 'receipts.receivedAt': { $lte: cutoff } } },
          {
            $group: {
              _id: null,
              count: { $sum: 1 },
              oldest: { $min: '$receipts.receivedAt' },
            },
          },
        ],
      },
    },
  ]);
  return facetResult(rows[0]);
}

async function outboxByStatus(businessId: IdLike | undefined, now: Date): Promise<{
  counts: Record<AuditOutboxStatus, number>;
  oldest: Record<
    AuditOutboxStatus,
    { at: string | null; ageMs: number | null; statusSince: string | null; statusAgeMs: number | null }
  >;
}> {
  const counts = Object.fromEntries(
    AUDIT_OUTBOX_STATUSES.map((status) => [status, 0]),
  ) as Record<AuditOutboxStatus, number>;
  const rows = await AuditOutbox.aggregate([
    { $match: businessFilter(businessId) },
    {
      $group: {
        _id: '$status',
        count: { $sum: 1 },
        oldestCreatedAt: { $min: '$createdAt' },
        oldestUpdatedAt: { $min: '$updatedAt' },
        // A FAILED row's status age starts at the first failure, not the last retry.
        oldestFailedAt: { $min: { $ifNull: ['$failedAt', '$updatedAt'] } },
        maxAttempts: { $max: '$attempts' },
      },
    },
  ]);

  const oldest = Object.fromEntries(
    AUDIT_OUTBOX_STATUSES.map((status) => [
      status,
      { at: null, ageMs: null, statusSince: null, statusAgeMs: null },
    ]),
  ) as Record<
    AuditOutboxStatus,
    { at: string | null; ageMs: number | null; statusSince: string | null; statusAgeMs: number | null }
  >;

  for (const row of rows) {
    const value = record(row);
    const status = String(value?._id ?? '');
    if (!AUDIT_OUTBOX_STATUSES.includes(status as AuditOutboxStatus)) continue;
    const key = status as AuditOutboxStatus;
    const count = Number(value?.count);
    counts[key] = Number.isFinite(count) && count > 0 ? count : 0;
    const createdAt = asDate(value?.oldestCreatedAt);
    const updatedAt = asDate(value?.oldestUpdatedAt);
    const statusSince = key === 'FAILED' ? asDate(value?.oldestFailedAt) : updatedAt;
    oldest[key] = {
      at: createdAt?.toISOString() ?? null,
      ageMs: ageMs(createdAt, now),
      statusSince: statusSince?.toISOString() ?? null,
      statusAgeMs: ageMs(statusSince, now),
    };
  }
  return { counts, oldest };
}

/**
 * Read a bounded, tenant-scoped health snapshot. Counts and ages are aggregate
 * values; no row identifier, audit metadata or upstream error message is
 * returned. `businessId` exists for tests and an operator's single-tenant read.
 */
export async function readAuditHealth({
  now = new Date(),
  failedOverdueMs = AUDIT_FAILED_OVERDUE_MS,
  unmarkedOverdueMs = AUDIT_UNMARKED_OVERDUE_MS,
  ledgerUnconfirmedOverdueMs = AUDIT_LEDGER_UNCONFIRMED_OVERDUE_MS,
  businessId,
}: {
  now?: Date;
  failedOverdueMs?: number;
  unmarkedOverdueMs?: number;
  ledgerUnconfirmedOverdueMs?: number;
  businessId?: IdLike;
} = {}): Promise<AuditHealthSnapshot> {
  const failedCutoff = new Date(now.getTime() - failedOverdueMs);
  const failedEscalationCutoff = new Date(now.getTime() - AUDIT_FAILED_ESCALATION_MS);
  const unmarkedCutoff = new Date(now.getTime() - unmarkedOverdueMs);
  const ledgerCutoff = new Date(now.getTime() - ledgerUnconfirmedOverdueMs);
  const base = businessFilter(businessId);
  const { counts, oldest } = await outboxByStatus(businessId, now);
  const repair = auditRepairTotals();
  // Durable evidence is authoritative because it survives a restart and is
  // visible to other serving instances. Process-local evidence is retained as a
  // fallback for the window before the durable write or if that write failed.
  const persistedFence = await readPersistedRecoveryFence({ now });
  const recoveryFence = persistedFence ?? recoveryFenceSnapshot({ now });
  const recoveryFenceSource: AuditHealthSnapshot['recoveryFenceSource'] = persistedFence
    ? 'durable'
    : recoveryFence.state === 'clear'
      ? 'none'
      : 'process';

  // Legacy rows may predate `failedAt`; fall back to the old `updatedAt` reading for them.
  const failedAtFilter = (cutoff: Date) => ({
    $or: [
      { failedAt: { $lte: cutoff } },
      { failedAt: null, updatedAt: { $lte: cutoff } },
    ],
  });
  const failedOverdueFilter: Record<string, unknown> = {
    ...base,
    status: 'FAILED',
    ...failedAtFilter(failedCutoff),
  };
  const failedEscalationFilter: Record<string, unknown> = {
    ...base,
    status: 'FAILED',
    $or: [
      ...failedAtFilter(failedEscalationCutoff).$or,
      { attempts: { $gte: AUDIT_FAILED_PAGE_ATTEMPTS } },
    ],
  };
  const failedAttemptAggregate: Record<string, unknown> = {
    ...base,
    status: 'FAILED',
  };

  const [failedOverdueCount, failedEscalatedCount, failedOverdueOldest, failedAttemptsRows] =
    await Promise.all([
      AuditOutbox.countDocuments(failedOverdueFilter),
      AuditOutbox.countDocuments(failedEscalationFilter),
      AuditOutbox.findOne(failedOverdueFilter)
        .sort({ failedAt: 1, updatedAt: 1, _id: 1 })
        .select('failedAt updatedAt')
        .lean<{ failedAt?: Date; updatedAt?: Date }>(),
      AuditOutbox.aggregate([
        { $match: failedAttemptAggregate },
        {
          $group: {
            _id: null,
            atLeast3: {
              $sum: { $cond: [{ $gte: ['$attempts', AUDIT_FAILED_ATTENTION_ATTEMPTS] }, 1, 0] },
            },
            atLeast6: {
              $sum: { $cond: [{ $gte: ['$attempts', AUDIT_FAILED_PAGE_ATTEMPTS] }, 1, 0] },
            },
            max: { $max: '$attempts' },
          },
        },
      ]),
    ]);
  const failedOldestAt = asDate(failedOverdueOldest?.failedAt) ??
    asDate(failedOverdueOldest?.updatedAt);
  const failedAttemptsRow = record(failedAttemptsRows[0]);
  const failedAtLeast3 = Number(failedAttemptsRow?.atLeast3);
  const failedAtLeast6 = Number(failedAttemptsRow?.atLeast6);
  const failedAttemptsMax = Number(failedAttemptsRow?.max);

  const ledgerFilter: Record<string, unknown> = {
    ...base,
    auditEnqueuedAt: { $type: 'date' },
    auditRecordedAt: null,
    auditSuppressed: { $ne: true },
  };

  const [imports, movements, poReceipts, ledger] = await Promise.all([
    countFacet(
      ProductImport as unknown as CountModel,
      { ...base, status: 'COMPLETED', auditEnqueuedAt: null },
      unmarkedCutoff,
    ),
    countFacet(
      StockMovementOperation as unknown as CountModel,
      { ...base, state: 'COMPLETED', auditTracked: true, auditEnqueuedAt: null },
      unmarkedCutoff,
    ),
    countPoReceiptFacet(base, unmarkedCutoff),
    ledgerUnconfirmedFacet(ledgerFilter, ledgerCutoff),
  ]);

  const unmarkedTotal = imports.total + movements.total + poReceipts.total;
  const unmarkedOverdue = imports.overdue + movements.overdue + poReceipts.overdue;
  const unmarkedOldest = oldestDate([imports.oldest, movements.oldest, poReceipts.oldest]);
  const unmarkedOverdueOldest = oldestDate([
    imports.overdueOldest,
    movements.overdueOldest,
    poReceipts.overdueOldest,
  ]);

  const alerts: string[] = [];
  if (failedOverdueCount > 0) {
    alerts.push(
      `${failedOverdueCount} FAILED audit-outbox row(s) have been failing for at least ${Math.round(
        failedOverdueMs / 60_000,
      )} minutes; oldest ${failedOldestAt?.toISOString() ?? 'unknown'}.`,
    );
  }
  if (failedAtLeast3 > 0) {
    alerts.push(
      `${failedAtLeast3} FAILED audit-outbox row(s) have reached ` +
        `${AUDIT_FAILED_ATTENTION_ATTEMPTS} delivery attempts.`,
    );
  }
  if (failedEscalatedCount > 0) {
    alerts.push(
      `ESCALATE: ${failedEscalatedCount} FAILED audit-outbox row(s) are still stuck after ${Math.round(
        AUDIT_FAILED_ESCALATION_MS / 60_000,
      )} minutes or ${AUDIT_FAILED_PAGE_ATTEMPTS} attempts. Page the accountable owner ` +
        '(see docs/AUDIT_OUTBOX_RUNBOOK.md) and preserve the row as evidence.',
    );
  }
  if (unmarkedOverdue > 0) {
    alerts.push(
      `${unmarkedOverdue} completed receipt(s) have no audit hand-off for ${Math.round(
        unmarkedOverdueMs / 60_000,
      )} minutes (imports=${imports.overdue}, movements=${movements.overdue}, ` +
        `poReceipts=${poReceipts.overdue}); oldest ${unmarkedOverdueOldest?.toISOString() ?? 'unknown'}.`,
    );
  }
  if (ledger.overdue > 0) {
    alerts.push(
      `${ledger.overdue} direct-ledger row(s) have no confirmed audit for at least ` +
        `${Math.round(ledgerUnconfirmedOverdueMs / 60_000)} minutes; oldest ` +
        `${ledger.overdueOldest?.toISOString() ?? 'unknown'}.`,
    );
  }
  if (recoveryFence.active) {
    alerts.push(
      `Recovery is paused: the ${recoveryFence.abandonedReaper ?? 'unknown'} reaper was abandoned and ` +
        `its lease is retained by ${recoveryFence.leaseOwner ?? 'an unknown owner'} until ` +
        `${recoveryFence.leaseExpiresAt ?? 'an unknown time'} ` +
        `(${Math.max(0, recoveryFence.leaseRemainingMs ?? 0)}ms remaining). ` +
        'No later recovery pass can start until the lease expires.',
    );
  } else if (recoveryFence.state === 'stale') {
    alerts.push(
      `Recovery-fence evidence is stale: the ${recoveryFence.abandonedReaper ?? 'unknown'} reaper ` +
        `was abandoned under lease owner ${recoveryFence.leaseOwner ?? 'unknown'}, but a different ` +
        'lease is now current. The old record is historical and is not pausing recovery.',
    );
  }

  return {
    now: now.toISOString(),
    outbox: { counts, oldest },
    failedOverdue: {
      count: failedOverdueCount,
      thresholdMs: failedOverdueMs,
      oldestAt: failedOldestAt?.toISOString() ?? null,
      oldestAgeMs: ageMs(failedOldestAt, now),
    },
    failedAttempts: {
      attentionThreshold: AUDIT_FAILED_ATTENTION_ATTEMPTS,
      pageThreshold: AUDIT_FAILED_PAGE_ATTEMPTS,
      atLeast3: Number.isFinite(failedAtLeast3) && failedAtLeast3 > 0 ? failedAtLeast3 : 0,
      atLeast6: Number.isFinite(failedAtLeast6) && failedAtLeast6 > 0 ? failedAtLeast6 : 0,
      max: Number.isFinite(failedAttemptsMax) && failedAttemptsMax > 0 ? failedAttemptsMax : 0,
    },
    failedEscalated: {
      count: failedEscalatedCount,
      thresholdMs: AUDIT_FAILED_ESCALATION_MS,
      oldestAt: failedOldestAt?.toISOString() ?? null,
      oldestAgeMs: ageMs(failedOldestAt, now),
    },
    unmarked: {
      total: unmarkedTotal,
      overdue: unmarkedOverdue,
      thresholdMs: unmarkedOverdueMs,
      oldestAt: unmarkedOldest?.toISOString() ?? null,
      oldestAgeMs: ageMs(unmarkedOldest, now),
      overdueOldestAt: unmarkedOverdueOldest?.toISOString() ?? null,
      overdueOldestAgeMs: ageMs(unmarkedOverdueOldest, now),
      byProducer: {
        productImports: imports.total,
        movements: movements.total,
        poReceipts: poReceipts.total,
      },
      overdueByProducer: {
        productImports: imports.overdue,
        movements: movements.overdue,
        poReceipts: poReceipts.overdue,
      },
    },
    ledgerRepair: {
      pending: ledger.total,
      overdue: ledger.overdue,
      thresholdMs: ledgerUnconfirmedOverdueMs,
      oldestAt: ledger.oldest?.toISOString() ?? null,
      oldestAgeMs: ageMs(ledger.oldest, now),
      scanned: repair.ledger.scanned,
      repaired: repair.ledger.repaired,
      confirmed: repair.ledger.confirmed,
      failed: repair.ledger.failed,
    },
    recoveryFence,
    recoveryFenceSource,
    repair,
    alerts,
  };
}

/**
 * Read and report one health snapshot. Alerts are error lines, not a pager:
 * this project has no hosted alerting channel, so an operator or the existing
 * log collector is the consumer. The record is deliberately compact and never
 * includes a tenant id or a row payload.
 */
export async function monitorAuditHealth({
  logger = console,
  ...options
}: {
  now?: Date;
  failedOverdueMs?: number;
  unmarkedOverdueMs?: number;
  ledgerUnconfirmedOverdueMs?: number;
  businessId?: IdLike;
  logger?: { log: (message: string) => void; error: (message: string) => void };
} = {}): Promise<AuditHealthSnapshot | null> {
  try {
    const snapshot = await readAuditHealth(options);
    const totalOutbox = Object.values(snapshot.outbox.counts).reduce(
      (sum, count) => sum + count,
      0,
    );
    if (
      totalOutbox > 0 ||
      snapshot.unmarked.total > 0 ||
      snapshot.ledgerRepair.pending > 0 ||
      snapshot.recoveryFence.state !== 'clear' ||
      snapshot.repair.passes > 0
    ) {
      logger.log(
        `[audit-health] outbox pending=${snapshot.outbox.counts.PENDING} ` +
          `sending=${snapshot.outbox.counts.SENDING} delivered=${snapshot.outbox.counts.DELIVERED} ` +
          `failed=${snapshot.outbox.counts.FAILED} ` +
          `oldestFailedAge=${snapshot.outbox.oldest.FAILED.statusAgeMs ?? 'none'}ms ` +
          `unmarked=${snapshot.unmarked.total} ` +
          `ledgerPending=${snapshot.ledgerRepair.pending} ` +
          `ledgerOldestAge=${snapshot.ledgerRepair.oldestAgeMs ?? 'none'}ms ` +
          `recoveryFence=${snapshot.recoveryFence.state} ` +
          `recoveryFenceSource=${snapshot.recoveryFenceSource} ` +
          `abandonedReaper=${snapshot.recoveryFence.abandonedReaper ?? 'none'} ` +
          `drainMs=${snapshot.recoveryFence.drainMs ?? 'none'} ` +
          `leaseExpiresAt=${snapshot.recoveryFence.leaseExpiresAt ?? 'none'} ` +
          `leaseRemainingMs=${snapshot.recoveryFence.leaseRemainingMs ?? 'none'} ` +
          `repairPasses=${snapshot.repair.passes}`,
      );
    }
    for (const alert of snapshot.alerts) {
      logger.error(`[audit-health] ALERT: ${alert}`);
    }
    return snapshot;
  } catch {
    logger.error('[audit-health] could not read the outbox/repair health snapshot.');
    return null;
  }
}

export default {
  AUDIT_FAILED_OVERDUE_MS,
  AUDIT_LEDGER_UNCONFIRMED_OVERDUE_MS,
  AUDIT_UNMARKED_OVERDUE_MS,
  readAuditHealth,
  monitorAuditHealth,
  recordAuditRepairPass,
  resetAuditRepairTotals,
};
