import mongoose from 'mongoose';

const { Schema } = mongoose;

export const AUDIT_ALERT_DELIVERY_STATUSES = [
  'PENDING',
  'SENDING',
  'ACCEPTED',
  'CONFIRMED',
  'FAILED',
] as const;
export type AuditAlertDeliveryStatus = (typeof AUDIT_ALERT_DELIVERY_STATUSES)[number];

/**
 * The idempotency boundary, declared once so readiness and the rollout command
 * verify the exact index the dispatcher depends on. Without it a retry could
 * append a second row for the same event and recipient.
 */
export const AUDIT_ALERT_DELIVERY_UNIQUE_INDEX = {
  name: 'audit_alert_delivery_event_recipient',
  key: { eventKey: 1, recipientKey: 1 },
  unique: true,
} as const;

/**
 * Durable per-recipient delivery ledger.
 *
 * A unique `(eventKey, recipientKey)` row is the idempotency boundary: retrying an event updates
 * the same row instead of appending a second one. `recipientKey` is a SHA-256 digest of the
 * normalized address, never the address itself, so the ledger can be inspected without publishing
 * a mailbox. `ACCEPTED` means the mail provider returned a message id (provider acceptance), not
 * that a person received the message. `CONFIRMED` is reserved for a later provider event and is
 * never set by the send path; `confirmedAt` stays null until then.
 *
 * A row may carry several roles when two configured roles share one inbox. The dispatcher sends
 * one message per row, preserving the existing one-message-per-address behavior.
 */
const auditAlertDeliverySchema = new Schema(
  {
    eventKey: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    recipientKey: {
      type: String,
      required: true,
      trim: true,
      maxlength: 64,
    },
    roles: {
      type: [String],
      enum: ['owner', 'backup1', 'backup2'],
      required: true,
    },
    severity: {
      type: String,
      enum: ['P1', 'P2', 'P3', 'RECOVERED'],
      required: true,
    },
    status: {
      type: String,
      enum: AUDIT_ALERT_DELIVERY_STATUSES,
      default: 'PENDING',
      required: true,
    },
    attempts: {
      type: Number,
      default: 0,
      min: 0,
    },
    lastAttemptAt: {
      type: Date,
      default: null,
    },
    nextAttemptAt: {
      type: Date,
      default: null,
    },
    acceptedAt: {
      type: Date,
      default: null,
    },
    confirmedAt: {
      type: Date,
      default: null,
    },
    provider: {
      type: String,
      trim: true,
      maxlength: 50,
      default: null,
    },
    providerMessageId: {
      type: String,
      trim: true,
      maxlength: 200,
      default: null,
    },
    lastErrorCode: {
      type: String,
      trim: true,
      maxlength: 100,
      default: null,
    },
    leaseOwner: {
      type: String,
      trim: true,
      maxlength: 100,
      default: null,
    },
    leaseUntil: {
      type: Date,
      default: null,
    },
  },
  { collection: 'audit_alert_deliveries', timestamps: true },
);

auditAlertDeliverySchema.index(
  { ...AUDIT_ALERT_DELIVERY_UNIQUE_INDEX.key },
  { unique: true, name: AUDIT_ALERT_DELIVERY_UNIQUE_INDEX.name },
);
auditAlertDeliverySchema.index({ status: 1, lastAttemptAt: 1 });

const AuditAlertDelivery = mongoose.model('AuditAlertDelivery', auditAlertDeliverySchema);

export default AuditAlertDelivery;
