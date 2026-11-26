// PO fixture cleanup safety.
//
// The command is intentionally dry-run by default. These tests pin the two
// boundaries that matter before any deletion:
//
//   1. selection requires the seeder marker plus the fixture number convention,
//      so a genuine legacy order in the same tenant is never selected; and
//   2. the apply filter re-checks the marker/number/tenant after the earlier
//      read, while the target and confirmation guards refuse before connecting.
//
// The child-process guard cases use a deliberately unreachable URI. A refused
// case must fail with the guard message, not a connection error.

import { it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildPoFixtureDeleteFilter,
  selectPoFixtures,
} from '../scripts/cleanup-po-fixtures.mjs';
import {
  PAID20_PO_PREFIX,
  PO_FIXTURE_NOTE,
  ROLE_TEST_PO_PREFIX,
  ROLE_TEST_TENANT_NAME,
} from '../src/services/purchaseOrderCurrencyAudit.service.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(here, '..');
const cleanupScript = path.join(serverRoot, 'scripts', 'cleanup-po-fixtures.mjs');
const fakeDevelopmentUri = 'mongodb://127.0.0.1:1/inventoryai_dev_db';

function runCleanup(args, overrides) {
  const result = spawnSync(process.execPath, [cleanupScript, ...args], {
    cwd: serverRoot,
    env: {
      ...process.env,
      TEST_MODE: '',
      NODE_ENV: 'development',
      MONGODB_URI: fakeDevelopmentUri,
      MONGODB_DB_NAME: 'inventoryai_dev_db',
      CLEANUP_CONFIRM: '',
      CLEANUP_DB_CONFIRM: '',
      ...overrides,
    },
    encoding: 'utf8',
    timeout: 15_000,
  });
  return {
    ...result,
    output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
  };
}

it('selects only marked PAID20/ROLE TEST orders and keeps legacy orders out', () => {
  const performanceBusinessId = 'perf-business';
  const roleBusinessId = 'role-business';
  const otherBusinessId = 'other-business';
  const businessNameById = new Map([
    [performanceBusinessId, 'rak gears'],
    [roleBusinessId, ROLE_TEST_TENANT_NAME],
    [otherBusinessId, 'A genuine tenant'],
  ]);
  const candidates = [
    {
      id: 'paid20-fixture',
      businessId: performanceBusinessId,
      number: `${PAID20_PO_PREFIX}00001`,
      notes: PO_FIXTURE_NOTE,
    },
    {
      id: 'role-fixture',
      businessId: roleBusinessId,
      number: `${ROLE_TEST_PO_PREFIX}00001`,
      notes: PO_FIXTURE_NOTE,
    },
    {
      id: 'legacy-in-fixture-tenant',
      businessId: performanceBusinessId,
      number: 'PO-LEGACY-00001',
      notes: PO_FIXTURE_NOTE,
    },
    {
      id: 'role-prefix-outside-fixture-tenant',
      businessId: otherBusinessId,
      number: `${ROLE_TEST_PO_PREFIX}00001`,
      notes: PO_FIXTURE_NOTE,
    },
    {
      id: 'unmarked-paid20',
      businessId: performanceBusinessId,
      number: `${PAID20_PO_PREFIX}00002`,
      notes: 'A genuine supplier order',
    },
    {
      id: 'missing-role-business',
      businessId: 'missing-business',
      number: `${ROLE_TEST_PO_PREFIX}00002`,
      notes: PO_FIXTURE_NOTE,
    },
  ];

  const { selected, byFixture } = selectPoFixtures(candidates, businessNameById);

  assert.deepEqual(
    selected.map((order) => order.id),
    ['paid20-fixture', 'role-fixture'],
  );
  assert.deepEqual(byFixture, { PAID20_PERFORMANCE: 1, ROLE_TEST: 1 });
  assert.equal(selected[0].fixture, 'PAID20_PERFORMANCE');
  assert.equal(selected[1].fixture, 'ROLE_TEST');
  assert.equal(
    selected.some((order) => order.id === 'legacy-in-fixture-tenant'),
    false,
    'the seeder marker alone must never select a legacy-numbered order',
  );
  assert.equal(
    selected.some((order) => order.id === 'role-prefix-outside-fixture-tenant'),
    false,
    'a ROLE prefix outside its named fixture tenant is not selected',
  );
  assert.equal(selected.some((order) => order.id === 'unmarked-paid20'), false);
  assert.equal(selected.some((order) => order.id === 'missing-role-business'), false);
});

it('re-checks marker, number and role tenant in the delete filter', () => {
  const { selected } = selectPoFixtures(
    [
      {
        _id: 'paid20-id',
        businessId: 'perf-business',
        number: `${PAID20_PO_PREFIX}00001`,
        notes: PO_FIXTURE_NOTE,
      },
      {
        _id: 'role-id',
        businessId: 'role-business',
        number: `${ROLE_TEST_PO_PREFIX}00001`,
        notes: PO_FIXTURE_NOTE,
      },
    ],
    new Map([
      ['perf-business', 'rak gears'],
      ['role-business', ROLE_TEST_TENANT_NAME],
    ]),
  );
  const filter = buildPoFixtureDeleteFilter(selected);

  assert.equal(filter.notes, PO_FIXTURE_NOTE);
  assert.deepEqual(filter.$or[0]._id.$in, ['paid20-id']);
  assert.equal(filter.$or[0].number.$regex, `^${PAID20_PO_PREFIX}`);
  assert.deepEqual(filter.$or[1]._id.$in, ['role-id']);
  assert.equal(filter.$or[1].number.$regex, `^${ROLE_TEST_PO_PREFIX}`);
  assert.deepEqual(filter.$or[1].businessId.$in, ['role-business']);
});

it('prints help without requiring a database or confirmation', () => {
  const result = runCleanup(['--help'], {
    CLEANUP_CONFIRM: '',
    MONGODB_URI: 'mongodb://127.0.0.1:1/not-used',
  });
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /DRY RUN by default/);
  assert.match(result.output, /CLEANUP_DB_CONFIRM/);
});

it('refuses a dry run without CLEANUP_CONFIRM before connecting', () => {
  const result = runCleanup(['--dry-run'], { CLEANUP_CONFIRM: '' });
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /set CLEANUP_CONFIRM=cleanup:po-fixtures/);
  assert.doesNotMatch(result.output, /ECONNREFUSED|MongoServerSelectionError/);
});

it('refuses the test database before connecting', () => {
  const result = runCleanup(['--dry-run'], {
    NODE_ENV: 'test',
    MONGODB_URI: 'mongodb://127.0.0.1:1/inventoryai_test_db',
    MONGODB_DB_NAME: 'inventoryai_test_db',
    CLEANUP_CONFIRM: 'cleanup:po-fixtures',
  });
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /not the development database/);
  assert.doesNotMatch(result.output, /ECONNREFUSED|MongoServerSelectionError/);
});

it('refuses production before connecting', () => {
  const result = runCleanup(['--dry-run'], {
    NODE_ENV: 'production',
    MONGODB_URI: 'mongodb://127.0.0.1:1/inventoryai_prod_db',
    MONGODB_DB_NAME: 'inventoryai_prod_db',
    CLEANUP_CONFIRM: 'cleanup:po-fixtures',
  });
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /NODE_ENV=production/);
  assert.doesNotMatch(result.output, /ECONNREFUSED|MongoServerSelectionError/);
});

it('requires the typed database confirmation for --apply before connecting', () => {
  const missing = runCleanup(['--apply'], {
    CLEANUP_CONFIRM: 'cleanup:po-fixtures',
    CLEANUP_DB_CONFIRM: '',
  });
  assert.equal(missing.status, 1, missing.output);
  assert.match(missing.output, /--apply requires CLEANUP_DB_CONFIRM=inventoryai_dev_db/);
  assert.doesNotMatch(missing.output, /ECONNREFUSED|MongoServerSelectionError/);

  const wrong = runCleanup(['--apply'], {
    CLEANUP_CONFIRM: 'cleanup:po-fixtures',
    CLEANUP_DB_CONFIRM: 'inventoryai_test_db',
  });
  assert.equal(wrong.status, 1, wrong.output);
  assert.match(wrong.output, /--apply requires CLEANUP_DB_CONFIRM=inventoryai_dev_db/);
  assert.doesNotMatch(wrong.output, /ECONNREFUSED|MongoServerSelectionError/);
});
