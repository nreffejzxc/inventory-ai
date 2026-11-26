import mongoose from 'mongoose';

const { Schema } = mongoose;

/**
 * Durable evidence of a retained recovery lease. The lease in
 * `integrity_recovery_leases` is the mutex; this record only explains WHY it was
 * retained and which abandoned stage owns the fence. It is deliberately a
 * separate collection so clearing/deleting evidence can never release the lease.
 *
 * The fixed `_id` makes this a singleton. It is retained after the owning process
 * exits, survives a restart, and is readable by every serving instance. A later
 * pass clears it only after acquiring the lease, so stale evidence can be
 * recognised by comparing `leaseToken` with the current lease.
 */
const recoveryFenceSchema = new Schema(
  {
    _id: { type: String, required: true },
    abandonedReaper: { type: String, required: true },
    abandonedAt: { type: Date, required: true },
    drainMs: { type: Number, required: true, min: 0 },
    leaseOwner: { type: String, required: true },
    leaseToken: { type: String, required: true },
    leaseExpiresAt: { type: Date, required: true },
  },
  { collection: 'integrity_recovery_fences', versionKey: false, timestamps: true },
);

const RecoveryFence = mongoose.model('RecoveryFence', recoveryFenceSchema);

export default RecoveryFence;