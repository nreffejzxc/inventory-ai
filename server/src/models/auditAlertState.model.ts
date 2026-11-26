import mongoose from 'mongoose';

const { Schema } = mongoose;

/** One system-wide alert state; audit health is not tenant-scoped. */
export const AUDIT_ALERT_STATE_ID = 'audit-alert';

/**
 * Durable notification state.
 *
 * The dispatcher previously kept `notified` in a module variable, so a restart forgot whether an
 * alert had already been sent and two serving instances could both send. This single document is
 * the cross-instance state: severity, the current event key, the repeat/retry cadence and a short
 * lease that makes only one process deliver a given event at a time.
 *
 * `eventKey` is created before the first send and kept while the event is being delivered or
 * retried. The delivery ledger uses it as the idempotency key, so a restart resumes the same
 * event instead of creating a second one.
 */
const auditAlertStateSchema = new Schema(
  {
    _id: {
      type: String,
      required: true,
    },
    severity: {
      type: String,
      enum: ['P1', 'P2', 'P3'],
      default: null,
    },
    conditionSince: {
      type: Date,
      default: null,
    },
    eventKey: {
      type: String,
      trim: true,
      maxlength: 200,
      default: null,
    },
    eventType: {
      type: String,
      enum: ['ALERT', 'RECOVERY'],
      default: null,
    },
    lastNotifiedAt: {
      type: Date,
      default: null,
    },
    lastAttemptAt: {
      type: Date,
      default: null,
    },
    retryAttempts: {
      type: Number,
      default: 0,
      min: 0,
    },
    nextAttemptAt: {
      type: Date,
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
  { collection: 'audit_alert_state', timestamps: true, versionKey: false },
);

// A lease scan is the only cross-instance query; keep it bounded.
auditAlertStateSchema.index({ leaseUntil: 1 });

const AuditAlertState = mongoose.model('AuditAlertState', auditAlertStateSchema);

export default AuditAlertState;
