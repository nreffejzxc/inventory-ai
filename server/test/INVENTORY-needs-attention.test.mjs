// FW-01 follow-up — the combined inventory "needs attention" row filter.
//
// The Inventory screen shows one row per product/location. A product can be low
// at one location and healthy at another, so this filter must evaluate each row
// with that row's own availability and the product's minimum — never one summed
// product value. It also has to keep the usual business scope: another tenant's
// low row is invisible even though the predicate itself is row-local.
import { after, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  startServer,
  makeApi,
  createTracker,
  registerOwner,
  disconnectDb,
} from './support.mjs';
import { dbSuite } from './testEnv.mjs';
import Product from '../src/models/product.model.ts';
import Inventory from '../src/models/inventory.model.ts';
import Location from '../src/models/location.model.ts';

const { dbOk, baseUrl, server } = await startServer();
const api = makeApi(baseUrl);
const tracker = createTracker(dbOk);

after(async () => {
  await tracker.cleanup();
  if (server) await new Promise((resolve) => server.close(resolve));
  await disconnectDb();
});

async function product(businessId, name, minimumStock) {
  return Product.create({ businessId, name, minimumStock, currency: 'PHP' });
}

async function row(businessId, productId, locationId, quantity) {
  return Inventory.create({ businessId, productId, locationId, quantity });
}

dbSuite('INVENTORY needsAttention row filter', dbOk, () => {
  it('returns every low or out row, keeps locations separate, counts exactly and isolates tenants', async () => {
    const owner = await registerOwner(api, tracker);
    const other = await registerOwner(api, tracker);
    const businessId = owner.businessId;

    const front = await Location.create({ businessId, name: 'Attention Front' });
    const back = await Location.create({ businessId, name: 'Attention Back' });
    const otherLocation = await Location.create({ businessId: other.businessId, name: 'Foreign Store' });

    // Same product: low at Front (2 <= min 3), healthy at Back (20 > 3).
    // This is the multi-location case that a summed product-level filter would
    // incorrectly call healthy everywhere.
    const split = await product(businessId, 'Attention Split', 3);
    await row(businessId, split._id, front._id, 2);
    await row(businessId, split._id, back._id, 20);

    // Empty at Front: out, and still included in the combined view.
    const empty = await product(businessId, 'Attention Empty', 2);
    await row(businessId, empty._id, front._id, 0);

    // Healthy at Front: must not appear.
    const healthy = await product(businessId, 'Attention Healthy', 2);
    await row(businessId, healthy._id, front._id, 10);

    // Low at Back only: proves the filter is not silently restricted to Front.
    const backLow = await product(businessId, 'Attention Back Low', 4);
    await row(businessId, backLow._id, back._id, 1);

    // Another tenant's low row must not leak into the caller's count.
    const foreignLow = await product(other.businessId, 'Foreign Attention Row', 5);
    await row(other.businessId, foreignLow._id, otherLocation._id, 1);

    const all = await api('GET', '/api/inventory?needsAttention=true&limit=100', {
      token: owner.token,
    });
    assert.equal(all.status, 200, JSON.stringify(all.json));
    assert.equal(all.json.total, 3, 'split@front + empty@front + backLow@back');
    assert.deepEqual(
      all.json.items.map((item) => item.product.name).sort(),
      ['Attention Back Low', 'Attention Empty', 'Attention Split'].sort(),
    );
    assert.ok(
      all.json.items.every((item) => item.isLowStock || item.isOutOfStock),
      'every returned row carries a low/out state',
    );
    assert.ok(
      all.json.items.every((item) => item.product.name !== 'Attention Healthy'),
      'a healthy row is not part of the combined filter',
    );
    assert.ok(
      all.json.items.every((item) => item.product.name !== 'Foreign Attention Row'),
      'a row from another tenant is never returned or counted',
    );

    // The same product is low at Front and healthy at Back, so the location
    // filter must choose the row, not the product's summed availability.
    const frontOnly = await api(
      'GET',
      `/api/inventory?needsAttention=true&locationId=${front._id}&limit=100`,
      { token: owner.token },
    );
    assert.equal(frontOnly.status, 200, JSON.stringify(frontOnly.json));
    assert.equal(frontOnly.json.total, 2, 'split@front and empty@front');
    assert.deepEqual(
      frontOnly.json.items.map((item) => item.product.name).sort(),
      ['Attention Empty', 'Attention Split'].sort(),
    );

    const backOnly = await api(
      'GET',
      `/api/inventory?needsAttention=true&locationId=${back._id}&limit=100`,
      { token: owner.token },
    );
    assert.equal(backOnly.status, 200, JSON.stringify(backOnly.json));
    assert.equal(backOnly.json.total, 1);
    assert.equal(backOnly.json.items[0].product.name, 'Attention Back Low');

    // Searching the split product finds only its low row, not its healthy row.
    const searched = await api(
      'GET',
      '/api/inventory?needsAttention=true&q=Attention%20Split&limit=100',
      { token: owner.token },
    );
    assert.equal(searched.status, 200, JSON.stringify(searched.json));
    assert.equal(searched.json.total, 1);
    assert.equal(searched.json.items[0].location.name, 'Attention Front');

    // The total is over the full filtered set, not the page size.
    const page1 = await api('GET', '/api/inventory?needsAttention=true&limit=2&page=1', {
      token: owner.token,
    });
    assert.equal(page1.status, 200, JSON.stringify(page1.json));
    assert.equal(page1.json.total, 3);
    assert.equal(page1.json.items.length, 2);
    assert.equal(page1.json.totalPages, 2);

    const page2 = await api('GET', '/api/inventory?needsAttention=true&limit=2&page=2', {
      token: owner.token,
    });
    assert.equal(page2.status, 200, JSON.stringify(page2.json));
    assert.equal(page2.json.total, 3);
    assert.equal(page2.json.items.length, 1);

    // Combining with outOfStock is an intersection, not a union: the explicit
    // out flag still narrows the combined attention set to the empty row.
    const outOnly = await api(
      'GET',
      '/api/inventory?needsAttention=true&outOfStock=true&limit=100',
      { token: owner.token },
    );
    assert.equal(outOnly.status, 200, JSON.stringify(outOnly.json));
    assert.equal(outOnly.json.total, 1);
    assert.equal(outOnly.json.items[0].product.name, 'Attention Empty');
  });
});
