// Child-process crash injection for the four audit producer boundaries and the
// four direct-ledger boundaries.
//
// The harness is a real process termination, not a simulated deletion: a child
// writes the durable state and exits 86 before the normal hand-off, then the
// parent runs the real repair/flush functions and verifies the marker state and
// exactly one AuditLog row wherever recovery is possible.

import 'dotenv/config';

import { after, it } from 'node:test';
import assert from 'node:assert/strict';

import { DATABASE_NAMES } from '../src/config/env.ts';
import { disconnectDb, ensureDb } from './helpers.mjs';
import { dbSuite } from './testEnv.mjs';
import { runAuditCrashHarness } from '../scripts/audit-crash-harness.mjs';

const dbOk = await ensureDb();

after(async () => {
  await disconnectDb();
});

dbSuite('AUDIT CRASH — child-process boundaries', dbOk, () => {
  it('★ leaves exactly one audit after each recoverable process death', async () => {
    const results = await runAuditCrashHarness({ database: DATABASE_NAMES.test });
    const byCase = new Map(results.map((result) => [result.case, result]));

    assert.equal(results.length, 8);
    assert.deepEqual(results.map((result) => result.case), [
      'import-commit',
      'movement-enqueued',
      'po-receipt',
      'audit-in-flight',
      'direct-ledger-before-insert',
      'direct-ledger-after-insert',
      'direct-ledger-before-confirmation',
      'direct-ledger-after-confirmation',
    ]);
    for (const caseName of [
      'import-commit',
      'movement-enqueued',
      'po-receipt',
      'audit-in-flight',
      'direct-ledger-after-insert',
      'direct-ledger-before-confirmation',
      'direct-ledger-after-confirmation',
    ]) {
      const result = byCase.get(caseName);
      assert.equal(result.childExitCode, 86, `${caseName} must die abruptly`);
      assert.equal(result.audits, 1, `${caseName} must leave one audit`);
    }

    const beforeInsert = byCase.get('direct-ledger-before-insert');
    assert.equal(beforeInsert.childExitCode, 86);
    assert.equal(beforeInsert.audits, 0, 'nothing is recoverable before the ledger insert');
    assert.deepEqual(beforeInsert.ledger, { present: false, confirmed: false });

    const afterInsert = byCase.get('direct-ledger-after-insert');
    assert.deepEqual(afterInsert.ledger, { present: true, confirmed: true });
    assert.equal(afterInsert.summaries.repaired, 1, 'the real repair inserts the missing audit');

    const beforeConfirmation = byCase.get('direct-ledger-before-confirmation');
    assert.deepEqual(beforeConfirmation.ledger, { present: true, confirmed: true });
    assert.equal(beforeConfirmation.summaries.confirmed, 1, 'the real repair confirms the late audit');

    const afterConfirmation = byCase.get('direct-ledger-after-confirmation');
    assert.deepEqual(afterConfirmation.ledger, { present: true, confirmed: true });
    assert.equal(afterConfirmation.summaries.scanned, 0, 'a confirmed direct audit is not rescanned');
  });
});
