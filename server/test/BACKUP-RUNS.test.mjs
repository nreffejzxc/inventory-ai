// The retention summary as the record writer stores it.
//
// WHY THIS EXISTS. `summarizeRetention` in `scripts/backup/cloudSync.mjs` returns `executedAt` as an
// ISO string, and `scripts/backup-daily.mjs` hands that object straight to the run record, in
// process, with no JSON round trip. The normaliser accepted only a `Date`, so every stored cleanup
// lost its time: the counts, the expired list and the confirmed deletions were right, and the console
// printed "Executed: —" beside them. These tests pin both shapes, with no database and no network.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { normaliseRetention } from '../src/services/backupRuns.service.ts';

const EXECUTED_AT = '2026-12-14T07:33:44.000Z';

/** The object `summarizeRetention` produces for a verified destination. */
function summary(overrides = {}) {
  return {
    maxAgeDays: 7,
    remote: 'r2:inventoryai-backups/backups',
    archivesBefore: 12,
    archivesAfter: 10,
    expired: ['inventoryai_prod_db-20261207T071950Z.tar.gz.gpg'],
    deleted: ['inventoryai_prod_db-20261207T071950Z.tar.gz.gpg'],
    failed: [],
    executedAt: EXECUTED_AT,
    ...overrides,
  };
}

describe('the retention summary the run record stores', () => {
  it('keeps the ISO string the backup runner sends', () => {
    const stored = normaliseRetention(summary());
    assert.notEqual(stored, null);
    assert.equal(stored.executedAt, EXECUTED_AT);
    assert.equal(stored.maxAgeDays, 7);
    assert.equal(stored.archivesBefore, 12);
    assert.equal(stored.archivesAfter, 10);
    assert.deepEqual(stored.deleted, ['inventoryai_prod_db-20261207T071950Z.tar.gz.gpg']);
  });

  it('still accepts a Date, which is what a stored row hands back', () => {
    const stored = normaliseRetention(summary({ executedAt: new Date(EXECUTED_AT) }));
    assert.equal(stored?.executedAt, EXECUTED_AT);
  });

  it('refuses a value that is not a time instead of inventing one', () => {
    assert.equal(normaliseRetention(summary({ executedAt: 'not a time' }))?.executedAt, null);
    assert.equal(normaliseRetention(summary({ executedAt: '' }))?.executedAt, null);
    assert.equal(normaliseRetention(summary({ executedAt: null }))?.executedAt, null);
  });

  it('refuses the near-misses the date engine would accept', () => {
    // `new Date('2026')`, `new Date('0')` and `new Date('12/14/2026')` are all real instants to the
    // engine. Accepting them would print a cleanup time for a value that never named one.
    for (const value of ['2026', '0', '12/14/2026', '2026-12-14']) {
      assert.equal(
        normaliseRetention(summary({ executedAt: value }))?.executedAt,
        null,
        `expected ${JSON.stringify(value)} to be refused`,
      );
    }
  });

  it('accepts the second-precision form as well as milliseconds', () => {
    const stored = normaliseRetention(summary({ executedAt: '2026-12-14T07:33:44Z' }));
    assert.equal(stored?.executedAt, '2026-12-14T07:33:44.000Z');
  });

  it('records no cleanup at all when there is no summary to record', () => {
    assert.equal(normaliseRetention(null), null);
    assert.equal(normaliseRetention(summary({ maxAgeDays: 0 })), null);
    assert.equal(normaliseRetention('7'), null);
  });
});
