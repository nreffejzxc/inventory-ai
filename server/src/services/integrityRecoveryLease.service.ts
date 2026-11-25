import { randomUUID } from 'node:crypto';

import IntegrityRecoveryLease from '../models/integrityRecoveryLease.model.ts';

export const INTEGRITY_RECOVERY_LEASE_ID = 'integrity-recovery';
export const DEFAULT_INTEGRITY_RECOVERY_LEASE_MS = 10 * 60_000;

export type IntegrityRecoveryLeaseQueryOptions = {
  /** Server-side cap so a lease query cannot outlive the pass deadline. */
  maxTimeMS?: number;
  /** Lets an aborted pass stop a lease query that has not reached the server yet. */
  signal?: AbortSignal;
};

function leaseQueryOptions({
  maxTimeMS,
  signal,
}: IntegrityRecoveryLeaseQueryOptions = {}): IntegrityRecoveryLeaseQueryOptions {
  return {
    ...(maxTimeMS !== undefined ? { maxTimeMS } : {}),
    ...(signal ? { signal } : {}),
  };
}

export type IntegrityRecoveryLeaseHandle = {
  owner: string;
  token: string;
  acquiredAt: Date;
  expiresAt: Date;
  renew: (ttlMs?: number, options?: IntegrityRecoveryLeaseQueryOptions) => Promise<boolean>;
  release: (options?: IntegrityRecoveryLeaseQueryOptions) => Promise<boolean>;
};

function leaseExpiry(now: Date, ttlMs: number): Date {
  return new Date(now.getTime() + Math.max(30_000, Math.min(ttlMs, 60 * 60_000)));
}

function isDuplicateKey(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === 11000;
}

/**
 * Acquire the single recovery lease.
 *
 * The filter only matches a lease that has expired (or this exact token), so an
 * active owner is never overwritten. A concurrent insert loses on `_id` and is
 * reported as "not acquired", not as an error. An expired lease is taken over
 * immediately rather than waiting for MongoDB's TTL monitor.
 */
export async function acquireIntegrityRecoveryLease({
  owner,
  ttlMs = DEFAULT_INTEGRITY_RECOVERY_LEASE_MS,
  now = new Date(),
  token = randomUUID(),
  maxTimeMS,
  signal,
}: {
  owner: string;
  ttlMs?: number;
  now?: Date;
  token?: string;
  maxTimeMS?: number;
  signal?: AbortSignal;
}): Promise<IntegrityRecoveryLeaseHandle | null> {
  const expiresAt = leaseExpiry(now, ttlMs);
  let document;
  try {
    document = await IntegrityRecoveryLease.findOneAndUpdate(
      {
        _id: INTEGRITY_RECOVERY_LEASE_ID,
        $or: [{ expiresAt: { $lte: now } }, { token }],
      },
      {
        $set: { owner, token, acquiredAt: now, expiresAt },
      },
      {
        upsert: true,
        returnDocument: 'after',
        setDefaultsOnInsert: true,
        ...leaseQueryOptions({ maxTimeMS, signal }),
      }
    ).lean();
  } catch (err) {
    if (isDuplicateKey(err)) return null;
    throw err;
  }
  if (!document) return null;

  const handle: IntegrityRecoveryLeaseHandle = {
    owner,
    token,
    acquiredAt: now,
    expiresAt,
    async renew(ttl, options) {
      const refreshed = leaseExpiry(new Date(), ttl ?? ttlMs);
      const result = await IntegrityRecoveryLease.updateOne(
        { _id: INTEGRITY_RECOVERY_LEASE_ID, token },
        { $set: { expiresAt: refreshed } },
        leaseQueryOptions(options) as Parameters<typeof IntegrityRecoveryLease.updateOne>[2]
      );
      if (result.modifiedCount === 1) {
        handle.expiresAt = refreshed;
        return true;
      }
      return false;
    },
    async release(options) {
      // Owner-scoped: a stale process that wakes up after a takeover cannot
      // release the new owner's lease.
      const result = await IntegrityRecoveryLease.deleteOne(
        {
          _id: INTEGRITY_RECOVERY_LEASE_ID,
          token,
        },
        leaseQueryOptions(options) as Parameters<typeof IntegrityRecoveryLease.deleteOne>[1]
      );
      return result.deletedCount === 1;
    },
  };
  return handle;
}
