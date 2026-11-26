import mongoose from 'mongoose';

const { Schema } = mongoose;

/**
 * One durable audit intent embedded in the document whose business change it
 * describes. The intent is written in the SAME update as the change, so a
 * process death after the commit leaves a recoverable record instead of a
 * missing audit row. The outbox dedupe key includes `eventId`, which makes
 * replaying an intent safe even after the outbox row was already delivered.
 */
export const auditIntentSchema = new Schema(
  {
    eventId: {
      type: String,
      required: [true, 'eventId is required'],
      trim: true,
      maxlength: 64,
    },
    action: {
      type: String,
      required: [true, 'action is required'],
      trim: true,
      maxlength: 64,
    },
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    metadata: {
      type: Schema.Types.Mixed,
    },
    createdAt: {
      type: Date,
      required: [true, 'createdAt is required'],
      default: Date.now,
    },
  },
  { _id: false }
);

export type AuditIntent = {
  eventId: string;
  action: string;
  userId?: mongoose.Types.ObjectId;
  metadata?: unknown;
  createdAt: Date;
};
