// Bounded durable recovery-fence evidence.
//
// The lease is the mutex; the fence record is best-effort evidence. A driver
// write that never settles must not keep the recovery pass (or the scheduler's
// `running` guard) alive, and a delayed write must not overwrite or delete newer
// evidence. These cases use a stubbed model write so they are database-free.

import { it } from 'node:test';
import assert from 'node:assert/strict';

import RecoveryFence from '../src/models/recoveryFence.model.ts';
import {
  clearPersistedRecoveryFence,
  DEFAULT_RECOVERY_FENCE_WRITE_TIMEOUT_MS,
  persistRetainedRecoveryFence,
  recoveryFenceSnapshot,
  resetRecoveryFence,
} from '../src/services/recoveryFence.service.ts';

const evidence = {
  abandonedReaper: 'ledger-audits',
  abandonedAt: new Date(Date.now() - 2_500).toISOString(),
  drainMs: 2_001,
  leaseOwner: 'fence-test-owner',
  leaseToken: 'fence-test-token',
  leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
};

it('bounds a hung fence persistence and keeps local evidence', async () => {
  const original = RecoveryFence.updateOne;
  let filter;
  let options;
  RecoveryFence.updateOne = (_filter, _update, updateOptions) => {
    filter = _filter;
    options = updateOptions;
    return new Promise(() => {});
  };
  resetRecoveryFence();

  try {
    const startedAt = Date.now();
    await assert.rejects(
      persistRetainedRecoveryFence(evidence, { timeoutMs: 25 }),
      (err) =>
        err?.name === 'RecoveryFenceWriteTimeoutError' &&
        /exceeded 25ms/.test(err.message),
    );
    const elapsedMs = Date.now() - startedAt;

    assert.ok(elapsedMs >= 20 && elapsedMs < 1_000, `unexpected elapsed ${elapsedMs}ms`);
    assert.equal(options?.maxTimeMS, 25, 'the server-side write must share the deadline');
    assert.ok(filter?.$or, 'an older delayed write must not replace newer evidence');
    assert.equal(recoveryFenceSnapshot().state, 'fenced');
    assert.equal(recoveryFenceSnapshot().abandonedReaper, 'ledger-audits');
  } finally {
    RecoveryFence.updateOne = original;
    resetRecoveryFence();
  }
});

it('bounds a hung fence clear and scopes it to evidence present at pass start', async () => {
  const original = RecoveryFence.deleteOne;
  const before = new Date();
  let filter;
  let options;
  RecoveryFence.deleteOne = (_filter, deleteOptions) => {
    filter = _filter;
    options = deleteOptions;
    return new Promise(() => {});
  };

  try {
    const startedAt = Date.now();
    await assert.rejects(
      clearPersistedRecoveryFence({ timeoutMs: 25, before }),
      (err) =>
        err?.name === 'RecoveryFenceWriteTimeoutError' &&
        /exceeded 25ms/.test(err.message),
    );
    const elapsedMs = Date.now() - startedAt;

    assert.ok(elapsedMs >= 20 && elapsedMs < 1_000, `unexpected elapsed ${elapsedMs}ms`);
    assert.equal(options?.maxTimeMS, 25, 'the server-side delete must share the deadline');
    assert.equal(filter?._id, 'integrity-recovery');
    assert.deepEqual(filter?.abandonedAt, { $lte: before });
  } finally {
    RecoveryFence.deleteOne = original;
  }
});

it('keeps the default fence deadline bounded', () => {
  assert.equal(DEFAULT_RECOVERY_FENCE_WRITE_TIMEOUT_MS, 2_000);
});
