// `npm run cleanup:po-fixtures` — DRY RUN by default.
//
// Remove ONLY purchase orders classified as disposable fixtures by
// `audit:po-currency`: the exact seeder marker plus the PAID20 or ROLE TEST
// number convention. It never runs automatically, never touches a genuine
// legacy order, and never reaches production:
//
//   CLEANUP_CONFIRM=cleanup:po-fixtures npm run cleanup:po-fixtures
//
// Review the counts, then apply explicitly:
//
//   CLEANUP_CONFIRM=cleanup:po-fixtures CLEANUP_DB_CONFIRM=inventoryai_dev_db \
//     npm run cleanup:po-fixtures -- --apply
//
// `assertSafeTarget` refuses production and the test database and requires the
// resolved development database. `--apply` additionally requires the database
// name to be typed out. Deleting a fixture PO removes the purchase_orders rows
// only; products, inventory, ledger rows and accounts are left alone, so this is
// not a substitute for the tenant teardown commands. Nothing here executes on
// import.

import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';

import env from '../src/config/env.ts';
import Business from '../src/models/business.model.ts';
import PurchaseOrder from '../src/models/purchaseOrder.model.ts';
import {
  classifyPoFixture,
  PAID20_PO_PREFIX,
  PO_FIXTURE_NOTE,
  ROLE_TEST_PO_PREFIX,
} from '../src/services/purchaseOrderCurrencyAudit.service.ts';
import { SeedSafetyError, assertSafeTarget } from './perf/lib.mjs';

const COMMAND = 'cleanup:po-fixtures';
const CONFIRM_PHRASE = COMMAND;

const USAGE = `Remove disposable PO currency fixtures (DRY RUN by default).

Usage:
  CLEANUP_CONFIRM=${CONFIRM_PHRASE} npm run ${COMMAND}
  CLEANUP_CONFIRM=${CONFIRM_PHRASE} CLEANUP_DB_CONFIRM=<database> \\
    npm run ${COMMAND} -- --apply

Only orders carrying the seeder marker AND a PAID20/ROLE TEST number are
selected. No genuine legacy order is eligible. Development only; production
and the test database are refused.
`;

function fail(message) {
  console.error(`[${COMMAND}] ${message}`);
  process.exit(1);
}

/**
 * Pure selection, shared by the command and its unit test. A candidate must
 * still pass `classifyPoFixture` after the database query; the query is only a
 * bounded prefilter. The returned `fixture` is the classification used by the
 * apply filter below.
 */
export function selectPoFixtures(candidates, businessNameById) {
  const selected = [];
  const byFixture = { PAID20_PERFORMANCE: 0, ROLE_TEST: 0 };
  for (const order of candidates) {
    const fixture = classifyPoFixture({
      notes: order.notes,
      number: order.number,
      businessName: businessNameById.get(String(order.businessId)),
    });
    if (!fixture) continue;
    selected.push({ ...order, fixture });
    byFixture[fixture] += 1;
  }
  return { selected, byFixture };
}

/**
 * Re-check the fixture markers at delete time. The selected ids came from an
 * earlier read; a concurrent edit that turns one of them into a genuine order
 * must not be swept up by `--apply`. ROLE TEST rows additionally stay scoped to
 * the fixture tenant id.
 */
export function buildPoFixtureDeleteFilter(selected) {
  const paid20 = selected
    .filter((order) => order.fixture === 'PAID20_PERFORMANCE')
    .map((order) => order._id);
  const roleTest = selected.filter((order) => order.fixture === 'ROLE_TEST');
  return {
    notes: PO_FIXTURE_NOTE,
    $or: [
      {
        _id: { $in: paid20 },
        number: { $regex: `^${PAID20_PO_PREFIX}` },
      },
      {
        _id: { $in: roleTest.map((order) => order._id) },
        number: { $regex: `^${ROLE_TEST_PO_PREFIX}` },
        businessId: { $in: [...new Set(roleTest.map((order) => order.businessId))] },
      },
    ],
  };
}

/**
 * Apply the reviewed selection through the hardened filter. `beforeDelete` is a
 * test seam used to edit a selected row after it has been read but before the
 * delete, proving the re-check excludes it. It is never supplied by the CLI.
 *
 * `stillEligible` is the only failure signal: it counts selected rows that
 * remain AND still match the filter (a failed delete or a concurrent row that
 * stayed eligible). A row edited after selection remains in `remaining` but is
 * reported as reclassified/skipped, not as a failed deletion.
 */
export async function applyPoFixtureCleanup(
  selected,
  { beforeDelete, model = PurchaseOrder } = {},
) {
  if (selected.length === 0) {
    return { deletedCount: 0, remaining: 0, reclassified: 0, stillEligible: 0 };
  }
  const filter = buildPoFixtureDeleteFilter(selected);
  if (beforeDelete) await beforeDelete(selected);
  const deleted = await model.deleteMany(filter);
  const ids = selected.map((order) => order._id);
  const remainingRows = await model.find({ _id: { $in: ids } })
    .select('_id')
    .lean();
  const stillEligible = await model.countDocuments({
    ...filter,
    _id: { $in: ids },
  });
  return {
    deletedCount: deleted.deletedCount ?? 0,
    remaining: remainingRows.length,
    reclassified: Math.max(0, remainingRows.length - stillEligible),
    stillEligible,
  };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(USAGE);
    return;
  }
  const unknown = args.filter((arg) => arg !== '--apply' && arg !== '--dry-run');
  if (unknown.length > 0) {
    fail(`unknown argument(s): ${unknown.join(' ')}. Nothing was deleted.`);
  }
  const apply = args.includes('--apply');

  try {
    assertSafeTarget(env, COMMAND, {
      confirmPhrase: CONFIRM_PHRASE,
      confirmEnvVar: 'CLEANUP_CONFIRM',
      what: 'deleted',
    });
  } catch (err) {
    if (err instanceof SeedSafetyError) fail(err.message);
    fail(err?.message ?? String(err));
  }

  if (apply && process.env.CLEANUP_DB_CONFIRM !== env.mongodbDbName) {
    fail(
      `--apply requires CLEANUP_DB_CONFIRM=${env.mongodbDbName} so the database is named. ` +
        'Nothing was deleted.',
    );
  }

  console.log(`[${COMMAND}] database : ${env.mongodbDbName}`);
  console.log(`[${COMMAND}] mode     : ${apply ? 'APPLY' : 'DRY RUN — nothing will be deleted'}`);

  await mongoose.connect(env.mongodbUri, {
    dbName: env.mongodbDbName,
    autoIndex: false,
    autoCreate: false,
  });

  try {
    const candidates = await PurchaseOrder.find({
      notes: PO_FIXTURE_NOTE,
      $or: [
        { number: { $regex: `^${PAID20_PO_PREFIX}` } },
        { number: { $regex: `^${ROLE_TEST_PO_PREFIX}` } },
      ],
    })
      .select('_id businessId number notes')
      .lean();

    const businessIds = [...new Set(candidates.map((order) => String(order.businessId)))];
    const businesses = await Business.find({ _id: { $in: businessIds } })
      .select('name')
      .lean();
    const businessNameById = new Map(
      businesses.map((business) => [String(business._id), business.name ?? '']),
    );

    const { selected, byFixture } = selectPoFixtures(candidates, businessNameById);

    console.log(
      `[${COMMAND}] selected : ${selected.length} ` +
        `(PAID20=${byFixture.PAID20_PERFORMANCE} ROLE_TEST=${byFixture.ROLE_TEST})`,
    );
    if (selected.length === 0) {
      console.log(`[${COMMAND}] nothing to clean — no classified fixture PO exists.`);
      return;
    }
    if (!apply) {
      console.log(
        `[${COMMAND}] DRY RUN — would delete ${selected.length} purchase_orders row(s); ` +
          'nothing was deleted.',
      );
      console.log(
        `[${COMMAND}] review with: npm run audit:po-currency -- --format=json`,
      );
      return;
    }

    const applied = await applyPoFixtureCleanup(selected);
    console.log(
      `[${COMMAND}] APPLIED  : deleted=${applied.deletedCount} remaining=${applied.remaining}` +
        (applied.reclassified > 0 ? ` skipped=${applied.reclassified}` : ''),
    );
    if (applied.stillEligible !== 0) {
      fail(
        `${applied.stillEligible} selected fixture PO(s) still match the delete filter. ` +
          'Inspect before re-running; no further deletion is attempted by this process.',
      );
    }
    console.log(
      `[${COMMAND}] note     : products, inventory, ledger rows and accounts were not changed.`,
    );
  } finally {
    await mongoose.disconnect().catch(() => {});
  }
}

if (path.resolve(process.argv[1] ?? '') === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch(async (err) => {
    await mongoose.disconnect().catch(() => {});
    if (err instanceof SeedSafetyError) fail(err.message);
    fail(err?.message ?? String(err));
  });
}
