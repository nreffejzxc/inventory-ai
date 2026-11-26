// PO fixture cleanup against a disposable database.
//
// The production command refuses the test/development database unless it is the
// resolved development database. This suite therefore runs against a fresh
// `inventoryai_dev_db` name on the LOCAL disposable MongoDB at 127.0.0.1:27018,
// never the developer's development server or any production cluster. The
// database is dropped before and after each case.
//
// Two paths are covered:
//   1. the real `cleanup:po-fixtures --apply` child process deletes the reviewed
//      PAID20 + ROLE TEST fixtures and leaves a genuine legacy PO; and
//   2. the shared apply helper is called with a row changed after selection,
//      proving the delete-time recheck excludes it instead of sweeping it up.

import { after, before, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';

import { disconnectDb, ensureDb } from './helpers.mjs';
import { dbSuite } from './testEnv.mjs';
import Business from '../src/models/business.model.ts';
import PurchaseOrder from '../src/models/purchaseOrder.model.ts';
import {
  applyPoFixtureCleanup,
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
const DISPOSABLE_URI = 'mongodb://127.0.0.1:27018';
const DISPOSABLE_DB = 'inventoryai_dev_db';
const dbOk = await ensureDb();

let connection;

function disposableCollection(name) {
  return connection.db.collection(name);
}

function disposableModel(name) {
  const collection = disposableCollection(name);
  return {
    deleteMany: (filter) => collection.deleteMany(filter),
    countDocuments: (filter) => collection.countDocuments(filter),
    find: (filter) => ({
      select: () => ({
        lean: () => collection.find(filter, { projection: { _id: 1 } }).toArray(),
      }),
    }),
  };
}

async function resetDisposable() {
  if (!connection) return;
  await connection.dropDatabase();
}

async function seedFixtures({ includeChanged = true } = {}) {
  const performanceBusinessId = new mongoose.Types.ObjectId();
  const roleBusinessId = new mongoose.Types.ObjectId();
  const paid20Id = new mongoose.Types.ObjectId();
  const roleId = new mongoose.Types.ObjectId();
  const legacyId = new mongoose.Types.ObjectId();
  const changedId = new mongoose.Types.ObjectId();
  await disposableCollection(Business.collection.name).insertMany([
    { _id: performanceBusinessId, name: 'rak gears' },
    { _id: roleBusinessId, name: ROLE_TEST_TENANT_NAME },
  ]);
  await disposableCollection(PurchaseOrder.collection.name).insertMany([
    {
      _id: paid20Id,
      businessId: performanceBusinessId,
      number: `${PAID20_PO_PREFIX}DB-1`,
      notes: PO_FIXTURE_NOTE,
    },
    {
      _id: roleId,
      businessId: roleBusinessId,
      number: `${ROLE_TEST_PO_PREFIX}DB-1`,
      notes: PO_FIXTURE_NOTE,
    },
    {
      _id: legacyId,
      businessId: performanceBusinessId,
      number: 'PO-LEGACY-DB-1',
      notes: PO_FIXTURE_NOTE,
    },
    ...(includeChanged
      ? [{
          _id: changedId,
          businessId: performanceBusinessId,
          number: `${PAID20_PO_PREFIX}DB-CHANGED`,
          notes: PO_FIXTURE_NOTE,
        }]
      : []),
  ]);
  return { performanceBusinessId, roleBusinessId, paid20Id, roleId, legacyId, changedId };
}

function runCleanupApply() {
  return spawnSync(process.execPath, [cleanupScript, '--apply'], {
    cwd: serverRoot,
    env: {
      ...process.env,
      TEST_MODE: '',
      NODE_ENV: 'development',
      MONGODB_URI: DISPOSABLE_URI,
      MONGODB_DB_NAME: DISPOSABLE_DB,
      CLEANUP_CONFIRM: 'cleanup:po-fixtures',
      CLEANUP_DB_CONFIRM: DISPOSABLE_DB,
    },
    encoding: 'utf8',
    timeout: 20_000,
  });
}

before(async () => {
  if (!dbOk) return;
  connection = await mongoose
    .createConnection(DISPOSABLE_URI, { dbName: DISPOSABLE_DB })
    .asPromise();
  await resetDisposable();
});

after(async () => {
  if (connection) {
    await resetDisposable();
    await connection.close();
  }
  await disconnectDb();
});

dbSuite('CLEANUP PO FIXTURES — disposable database apply', dbOk, () => {
  it('★ --apply deletes the reviewed fixtures and keeps a genuine legacy PO', async () => {
    await resetDisposable();
    const ids = await seedFixtures({ includeChanged: false });
    const result = runCleanupApply();
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    assert.equal(result.status, 0, output);
    assert.match(output, /APPLIED\s+: deleted=2 remaining=0/);

    const remaining = await disposableCollection(PurchaseOrder.collection.name)
      .find({ _id: { $in: [ids.paid20Id, ids.roleId] } })
      .toArray();
    assert.equal(remaining.length, 0, 'both reviewed fixture types must be deleted');
    assert.equal(
      await disposableCollection(PurchaseOrder.collection.name).countDocuments({ _id: ids.legacyId }),
      1,
      'a genuine legacy PO in the same tenant must survive',
    );

  });

  it('★ excludes a row changed after selection through the delete-time filter', async () => {
    await resetDisposable();
    const ids = await seedFixtures();
    const poCollection = disposableCollection(PurchaseOrder.collection.name);
    const businessCollection = disposableCollection(Business.collection.name);
    const candidates = await poCollection
      .find({}, { projection: { _id: 1, businessId: 1, number: 1, notes: 1 } })
      .toArray();
    const businesses = await businessCollection
      .find({}, { projection: { _id: 1, name: 1 } })
      .toArray();
    const { selected } = selectPoFixtures(
      candidates,
      new Map(businesses.map((business) => [String(business._id), business.name ?? ''])),
    );
    assert.equal(selected.length, 3, 'two reviewed fixtures plus the changed candidate');

    const applied = await applyPoFixtureCleanup(selected, {
      model: disposableModel(PurchaseOrder.collection.name),
      beforeDelete: async () => {
        await poCollection.updateOne(
          { _id: ids.changedId },
          { $set: { notes: 'A genuine supplier order edited after selection' } },
        );
      },
    });

    assert.equal(applied.deletedCount, 2);
    assert.equal(applied.stillEligible, 0);
    assert.equal(applied.remaining, 1);
    assert.equal(applied.reclassified, 1);
    assert.equal(await poCollection.countDocuments({ _id: ids.changedId }), 1);
    assert.equal(await poCollection.countDocuments({ _id: ids.legacyId }), 1);
    assert.equal(await poCollection.countDocuments({ _id: ids.paid20Id }), 0);
    assert.equal(await poCollection.countDocuments({ _id: ids.roleId }), 0);
  });
});