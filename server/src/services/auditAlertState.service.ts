/**
 * Durable store for audit-alert notification state and the delivery ledger.
 *
 * Two collections make the alert channel restart-safe:
 *
 *   audit_alert_state      one singleton: current severity, event key, cadence and a short lease
 *   audit_alert_deliveries one row per (event, unique recipient), unique by digest
 *
 * The dispatcher acquires the singleton lease before doing any work. That is what lets two
 * serving instances run the same five-minute scheduler without both sending: one holds the lease,
 * the other answers `busy`. If the holder dies, the lease expires and the next pass resumes the
 * same `eventKey`; accepted recipients are already in the ledger and are not sent again.
 *
 * The provider does not offer an idempotency key, so a crash between provider acceptance and the
 * ledger write can still cause one duplicate. That is an at-least-once boundary, not a silent
 * duplicate path: every other restart/retry case is deduplicated by the event key and recipient
 * digest.
 */

import { createHash } from 'node:crypto';

import AuditAlertDelivery from '../models/auditAlertDelivery.model.ts';
import AuditAlertState, { AUDIT_ALERT_STATE_ID } from '../models/auditAlertState.model.ts';
import type { AuditAlertRole, AuditAlertSeverity } from './auditAlert.service.ts';
import type { AuditAlertEmailSeverity } from './mail/templates/auditAlert.ts';

export type AuditAlertEventType = 'ALERT' | 'RECOVERY';

export type AuditAlertStateRecord = {
  severity: AuditAlertSeverity | null;
  conditionSince: Date | null;
  eventKey: string | null;
  eventType: AuditAlertEventType | null;
  lastNotifiedAt: Date | null;
  lastAttemptAt: Date | null;
  retryAttempts: number;
  nextAttemptAt: Date | null;
  lastErrorCode: string | null;
};

export type AuditAlertDeliveryRecord = {
  eventKey: string;
  recipientKey: string;
  roles: AuditAlertRole[];
  severity: AuditAlertEmailSeverity;
  status: 'PENDING' | 'SENDING' | 'ACCEPTED' | 'CONFIRMED' | 'FAILED';
  attempts: number;
  lastAttemptAt: Date | null;
  nextAttemptAt: Date | null;
  acceptedAt: Date | null;
  confirmedAt: Date | null;
  provider: string | null;
  providerMessageId: string | null;
  lastErrorCode: string | null;
  /** Present only in the memory store; Mongo keeps these columns on the row. */
  leaseUntil?: Date | null;
};

export type AuditAlertDeliveryInput = {
  eventKey: string;
  recipientKey: string;
  roles: AuditAlertRole[];
  severity: AuditAlertEmailSeverity;
};

export type AuditAlertDeliveryOutcome = {
  status: 'ACCEPTED' | 'FAILED';
  at: Date;
  provider?: string | null;
  providerMessageId?: string | null;
  errorCode?: string | null;
};

export type AuditAlertStore = {
  acquireLease(owner: string, now: Date, ttlMs: number): Promise<boolean>;
  releaseLease(owner: string): Promise<void>;
  readState(): Promise<AuditAlertStateRecord>;
  writeState(state: AuditAlertStateRecord): Promise<void>;
  ensureDelivery(input: AuditAlertDeliveryInput): Promise<void>;
  listDeliveries(eventKey: string): Promise<AuditAlertDeliveryRecord[]>;
  claimDelivery(input: {
    eventKey: string;
    recipientKey: string;
    owner: string;
    now: Date;
  }): Promise<boolean>;
  completeDelivery(input: {
    eventKey: string;
    recipientKey: string;
    outcome: AuditAlertDeliveryOutcome;
  }): Promise<void>;
};

export function emptyAuditAlertState(): AuditAlertStateRecord {
  return {
    severity: null,
    conditionSince: null,
    eventKey: null,
    eventType: null,
    lastNotifiedAt: null,
    lastAttemptAt: null,
    retryAttempts: 0,
    nextAttemptAt: null,
    lastErrorCode: null,
  };
}

function date(value: unknown): Date | null {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? new Date(value) : null;
}

function text(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
}

function roles(value: unknown): AuditAlertRole[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (role): role is AuditAlertRole =>
      role === 'owner' || role === 'backup1' || role === 'backup2',
  );
}

function severity(value: unknown): AuditAlertEmailSeverity {
  return value === 'P1' || value === 'P2' || value === 'P3' || value === 'RECOVERED'
    ? value
    : 'P3';
}

function status(value: unknown): AuditAlertDeliveryRecord['status'] {
  return value === 'PENDING' ||
    value === 'SENDING' ||
    value === 'ACCEPTED' ||
    value === 'CONFIRMED' ||
    value === 'FAILED'
    ? value
    : 'PENDING';
}

function positiveInteger(value: unknown): number {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : 0;
}

function stateRecord(doc: Record<string, unknown> | null): AuditAlertStateRecord {
  if (!doc) return emptyAuditAlertState();
  return {
    severity:
      doc.severity === 'P1' || doc.severity === 'P2' || doc.severity === 'P3'
        ? doc.severity
        : null,
    conditionSince: date(doc.conditionSince),
    eventKey: text(doc.eventKey, 200),
    eventType: doc.eventType === 'ALERT' || doc.eventType === 'RECOVERY' ? doc.eventType : null,
    lastNotifiedAt: date(doc.lastNotifiedAt),
    lastAttemptAt: date(doc.lastAttemptAt),
    retryAttempts: positiveInteger(doc.retryAttempts),
    nextAttemptAt: date(doc.nextAttemptAt),
    lastErrorCode: text(doc.lastErrorCode, 100),
  };
}

function deliveryRecord(doc: Record<string, unknown>): AuditAlertDeliveryRecord {
  return {
    eventKey: text(doc.eventKey, 200) ?? '',
    recipientKey: text(doc.recipientKey, 64) ?? '',
    roles: roles(doc.roles),
    severity: severity(doc.severity),
    status: status(doc.status),
    attempts: positiveInteger(doc.attempts),
    lastAttemptAt: date(doc.lastAttemptAt),
    nextAttemptAt: date(doc.nextAttemptAt),
    acceptedAt: date(doc.acceptedAt),
    confirmedAt: date(doc.confirmedAt),
    provider: text(doc.provider, 50),
    providerMessageId: text(doc.providerMessageId, 200),
    lastErrorCode: text(doc.lastErrorCode, 100),
  };
}

function stateDocument(state: AuditAlertStateRecord) {
  return {
    severity: state.severity,
    conditionSince: state.conditionSince,
    eventKey: state.eventKey,
    eventType: state.eventType,
    lastNotifiedAt: state.lastNotifiedAt,
    lastAttemptAt: state.lastAttemptAt,
    retryAttempts: state.retryAttempts,
    nextAttemptAt: state.nextAttemptAt,
    lastErrorCode: state.lastErrorCode,
  };
}

function isDuplicateKey(err: unknown): boolean {
  return (err as { code?: unknown } | null | undefined)?.code === 11000;
}

/** Stable key for an address; the address itself never enters the ledger. */
export function auditAlertRecipientKey(address: string): string {
  return createHash('sha256').update(address.trim().toLowerCase()).digest('hex');
}

function cloneState(state: AuditAlertStateRecord): AuditAlertStateRecord {
  return {
    ...state,
    conditionSince: state.conditionSince ? new Date(state.conditionSince) : null,
    lastNotifiedAt: state.lastNotifiedAt ? new Date(state.lastNotifiedAt) : null,
    lastAttemptAt: state.lastAttemptAt ? new Date(state.lastAttemptAt) : null,
    nextAttemptAt: state.nextAttemptAt ? new Date(state.nextAttemptAt) : null,
  };
}

function cloneDelivery(delivery: AuditAlertDeliveryRecord): AuditAlertDeliveryRecord {
  return {
    ...delivery,
    roles: [...delivery.roles],
    lastAttemptAt: delivery.lastAttemptAt ? new Date(delivery.lastAttemptAt) : null,
    nextAttemptAt: delivery.nextAttemptAt ? new Date(delivery.nextAttemptAt) : null,
    acceptedAt: delivery.acceptedAt ? new Date(delivery.acceptedAt) : null,
    confirmedAt: delivery.confirmedAt ? new Date(delivery.confirmedAt) : null,
  };
}

/** The production store. One lease document and one row per recipient. */
export function createMongoAuditAlertStore(): AuditAlertStore {
  return {
    async acquireLease(owner, now, ttlMs) {
      try {
        await AuditAlertState.updateOne(
          { _id: AUDIT_ALERT_STATE_ID },
          { $setOnInsert: stateDocument(emptyAuditAlertState()) },
          { upsert: true },
        );
      } catch (err) {
        if (!isDuplicateKey(err)) throw err;
      }

      const row = await AuditAlertState.findOneAndUpdate(
        {
          _id: AUDIT_ALERT_STATE_ID,
          $or: [{ leaseUntil: null }, { leaseUntil: { $lte: now } }],
        },
        {
          $set: {
            leaseOwner: owner,
            leaseUntil: new Date(now.getTime() + Math.max(1_000, ttlMs)),
          },
        },
        { returnDocument: 'after' },
      ).lean<Record<string, unknown> | null>();

      return row != null;
    },

    async releaseLease(owner) {
      await AuditAlertState.updateOne(
        { _id: AUDIT_ALERT_STATE_ID, leaseOwner: owner },
        { $set: { leaseOwner: null, leaseUntil: null } },
      );
    },

    async readState() {
      const row = await AuditAlertState.findById(AUDIT_ALERT_STATE_ID).lean<
        Record<string, unknown> | null
      >();
      return stateRecord(row);
    },

    async writeState(state) {
      await AuditAlertState.updateOne(
        { _id: AUDIT_ALERT_STATE_ID },
        { $set: stateDocument(state) },
        { upsert: true },
      );
    },

    async ensureDelivery(input) {
      try {
        await AuditAlertDelivery.updateOne(
          { eventKey: input.eventKey, recipientKey: input.recipientKey },
          {
            $setOnInsert: {
              eventKey: input.eventKey,
              recipientKey: input.recipientKey,
              roles: input.roles,
              severity: input.severity,
              status: 'PENDING',
              attempts: 0,
            },
          },
          { upsert: true },
        );
      } catch (err) {
        if (!isDuplicateKey(err)) throw err;
      }
    },

    async listDeliveries(eventKey) {
      const rows = await AuditAlertDelivery.find({ eventKey }).lean<
        Array<Record<string, unknown>>
      >();
      return rows.map(deliveryRecord);
    },

    async claimDelivery({ eventKey, recipientKey, owner, now }) {
      const row = await AuditAlertDelivery.findOneAndUpdate(
        {
          eventKey,
          recipientKey,
          $or: [
            { status: { $in: ['PENDING', 'FAILED'] } },
            { status: 'SENDING', leaseUntil: { $lte: now } },
          ],
        },
        {
          $set: {
            status: 'SENDING',
            leaseOwner: owner,
            leaseUntil: new Date(now.getTime() + 60_000),
            lastAttemptAt: now,
          },
          $inc: { attempts: 1 },
        },
        { returnDocument: 'after' },
      ).lean<Record<string, unknown> | null>();
      return row != null;
    },

    async completeDelivery({ eventKey, recipientKey, outcome }) {
      const accepted = outcome.status === 'ACCEPTED';
      const set: Record<string, unknown> = {
        status: outcome.status,
        lastAttemptAt: outcome.at,
        nextAttemptAt: null,
      };
      const unset: Record<string, 1> = { leaseOwner: 1, leaseUntil: 1 };
      if (accepted) {
        set.acceptedAt = outcome.at;
        set.confirmedAt = null;
        set.provider = outcome.provider ?? null;
        set.providerMessageId = outcome.providerMessageId ?? null;
        unset.lastErrorCode = 1;
      } else {
        set.lastErrorCode = outcome.errorCode ?? 'DELIVERY_FAILED';
      }

      await AuditAlertDelivery.updateOne(
        { eventKey, recipientKey, status: 'SENDING' },
        { $set: set, $unset: unset },
      );
    },
  };
}

/**
 * Test store with the same semantics. It is deliberately not a cache: each call reads the same
 * maps, so a dispatcher that is re-entered sees the previous state exactly as a restart would.
 */
export function createMemoryAuditAlertStore(): AuditAlertStore & {
  snapshot(): { state: AuditAlertStateRecord; deliveries: AuditAlertDeliveryRecord[] };
} {
  let state = emptyAuditAlertState();
  let leaseUntil: Date | null = null;
  const deliveries = new Map<string, AuditAlertDeliveryRecord>();

  const mapKey = (eventKey: string, recipientKey: string) => `${eventKey}\u0000${recipientKey}`;

  return {
    async acquireLease(owner, now, ttlMs) {
      if (leaseUntil && leaseUntil.getTime() > now.getTime()) return false;
      leaseUntil = new Date(now.getTime() + Math.max(1_000, ttlMs));
      void owner;
      return true;
    },

    async releaseLease() {
      leaseUntil = null;
    },

    async readState() {
      return cloneState(state);
    },

    async writeState(next) {
      state = cloneState(next);
    },

    async ensureDelivery(input) {
      const key = mapKey(input.eventKey, input.recipientKey);
      if (deliveries.has(key)) return;
      deliveries.set(key, {
        eventKey: input.eventKey,
        recipientKey: input.recipientKey,
        roles: [...input.roles],
        severity: input.severity,
        status: 'PENDING',
        attempts: 0,
        lastAttemptAt: null,
        nextAttemptAt: null,
        acceptedAt: null,
        confirmedAt: null,
        provider: null,
        providerMessageId: null,
        lastErrorCode: null,
      });
    },

    async listDeliveries(eventKey) {
      return [...deliveries.values()]
        .filter((delivery) => delivery.eventKey === eventKey)
        .map(cloneDelivery);
    },

    async claimDelivery({ eventKey, recipientKey, now }) {
      const delivery = deliveries.get(mapKey(eventKey, recipientKey));
      if (!delivery) return false;
      if (delivery.status === 'ACCEPTED' || delivery.status === 'CONFIRMED') return false;
      if (
        delivery.status === 'SENDING' &&
        delivery.leaseUntil &&
        delivery.leaseUntil.getTime() > now.getTime()
      ) {
        return false;
      }
      delivery.status = 'SENDING';
      delivery.attempts += 1;
      delivery.lastAttemptAt = new Date(now);
      delivery.leaseUntil = new Date(now.getTime() + 60_000);
      return true;
    },

    async completeDelivery({ eventKey, recipientKey, outcome }) {
      const delivery = deliveries.get(mapKey(eventKey, recipientKey));
      if (!delivery || delivery.status !== 'SENDING') return;
      delivery.status = outcome.status;
      delivery.lastAttemptAt = new Date(outcome.at);
      delivery.nextAttemptAt = null;
      delivery.leaseUntil = null;
      if (outcome.status === 'ACCEPTED') {
        delivery.acceptedAt = new Date(outcome.at);
        delivery.confirmedAt = null;
        delivery.provider = outcome.provider ?? null;
        delivery.providerMessageId = outcome.providerMessageId ?? null;
        delivery.lastErrorCode = null;
      } else {
        delivery.lastErrorCode = outcome.errorCode ?? 'DELIVERY_FAILED';
      }
    },

    snapshot() {
      return {
        state: cloneState(state),
        deliveries: [...deliveries.values()].map(cloneDelivery),
      };
    },
  };
}

/**
 * Mark a previously accepted row as provider-confirmed. The send path never calls this: a Brevo
 * 2xx proves acceptance only. A future transactional-webhook handler can call it with the provider
 * message id; until then `confirmedAt` and the `CONFIRMED` status remain unused.
 */
export async function confirmAuditAlertDelivery({
  eventKey,
  recipientKey,
  at = new Date(),
}: {
  eventKey: string;
  recipientKey: string;
  at?: Date;
}): Promise<boolean> {
  const result = await AuditAlertDelivery.updateOne(
    { eventKey, recipientKey, status: 'ACCEPTED' },
    { $set: { status: 'CONFIRMED', confirmedAt: at } },
  );
  return result.modifiedCount > 0;
}

export default {
  auditAlertRecipientKey,
  confirmAuditAlertDelivery,
  createMemoryAuditAlertStore,
  createMongoAuditAlertStore,
  emptyAuditAlertState,
};
