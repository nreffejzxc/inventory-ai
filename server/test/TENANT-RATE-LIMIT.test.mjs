// The per-account bound on the authenticated tenant routes.
//
// WHY THIS EXISTS. Every route below `requireAuth` spends a token verification, a user
// load and at least one scoped query per call, and until now nothing bounded how many
// of those one authenticated member could demand. The auth routes were bounded in
// AUTH-07; the tenant writes were not, which is what the open CodeQL
// `js/missing-rate-limiting` findings name.
//
// These cases are DB-FREE: the limiter keys on `req.user.id`, so a stub authentication
// middleware that sets it from a header exercises the real limiter without Mongo. Each
// case builds a fresh limiter, so the stores are isolated between tests.

import 'dotenv/config';

import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import express from 'express';

import { createTenantRequestLimiter } from '../src/middlewares/rateLimit.ts';
import errorHandler from '../src/middlewares/errorHandler.ts';
import notFound from '../src/middlewares/notFound.ts';
import { unitSuite } from './testEnv.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

/** A router-shaped app: stub auth, then the limiter, then a trivial handler. */
async function start({ limit = 3, windowMs = 60_000 } = {}) {
  const app = express();
  app.use((req, _res, next) => {
    const user = req.get('x-test-user');
    if (user) req.user = { id: user };
    next();
  });
  const limiter = createTenantRequestLimiter({ limit, windowMs });
  app.get('/resource', limiter, (_req, res) => res.json({ ok: true }));
  app.use(notFound);
  app.use(errorHandler);

  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function hit(baseUrl, user) {
  const response = await fetch(`${baseUrl}/resource`, { headers: { 'x-test-user': user } });
  return { status: response.status, body: await response.json() };
}

unitSuite('tenant rate limiter — one budget per member', () => {
  it('lets a member spend the budget, then refuses with the project error shape', async () => {
    const { baseUrl, close } = await start({ limit: 3 });
    try {
      for (let i = 0; i < 3; i += 1) {
        const allowed = await hit(baseUrl, 'member-a');
        assert.equal(allowed.status, 200, `request ${i + 1} of 3 must be allowed`);
      }
      const refused = await hit(baseUrl, 'member-a');
      assert.equal(refused.status, 429);
      assert.equal(refused.body.code, 'TENANT_RATE_LIMITED');
      assert.ok(refused.body.error, 'the refusal carries a message, never an internal detail');
    } finally {
      await close();
    }
  });

  it('does not let one member spend another member’s budget', async () => {
    const { baseUrl, close } = await start({ limit: 2 });
    try {
      await hit(baseUrl, 'member-a');
      await hit(baseUrl, 'member-a');
      assert.equal((await hit(baseUrl, 'member-a')).status, 429);

      const other = await hit(baseUrl, 'member-b');
      assert.equal(other.status, 200, 'an exhausted member must not lock out a colleague');
    } finally {
      await close();
    }
  });

  it('counts per account, not per connection, so a new IP does not reset the budget', async () => {
    // Both requests come from the same loopback address; the point is that the key is
    // the account, so the second member's traffic is independent of the first's.
    const { baseUrl, close } = await start({ limit: 1 });
    try {
      assert.equal((await hit(baseUrl, 'member-a')).status, 200);
      assert.equal((await hit(baseUrl, 'member-a')).status, 429);
      assert.equal((await hit(baseUrl, 'member-b')).status, 200);
    } finally {
      await close();
    }
  });
});

unitSuite('tenant rate limiter — every tenant router mounts it', () => {
  // The CodeQL findings name registrations in these routers. This guard fails if a
  // router loses its limiter, or if the mount slips below the first route — where it
  // would no longer bound the work it exists to bound.
  const routers = [
    'inventory.routes.ts',
    'purchase-orders.routes.ts',
    'products.routes.ts',
    'suppliers.routes.ts',
    'locations.routes.ts',
    'categories.routes.ts',
    'ai.routes.ts',
  ];

  it('mounts the limiter with router.use before the first route', () => {
    for (const file of routers) {
      const source = readFileSync(path.join(ROOT, 'src', 'routes', file), 'utf8');
      const mount = source.indexOf('router.use(createTenantRequestLimiter());');
      assert.ok(mount > 0, `${file} should mount the tenant limiter`);

      const firstRoute = source.search(/router\.(get|post|put|patch|delete)\(/);
      assert.ok(
        mount < firstRoute,
        `${file} must mount the limiter before its first route, not after it`,
      );
    }
  });
});
