// Durable mutation audit intents.
//
// A product/reference/PO mutation and its audit hand-off are separate writes.
// The intent embedded in the business document closes the crash window between
// the commit and the outbox row. These tests pin the two properties that make
// the recovery safe: one committed intent becomes exactly one audit, and a
// replay never appends a second one.

import 'dotenv/config';

import mongoose from 'mongoose';
import { after, before, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  startServer,
  makeApi,
  createTracker,
  registerOwner,
  uniqueName,
  disconnectDb,
} from './support.mjs';
import { dbSuite } from './testEnv.mjs';
import AuditLog from '../src/models/auditLog.model.ts';
import AuditOutbox from '../src/models/auditOutbox.model.ts';
import Product from '../src/models/product.model.ts';
import PurchaseOrder from '../src/models/purchaseOrder.model.ts';
import { AUDIT_ACTIONS, AUDIT_ENTITY_TYPES } from '../src/constants/audit.ts';
import { recoverAuditIntents } from '../src/services/auditIntent.service.ts';
import { recoverStalePurchaseOrderClaims } from '../src/services/purchaseOrderClaimRecovery.service.ts';

const { ObjectId } = mongoose.Types;
const oid = (id) => new ObjectId(String(id));

const { dbOk, baseUrl, server } = await startServer();
const api = makeApi(baseUrl);
const tracker = createTracker(dbOk);

let owner;

async function newReference(path, label) {
  const res = await api('POST', path, {
    token: owner.token,
    body: { name: uniqueName(label) },
  });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res.json;
}

async function newProduct() {
  const res = await api('POST', '/api/products', {
    token: owner.token,
    body: { currency: 'PHP', name: uniqueName('INTENT-P') },
  });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res.json;
}

async function newPo({ supplierId, locationId, productId }) {
  const res = await api('POST', '/api/purchase-orders', {
    token: owner.token,
    body: {
      supplierId,
      locationId,
      items: [{ productId, quantityOrdered: 5 }],
    },
  });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res.json;
}

async function auditCount(action, filter = {}) {
  return AuditLog.countDocuments({ businessId: oid(owner.businessId), action, ...filter });
}

function probeIntent(action, metadata) {
  return {
    eventId: new ObjectId().toHexString(),
    action,
    userId: oid(owner.userId),
    metadata,
    createdAt: new Date(),
  };
}

after(async () => {
  await tracker.cleanup();
  if (server) await new Promise((resolve) => server.close(resolve));
  await disconnectDb();
});

dbSuite('AUDIT — durable mutation intents', dbOk, () => {
  before(async () => {
    owner = await registerOwner(api, tracker);
  });

  it('commits product, reference and PO audits with no leftover intent', async () => {
    const category = await newReference('/api/categories', 'INTENT-C');
    const location = await newReference('/api/locations', 'INTENT-L');
    const supplier = await newReference('/api/suppliers', 'INTENT-S');
    const product = await newProduct();

    const updated = await api('PATCH', `/api/products/${product.id}`, {
      token: owner.token,
      body: { name: uniqueName('INTENT-P-updated') },
    });
    assert.equal(updated.status, 200, JSON.stringify(updated.json));

    const archived = await api('POST', `/api/products/${product.id}/archive`, {
      token: owner.token,
    });
    assert.equal(archived.status, 200, JSON.stringify(archived.json));

    const categoryUpdated = await api('PATCH', `/api/categories/${category.id}`, {
      token: owner.token,
      body: { name: uniqueName('INTENT-C-updated') },
    });
    assert.equal(categoryUpdated.status, 200, JSON.stringify(categoryUpdated.json));
    const categoryArchived = await api('POST', `/api/categories/${category.id}/archive`, {
      token: owner.token,
    });
    assert.equal(categoryArchived.status, 200, JSON.stringify(categoryArchived.json));
    const categoryRestored = await api('POST', `/api/categories/${category.id}/restore`, {
      token: owner.token,
    });
    assert.equal(categoryRestored.status, 200, JSON.stringify(categoryRestored.json));
    const locationUpdated = await api('PATCH', `/api/locations/${location.id}`, {
      token: owner.token,
      body: { description: 'intent coverage' },
    });
    assert.equal(locationUpdated.status, 200, JSON.stringify(locationUpdated.json));
    const supplierUpdated = await api('PATCH', `/api/suppliers/${supplier.id}`, {
      token: owner.token,
      body: { description: 'intent coverage' },
    });
    assert.equal(supplierUpdated.status, 200, JSON.stringify(supplierUpdated.json));

    const poProduct = await newProduct();
    const po = await newPo({
      supplierId: supplier.id,
      locationId: location.id,
      productId: poProduct.id,
    });
    const poUpdated = await api('PATCH', `/api/purchase-orders/${po.id}`, {
      token: owner.token,
      body: { notes: 'intent coverage' },
    });
    assert.equal(poUpdated.status, 200, JSON.stringify(poUpdated.json));
    const issued = await api('POST', `/api/purchase-orders/${po.id}/issue`, {
      token: owner.token,
    });
    assert.equal(issued.status, 200, JSON.stringify(issued.json));
    const canceled = await api('POST', `/api/purchase-orders/${po.id}/cancel`, {
      token: owner.token,
    });
    assert.equal(canceled.status, 200, JSON.stringify(canceled.json));

    assert.equal(
      await auditCount(AUDIT_ACTIONS.CATEGORY_CREATED, { entityId: category.id }),
      1
    );
    assert.equal(
      await auditCount(AUDIT_ACTIONS.CATEGORY_UPDATED, { entityId: category.id }),
      2,
      'rename plus restore each append one update audit'
    );
    assert.equal(
      await auditCount(AUDIT_ACTIONS.CATEGORY_ARCHIVED, { entityId: category.id }),
      1
    );
    assert.equal(
      await auditCount(AUDIT_ACTIONS.LOCATION_CREATED, { entityId: location.id }),
      1
    );
    assert.equal(
      await auditCount(AUDIT_ACTIONS.LOCATION_UPDATED, { entityId: location.id }),
      1
    );
    assert.equal(
      await auditCount(AUDIT_ACTIONS.SUPPLIER_CREATED, { entityId: supplier.id }),
      1
    );
    assert.equal(
      await auditCount(AUDIT_ACTIONS.SUPPLIER_UPDATED, { entityId: supplier.id }),
      1
    );
    assert.equal(
      await auditCount(AUDIT_ACTIONS.PRODUCT_CREATED, { entityId: product.id }),
      1
    );
    assert.equal(
      await auditCount(AUDIT_ACTIONS.PRODUCT_UPDATED, { entityId: product.id }),
      1
    );
    assert.equal(
      await auditCount(AUDIT_ACTIONS.PRODUCT_ARCHIVED, { entityId: product.id }),
      1
    );
    assert.equal(
      await auditCount(AUDIT_ACTIONS.PURCHASE_ORDER_CREATED, { entityId: po.id }),
      1
    );
    assert.equal(
      await auditCount(AUDIT_ACTIONS.PURCHASE_ORDER_UPDATED, { entityId: po.id }),
      1
    );
    assert.equal(
      await auditCount(AUDIT_ACTIONS.PURCHASE_ORDER_ISSUED, { entityId: po.id }),
      1
    );
    assert.equal(
      await auditCount(AUDIT_ACTIONS.PURCHASE_ORDER_CANCELED, { entityId: po.id }),
      1
    );

    const storedProduct = await Product.findById(product.id).select('auditIntents').lean();
    const storedPo = await PurchaseOrder.findById(po.id).select('auditIntents').lean();
    assert.deepEqual(storedProduct.auditIntents, []);
    assert.deepEqual(storedPo.auditIntents, []);
  });

  it('replays a product/PO intent exactly once after a simulated crash', async () => {
    const product = await newProduct();
    const supplier = await newReference('/api/suppliers', 'INTENT-S2');
    const location = await newReference('/api/locations', 'INTENT-L2');
    const po = await newPo({
      supplierId: supplier.id,
      locationId: location.id,
      productId: product.id,
    });

    const productIntent = probeIntent(AUDIT_ACTIONS.PRODUCT_UPDATED, {
      recoveryProbe: 'product',
    });
    const poIntent = probeIntent(AUDIT_ACTIONS.PURCHASE_ORDER_ISSUED, {
      recoveryProbe: 'po',
    });
    await Product.updateOne(
      { _id: oid(product.id), businessId: oid(owner.businessId) },
      { $push: { auditIntents: productIntent } }
    );
    await PurchaseOrder.updateOne(
      { _id: oid(po.id), businessId: oid(owner.businessId) },
      { $push: { auditIntents: poIntent } }
    );

    await recoverAuditIntents({ limit: 20 });
    await recoverAuditIntents({ limit: 20 });

    assert.equal(
      await auditCount(AUDIT_ACTIONS.PRODUCT_UPDATED, {
        entityId: product.id,
        'metadata.recoveryProbe': 'product',
      }),
      1,
      'replaying the product intent appends one audit, not two'
    );
    assert.equal(
      await auditCount(AUDIT_ACTIONS.PURCHASE_ORDER_ISSUED, {
        entityId: po.id,
        'metadata.recoveryProbe': 'po',
      }),
      1,
      'replaying the PO intent appends one audit, not two'
    );

    const storedProduct = await Product.findById(product.id).select('auditIntents').lean();
    const storedPo = await PurchaseOrder.findById(po.id).select('auditIntents').lean();
    assert.deepEqual(storedProduct.auditIntents, []);
    assert.deepEqual(storedPo.auditIntents, []);

    for (const [entityType, entityId, intent] of [
      [AUDIT_ENTITY_TYPES.PRODUCT, product.id, productIntent],
      [AUDIT_ENTITY_TYPES.PURCHASE_ORDER, po.id, poIntent],
    ]) {
      const row = await AuditOutbox.findOne({
        businessId: oid(owner.businessId),
        dedupeKey: `${entityType}:${entityId}:${intent.eventId}`,
      }).lean();
      assert.ok(row, 'the durable outbox row remains after the intent is cleared');
      assert.equal(row.status, 'DELIVERED');
    }
  });

  it('claim recovery writes its audit intent atomically with the release', async () => {
    const product = await newProduct();
    const supplier = await newReference('/api/suppliers', 'INTENT-S3');
    const location = await newReference('/api/locations', 'INTENT-L3');
    const po = await newPo({
      supplierId: supplier.id,
      locationId: location.id,
      productId: product.id,
    });
    const claimId = new ObjectId();
    await PurchaseOrder.updateOne(
      { _id: oid(po.id), businessId: oid(owner.businessId) },
      {
        $set: {
          status: 'OPEN',
          'items.0.quantityCommitted': 2,
        },
        $push: {
          claims: {
            _id: claimId,
            productId: oid(product.id),
            quantity: 2,
            createdBy: oid(owner.userId),
            phase: 'CLAIMED',
            createdAt: new Date(Date.now() - 60 * 60 * 1000),
          },
        },
      }
    );

    await Promise.all([
      recoverStalePurchaseOrderClaims({ olderThanMs: 60_000 }),
      recoverStalePurchaseOrderClaims({ olderThanMs: 60_000 }),
    ]);
    await recoverAuditIntents({ limit: 20 });

    const storedPo = await PurchaseOrder.findById(po.id);
    assert.equal(storedPo.claims.length, 0);
    assert.equal(storedPo.items[0].quantityCommitted, 0);
    assert.deepEqual(storedPo.auditIntents, []);
    assert.equal(
      await auditCount(AUDIT_ACTIONS.PURCHASE_ORDER_CLAIM_RECOVERED, {
        entityId: po.id,
        'metadata.claimId': String(claimId),
      }),
      1,
      'concurrent reapers append one recovery audit'
    );
    assert.equal(
      await AuditOutbox.countDocuments({
        businessId: oid(owner.businessId),
        action: AUDIT_ACTIONS.PURCHASE_ORDER_CLAIM_RECOVERED,
      }),
      1
    );
  });
});
