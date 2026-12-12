// TENANT — the per-IP bound on the stock and purchase-order routers.
//
// WHY THIS EXISTS. The two routers serve the stock-changing paths. The limiter is
// mounted ahead of requireAuth, so one source cannot demand token verification,
// a user load and a session check without limit. These cases are DB-FREE: an
// anonymous request is refused by requireAuth before any query, so the 429 shape
// and the router-level coverage can be proved without Mongo. Each case builds a
// fresh router, so the in-memory limiter store is isolated.

import 'dotenv/config';

import { it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import { createInventoryRouter } from '../src/routes/inventory.routes.ts';
import { createPurchaseOrdersRouter } from '../src/routes/purchase-orders.routes.ts';
import notFound from '../src/middlewares/notFound.ts';
import errorHandler from '../src/middlewares/errorHandler.ts';
import { unitSuite } from './testEnv.mjs';

async function start({ inventory, orders } = {}) {
  const app = express();
  app.use(express.json());
  app.use('/api/inventory', createInventoryRouter({ limits: inventory }));
  app.use('/api/purchase-orders', createPurchaseOrdersRouter({ limits: orders }));
  app.use(notFound);
  app.use(errorHandler);

  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function call(baseUrl, method, path, body) {
  const init = { method, headers: { accept: 'application/json' } };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const response = await fetch(baseUrl + path, init);
  const json = await response.json().catch(() => null);
  return { status: response.status, json, headers: response.headers };
}

async function withApp(options, fn) {
  const ctx = await start(options);
  try {
    await fn(ctx.baseUrl);
  } finally {
    await ctx.close();
  }
}

const tight = { tenantRequestWindowMs: 60_000, tenantRequestMax: 2 };

unitSuite('TENANT — stock and purchase-order routers are limited before authentication', () => {
  it('refuses anonymous callers with 401 until the inventory budget is spent, then 429', async () => {
    await withApp({ inventory: tight }, async (baseUrl) => {
      const first = await call(baseUrl, 'GET', '/api/inventory');
      assert.equal(first.status, 401);
      assert.equal(first.json.code, 'AUTH_REQUIRED');

      const second = await call(baseUrl, 'GET', '/api/inventory');
      assert.equal(second.status, 401, 'the second request is still admitted');

      const third = await call(baseUrl, 'GET', '/api/inventory/history');
      assert.equal(third.status, 429, 'the third request is refused by the router limiter');
      assert.equal(third.json.code, 'TENANT_REQUEST_RATE_LIMITED');
      assert.match(third.json.error, /Too many requests/);
      assert.deepEqual(Object.keys(third.json).sort(), ['code', 'error'], 'no internal detail');
      assert.ok(third.headers.get('retry-after'), 'Retry-After is present');
    });
  });

  it('charges one purchase-order bucket across routes and methods', async () => {
    await withApp({ orders: { tenantRequestWindowMs: 60_000, tenantRequestMax: 1 } }, async (baseUrl) => {
      const first = await call(baseUrl, 'GET', '/api/purchase-orders');
      assert.equal(first.status, 401);

      const second = await call(baseUrl, 'POST', '/api/purchase-orders');
      assert.equal(second.status, 429, 'the same bucket covers the POST route');
      assert.equal(second.json.code, 'TENANT_REQUEST_RATE_LIMITED');
    });
  });

  it('keeps a separate bucket for each router', async () => {
    const one = { tenantRequestWindowMs: 60_000, tenantRequestMax: 1 };
    await withApp({ inventory: one, orders: one }, async (baseUrl) => {
      assert.equal((await call(baseUrl, 'GET', '/api/inventory')).status, 401);
      assert.equal((await call(baseUrl, 'GET', '/api/purchase-orders')).status, 401);
      assert.equal((await call(baseUrl, 'GET', '/api/inventory')).status, 429);
    });
  });
});
