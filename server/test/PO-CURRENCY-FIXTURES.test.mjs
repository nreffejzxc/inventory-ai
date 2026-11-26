// PO currency fixture classification.
//
// The audit must not hide a genuine legacy order merely because it shares a
// tenant with disposable fixtures. Classification therefore requires the
// seeder marker AND the fixture's number convention. The DB-backed case proves
// the report keeps fixture and legacy findings in separate buckets.

import { it, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

import { dbSuite } from './testEnv.mjs';
import { ensureDb, disconnectDb } from './helpers.mjs';
import Business from '../src/models/business.model.ts';
import Product from '../src/models/product.model.ts';
import PurchaseOrder from '../src/models/purchaseOrder.model.ts';
import {
  PAID20_PO_PREFIX,
  PO_FIXTURE_NOTE,
  ROLE_TEST_PO_PREFIX,
  ROLE_TEST_TENANT_NAME,
  classifyPoFixture,
  purchaseOrderCurrencyReport,
} from '../src/services/purchaseOrderCurrencyAudit.service.ts';

const { ObjectId } = mongoose.Types;
const dbOk = await ensureDb();

after(async () => {
  await disconnectDb();
});

it('classifies only marked PAID20 and ROLE TEST fixture orders', () => {
  assert.equal(
    classifyPoFixture({
      notes: PO_FIXTURE_NOTE,
      number: `${PAID20_PO_PREFIX}00001`,
      businessName: 'rak gears',
    }),
    'PAID20_PERFORMANCE',
  );
  assert.equal(
    classifyPoFixture({
      notes: PO_FIXTURE_NOTE,
      number: `${ROLE_TEST_PO_PREFIX}00001`,
      businessName: ROLE_TEST_TENANT_NAME,
    }),
    'ROLE_TEST',
  );
});

it('does not classify a genuine order by tenant alone or by number alone', () => {
  assert.equal(
    classifyPoFixture({
      notes: PO_FIXTURE_NOTE,
      number: 'PO-LEGACY-00001',
      businessName: 'rak gears',
    }),
    null,
    'the seeder marker without the fixture number is not enough',
  );
  assert.equal(
    classifyPoFixture({
      notes: 'Genuine supplier order',
      number: `${PAID20_PO_PREFIX}00001`,
      businessName: 'rak gears',
    }),
    null,
    'the number convention without the seeder marker is not enough',
  );
  assert.equal(
    classifyPoFixture({
      notes: PO_FIXTURE_NOTE,
      number: `${ROLE_TEST_PO_PREFIX}00001`,
      businessName: 'A real tenant',
    }),
    null,
    'the ROLE TEST prefix outside its named tenant is not a fixture',
  );
  assert.equal(
    classifyPoFixture({
      notes: null,
      number: 'PO-1',
      businessName: ROLE_TEST_TENANT_NAME,
    }),
    null,
  );
});

dbSuite('PO CURRENCY FIXTURES — report separation', dbOk, () => {
  it('★ reports PAID20/ROLE TEST fixtures separately from genuine legacy findings', async () => {
    const perfBusinessId = new ObjectId();
    const roleBusinessId = new ObjectId();
    const realBusinessId = new ObjectId();
    const perfProductId = new ObjectId();
    const roleProductId = new ObjectId();
    const legacyProductId = new ObjectId();
    const okProductId = new ObjectId();
    const ids = [];

    try {
      await Business.collection.insertMany([
        { _id: perfBusinessId, name: 'rak gears', status: 'ACTIVE' },
        { _id: roleBusinessId, name: ROLE_TEST_TENANT_NAME, status: 'ACTIVE' },
        { _id: realBusinessId, name: 'Real tenant', status: 'ACTIVE' },
      ]);
      await Product.collection.insertMany([
        { _id: perfProductId, businessId: perfBusinessId, name: 'Perf product', status: 'ACTIVE' },
        { _id: roleProductId, businessId: roleBusinessId, name: 'Role product', status: 'ACTIVE' },
        { _id: legacyProductId, businessId: realBusinessId, name: 'Legacy product', status: 'ACTIVE' },
        { _id: okProductId, businessId: realBusinessId, name: 'Recorded product', status: 'ACTIVE', currency: 'PHP' },
      ]);

      const rows = [
        {
          businessId: perfBusinessId,
          number: `${PAID20_PO_PREFIX}00001`,
          notes: PO_FIXTURE_NOTE,
          currency: undefined,
          productId: perfProductId,
        },
        {
          businessId: roleBusinessId,
          number: `${ROLE_TEST_PO_PREFIX}00001`,
          notes: PO_FIXTURE_NOTE,
          currency: undefined,
          productId: roleProductId,
        },
        {
          businessId: perfBusinessId,
          number: 'PO-LEGACY-00001',
          notes: PO_FIXTURE_NOTE,
          currency: undefined,
          productId: perfProductId,
        },
        {
          businessId: realBusinessId,
          number: 'PO-REAL-00001',
          notes: 'A genuine supplier order',
          currency: undefined,
          productId: legacyProductId,
        },
        {
          businessId: realBusinessId,
          number: 'PO-OK-00001',
          notes: null,
          currency: 'PHP',
          productId: okProductId,
        },
      ];
      for (const row of rows) {
        const _id = new ObjectId();
        ids.push(_id);
        await PurchaseOrder.collection.insertOne({
          _id,
          businessId: row.businessId,
          number: row.number,
          notes: row.notes,
          currency: row.currency,
          supplierId: new ObjectId(),
          locationId: new ObjectId(),
          status: 'OPEN',
          items: [
            {
              productId: row.productId,
              productName: 'Fixture line',
              quantityOrdered: 1,
              quantityReceived: 0,
              quantityCommitted: 0,
            },
          ],
          claims: [],
          receipts: [],
        });
      }

      const perfReport = await purchaseOrderCurrencyReport({
        businessId: String(perfBusinessId),
      });
      assert.equal(perfReport.totalOrders, 2);
      assert.equal(perfReport.fixtureFindings, 1);
      assert.equal(perfReport.legacyFindings, 1);
      assert.equal(perfReport.fixtureCounts.PAID20_PERFORMANCE, 1);
      assert.equal(perfReport.fixtureCounts.ROLE_TEST, 0);
      assert.equal(perfReport.legacyCounts.PRODUCT_CURRENCY_MISSING, 1);
      assert.equal(perfReport.fixtureSamples.length, 1);
      assert.equal(perfReport.legacySamples.length, 1);
      assert.equal(perfReport.fixtureSamples[0].number, `${PAID20_PO_PREFIX}00001`);
      assert.equal(perfReport.legacySamples[0].number, 'PO-LEGACY-00001');
      assert.equal(perfReport.legacySamples[0].fixture, null);

      const roleReport = await purchaseOrderCurrencyReport({
        businessId: String(roleBusinessId),
      });
      assert.equal(roleReport.fixtureFindings, 1);
      assert.equal(roleReport.legacyFindings, 0);
      assert.equal(roleReport.fixtureCounts.ROLE_TEST, 1);

      const realReport = await purchaseOrderCurrencyReport({
        businessId: String(realBusinessId),
      });
      assert.equal(realReport.fixtureFindings, 0);
      assert.equal(realReport.legacyFindings, 1);
      assert.equal(realReport.ok, 1);
    } finally {
      await PurchaseOrder.deleteMany({ _id: { $in: ids } });
      await Product.deleteMany({ _id: { $in: [perfProductId, roleProductId, legacyProductId, okProductId] } });
      await Business.deleteMany({ _id: { $in: [perfBusinessId, roleBusinessId, realBusinessId] } });
    }
  });
});
