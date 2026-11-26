// Recovery-pass deadlines. A reaper that rejects was already contained; one
// that never settles was not. These tests pin the pass-level, lease-acquisition
// and per-job bounds without a database, using injected dependencies exactly as
// the scheduler does.
//
// The hung case is the regression that mattered: the scheduler's single-flight
// guard stayed set and the lease heartbeat kept renewing, so a stuck scan could
// stop recovery indefinitely while every visible signal looked healthy.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_RECOVERY_JOB_TIMEOUT_MS,
  DEFAULT_RECOVERY_PASS_TIMEOUT_MS,
  recoveryLeaseDisposition,
  runRecoveryJob,
  runRecoveryStep,
  startRecoveryPassWatchdog,
  withRecoveryTimeout,
} from '../src/services/recoveryWatchdog.ts';
import { runIntegrityRecoveryPass } from '../src/services/recoveryScheduler.ts';

const here = path.dirname(fileURLToPath(import.meta.url));

function silentLogger() {
  const lines = [];
  return {
    lines,
    log: (message) => lines.push(`log:${message}`),
    error: (message) => lines.push(`error:${message}`),
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe('recovery job deadlines', () => {
  it('uses a fast reaper result without timing it out', async () => {
    const logger = silentLogger();
    const result = await runRecoveryJob({
      label: 'transfer',
      run: async () => ({ scanned: 2, completed: 1 }),
      timeoutMs: 1_000,
      logger,
    });

    assert.equal(result.outcome, 'ok');
    assert.deepEqual(result.value, { scanned: 2, completed: 1 });
    assert.deepEqual(logger.lines, []);
  });

  it('returns a slow reaper that still fits inside its deadline', async () => {
    const logger = silentLogger();
    const startedAt = Date.now();
    const result = await runRecoveryJob({
      label: 'PO claim',
      run: async () => {
        await sleep(60);
        return { scanned: 3 };
      },
      timeoutMs: 1_000,
      logger,
    });

    assert.equal(result.outcome, 'ok');
    assert.deepEqual(result.value, { scanned: 3 });
    assert.ok(Date.now() - startedAt >= 50);
    assert.deepEqual(logger.lines, []);
  });

  it('cancels a hung reaper at the deadline and logs one bounded line', async () => {
    const logger = silentLogger();
    const startedAt = Date.now();
    let context;
    const result = await runRecoveryJob({
      label: 'transfer',
      run: (received) => {
        context = received;
        return new Promise(() => {});
      },
      timeoutMs: 40,
      logger,
    });

    assert.equal(result.outcome, 'timeout');
    assert.equal(result.value, null);
    assert.ok(Date.now() - startedAt < 1_000, 'the deadline, not the reaper, must end the wait');
    assert.ok(context.signal instanceof AbortSignal);
    assert.equal(context.signal.aborted, true, 'the timed-out operation must be aborted');
    assert.ok(context.maxTimeMS > 0, 'the reaper must receive a server-side query budget');
    assert.equal(logger.lines.length, 1);
    assert.match(logger.lines[0], /transfer pass exceeded its \d+ms deadline/);
    assert.doesNotMatch(logger.lines[0], /never|forever|hang/i);
  });

  it('applies a read deadline through the query method, not a projection', () => {
    const calls = [];
    const query = {
      maxTimeMS(ms) {
        calls.push(ms);
        return this;
      },
    };
    assert.equal(withRecoveryTimeout(query, { maxTimeMS: 123 }), query);
    assert.deepEqual(calls, [123]);
    assert.deepEqual(withRecoveryTimeout(query, {}), query);
    assert.deepEqual(calls, [123], 'an unspecified deadline must not call the query method');
  });

  it('does not run a late write after the signal aborts', async () => {
    let writes = 0;
    const result = await runRecoveryStep({
      run: async ({ signal }) => {
        await sleep(40);
        if (!signal.aborted) writes += 1;
        return { scanned: 1 };
      },
      timeoutMs: 15,
    });

    assert.equal(result.outcome, 'timeout');
    await sleep(60);
    assert.equal(writes, 0, 'a timed-out reaper must observe the abort before writing');
  });

  it('contains a late rejection after a timeout instead of leaking it', async () => {
    const result = await runRecoveryStep({
      run: async () => {
        await sleep(40);
        throw new Error('late query failure');
      },
      timeoutMs: 15,
    });

    assert.equal(result.outcome, 'timeout');
    // Let the losing promise settle. An unhandled rejection would fail this test
    // process; a handled one leaves the timeout result unchanged.
    await sleep(60);
  });

  it('contains a rejected reaper as an error, not a rejected pass', async () => {
    const logger = silentLogger();
    const result = await runRecoveryJob({
      label: 'movement receipt',
      run: async () => {
        throw new Error('scan failed');
      },
      timeoutMs: 1_000,
      logger,
    });

    assert.equal(result.outcome, 'error');
    assert.equal(result.value, null);
    assert.equal(logger.lines.length, 1);
    assert.match(logger.lines[0], /movement receipt pass failed: scan failed/);
  });

  it('does not start a reaper once the pass budget is exhausted', async () => {
    let calls = 0;
    let fakeNow = 1_000;
    const logger = silentLogger();
    const deadline = startRecoveryPassWatchdog({
      timeoutMs: 100,
      now: () => fakeNow,
    });
    fakeNow += 250;

    const result = await runRecoveryJob({
      label: 'PO claim',
      run: async () => {
        calls += 1;
        return { scanned: 1 };
      },
      timeoutMs: 1_000,
      deadline,
      logger,
    });

    deadline.dispose();
    assert.equal(result.outcome, 'deadline');
    assert.equal(result.value, null);
    assert.equal(calls, 0, 'an exhausted pass must not start another scan');
    assert.match(logger.lines[0], /pass skipped: the pass budget is exhausted/);
  });

  it('caps a job by the remaining pass budget, not only its own timeout', async () => {
    const logger = silentLogger();
    const deadline = startRecoveryPassWatchdog({ timeoutMs: 40 });
    const startedAt = Date.now();

    const result = await runRecoveryJob({
      label: 'transfer',
      run: () => new Promise(() => {}),
      timeoutMs: 10_000,
      deadline,
      logger,
    });

    deadline.dispose();
    assert.equal(result.outcome, 'timeout');
    assert.ok(Date.now() - startedAt < 1_000);
    assert.match(logger.lines[0], /exceeded its \d+ms deadline/);
  });
});

describe('recovery pass watchdog', () => {
  it('expires once, reports elapsed time and reports no remaining budget', async () => {
    const seen = [];
    const deadline = startRecoveryPassWatchdog({
      timeoutMs: 20,
      onExpire: (elapsed) => seen.push(elapsed),
    });

    await sleep(60);
    assert.equal(deadline.expired, true);
    assert.equal(deadline.remainingMs(), 0);
    assert.equal(seen.length, 1);
    assert.ok(seen[0] >= 15);

    await sleep(20);
    assert.equal(seen.length, 1, 'the watchdog must not fire twice');
    deadline.dispose();
  });

  it('stays silent after dispose', async () => {
    let calls = 0;
    const deadline = startRecoveryPassWatchdog({
      timeoutMs: 20,
      onExpire: () => {
        calls += 1;
      },
    });
    deadline.dispose();

    await sleep(50);
    assert.equal(calls, 0);
    assert.equal(deadline.expired, false);
  });

  it('keeps a throwing onExpire callback from escaping the timer', async () => {
    const deadline = startRecoveryPassWatchdog({
      timeoutMs: 10,
      onExpire: () => {
        throw new Error('watchdog callback failed');
      },
    });

    await sleep(40);
    assert.equal(deadline.expired, true);
    deadline.dispose();
  });
});

describe('recovery lease disposition', () => {
  it('releases after jobs that finished, even when one failed', () => {
    assert.equal(recoveryLeaseDisposition(['ok', 'error', 'ok']), 'release');
  });

  it('lets the lease expire after a timeout or an exhausted budget', () => {
    assert.equal(recoveryLeaseDisposition(['ok', 'timeout', 'ok']), 'expire');
    assert.equal(recoveryLeaseDisposition(['deadline', 'ok', 'ok']), 'expire');
  });
});

describe('lease acquisition deadline', () => {
  it('returns a lease-timeout skip instead of waiting for a hung lease query', async () => {
    let reapers = 0;
    const logger = silentLogger();
    const startedAt = Date.now();

    const result = await runIntegrityRecoveryPass({
      isConnected: () => true,
      acquireLease: () => new Promise(() => {}),
      passTimeoutMs: 40,
      jobTimeoutMs: 10_000,
      logger,
      recoverTransfers: async () => {
        reapers += 1;
        return { scanned: 0, completed: 0, compensated: 0, flagged: 0, failed: 0 };
      },
      recoverClaims: async () => {
        reapers += 1;
        return { scanned: 0, released: 0, undone: 0, receipted: 0, flagged: 0, failed: 0 };
      },
      recoverMovements: async () => {
        reapers += 1;
        return { scanned: 0, completed: 0, flagged: 0, blocked: 0, failed: 0 };
      },
    });

    assert.equal(result.skipped, 'lease-timeout');
    assert.equal(result.lease?.acquired, false);
    assert.equal(reapers, 0, 'no reaper may start without a lease');
    assert.ok(Date.now() - startedAt < 1_000, 'the pass budget, not the query, must end the wait');
    assert.equal(typeof result.durationMs, 'number');
    assert.ok(logger.lines.some((line) => /lease acquisition did not finish/.test(line)));
  });

  it('leaves the lease to expire after a reaper timeout and still runs the remaining reapers', async () => {
    let releases = 0;
    let claimsRan = 0;
    let movementsRan = 0;
    let transferContext;
    let claimContext;
    let movementContext;
    let lateTransferWrite = false;
    const logger = silentLogger();
    const lease = {
      owner: 'test-owner',
      token: 'test-token',
      acquiredAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
      renew: async () => true,
      release: async () => {
        releases += 1;
        return true;
      },
    };

    const result = await runIntegrityRecoveryPass({
      isConnected: () => true,
      acquireLease: async () => lease,
      jobTimeoutMs: 30,
      passTimeoutMs: 500,
      logger,
      recoverTransfers: (context) => {
        transferContext = context;
        return new Promise((resolve) => {
          context.signal.addEventListener('abort', () => {
            setTimeout(() => {
              if (!context.signal.aborted) lateTransferWrite = true;
            }, 10);
            resolve({ scanned: 0, completed: 0, compensated: 0, flagged: 0, failed: 0 });
          });
        });
      },
      recoverClaims: async (context) => {
        claimContext = context;
        claimsRan += 1;
        return { scanned: 0, released: 0, undone: 0, receipted: 0, flagged: 0, failed: 0 };
      },
      recoverMovements: async (context) => {
        movementContext = context;
        movementsRan += 1;
        return { scanned: 0, completed: 0, flagged: 0, blocked: 0, failed: 0 };
      },
    });

    assert.deepEqual(result.timedOut, ['transfers']);
    assert.equal(claimsRan, 1, 'a timed-out job must not stop the remaining jobs');
    assert.equal(movementsRan, 1);
    assert.equal(transferContext.signal.aborted, true);
    assert.ok(transferContext.maxTimeMS > 0);
    assert.ok(claimContext.maxTimeMS > 0);
    assert.ok(movementContext.maxTimeMS > 0);
    assert.equal(lateTransferWrite, false);
    assert.equal(releases, 0, 'a timed-out reaper may still be running; the lease must expire');
    assert.equal(result.lease?.acquired, true);
    assert.ok(logger.lines.some((line) => /lease is left to expire/.test(line)));
  });

  it('still propagates a lease acquisition error', async () => {
    const logger = silentLogger();

    await assert.rejects(
      runIntegrityRecoveryPass({
        isConnected: () => true,
        acquireLease: async () => {
          throw new Error('lease query failed');
        },
        logger,
      }),
      /lease query failed/,
    );
  });
});

describe('scheduler wiring', () => {
  it('gives lease acquisition and every reaper a deadline and never releases a lease after a timeout', () => {
    const source = readFileSync(
      path.join(here, '..', 'src', 'services', 'recoveryScheduler.ts'),
      'utf8',
    );

    assert.match(source, /startRecoveryPassWatchdog\(/);
    assert.match(source, /runRecoveryStep\(\{/);
    assert.match(source, /runRecoveryJob\(\{/);
    assert.match(source, /recoveryLeaseDisposition\(outcomes\)/);
    assert.match(source, /skipped: 'lease-timeout'/);
    assert.match(source, /DEFAULT_RECOVERY_JOB_TIMEOUT_MS/);
    assert.match(source, /DEFAULT_RECOVERY_PASS_TIMEOUT_MS/);
    assert.match(source, /maxTimeMS, signal/);
    assert.match(source, /heartbeatController\.abort\(\)/);
    assert.match(source, /recoverTransfers\(context\)/);
    assert.match(source, /recoverClaims\(context\)/);
    assert.match(source, /recoverMovements\(context\)/);
    assert.ok(
      DEFAULT_RECOVERY_JOB_TIMEOUT_MS > 0 && DEFAULT_RECOVERY_PASS_TIMEOUT_MS > 0,
      'the exported defaults must be usable budgets',
    );
  });

  it('passes maxTimeMS into lease queries and checks the abort signal in every reaper', () => {
    const lease = readFileSync(
      path.join(here, '..', 'src', 'services', 'integrityRecoveryLease.service.ts'),
      'utf8',
    );
    assert.match(lease, /maxTimeMS/);
    assert.match(lease, /leaseQueryOptions/);

    for (const file of [
      'stockTransferRecovery.service.ts',
      'purchaseOrderClaimRecovery.service.ts',
      'stockMovementReceiptRecovery.service.ts',
    ]) {
      const source = readFileSync(path.join(here, '..', 'src', 'services', file), 'utf8');
      assert.match(source, /signal\?\.aborted/, `${file} must stop between rows after abort`);
      assert.match(source, /maxTimeMS/, `${file} must pass a server-side query budget`);
    }

    const inventory = readFileSync(
      path.join(here, '..', 'src', 'services', 'inventory.service.ts'),
      'utf8',
    );
    assert.match(
      inventory,
      /async function replayMovementReceipt\([\s\S]*?RecoveryQueryOptions/,
      'the movement replay must accept the recovery context',
    );
    assert.match(
      inventory,
      /withRecoveryTimeout\(\s*InventoryTransaction\.findOne/,
      'movement reads must apply the deadline as a query option',
    );
    assert.match(
      inventory,
      /async function recordMovement\([\s\S]*?throwIfRecoveryAborted\(options\.signal\);[\s\S]*?InventoryTransaction\.create\(/,
      'the replay ledger write must be guarded by the abort signal',
    );
    assert.match(
      inventory,
      /const txn = await InventoryTransaction\.create\([\s\S]*?throwIfRecoveryAborted\(options\.signal\);\s*try \{[\s\S]*?await enqueueMovementAudit\(txn/,
      'the durable audit hand-off must not start after the ledger write crosses the deadline',
    );
    assert.match(
      inventory,
      /await deliverAuditOutboxRow\(outbox\._id, \{ signal: options\.signal \}\)/,
      'the normal path must deliver its enqueued audit with the recovery signal',
    );
  });

  it('removes a movement hand-off when its ledger is compensated', () => {
    for (const file of [
      'purchase-orders.service.ts',
      'purchaseOrderClaimRecovery.service.ts',
    ]) {
      const source = readFileSync(path.join(here, '..', 'src', 'services', file), 'utf8');
      assert.match(
        source,
        /discardMovementAudit\(/,
        `${file} must clear the durable audit hand-off with the compensated ledger`,
      );
    }
  });

  it('never starts a recovery audit after the pass has been aborted', () => {
    const transfer = readFileSync(
      path.join(here, '..', 'src', 'services', 'stockTransferRecovery.service.ts'),
      'utf8',
    );
    const claims = readFileSync(
      path.join(here, '..', 'src', 'services', 'purchaseOrderClaimRecovery.service.ts'),
      'utf8',
    );
    const movements = readFileSync(
      path.join(here, '..', 'src', 'services', 'stockMovementReceiptRecovery.service.ts'),
      'utf8',
    );

    assert.equal(
      [...transfer.matchAll(/throwIfRecoveryAborted\(options\.signal\);\s*try \{\s*await recordAudit\(/g)].length,
      1,
      'every transfer recovery audit must be immediately guarded',
    );
    assert.equal(
      [...claims.matchAll(/throwIfRecoveryAborted\(signal\);\s*await recordAudit\(/g)].length,
      3,
      'every PO-claim recovery audit must be immediately guarded',
    );
    assert.equal(
      [...movements.matchAll(/throwIfRecoveryAborted\(signal\);\s*await auditRecovery\(/g)].length,
      1,
      'every movement-receipt recovery audit must be immediately guarded',
    );
  });
});
