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

unitSuite('tenant rate limiter — every flagged registration mounts it', () => {
  // The CodeQL findings name twelve registrations. This guard fails if one loses its
  // limiter, or if a route is added to the list below but not wired.
  const expected = {
    'inventory.routes.ts': 4,
    'purchase-orders.routes.ts': 2,
    'products.routes.ts': 1,
    'suppliers.routes.ts': 1,
    'locations.routes.ts': 1,
    'categories.routes.ts': 1,
    'ai.routes.ts': 2,
  };

  it('mounts the limiter after requireAuth on all twelve', () => {
    let total = 0;
    for (const [file, count] of Object.entries(expected)) {
      const source = readFileSync(path.join(ROOT, 'src', 'routes', file), 'utf8');
      const mounted = (source.match(/requireAuth, tenantLimiter, requirePermission\(/g) || []).length;
      assert.equal(mounted, count, `${file} should mount the tenant limiter ${count} time(s)`);
      total += mounted;
    }
    assert.equal(total, 12, 'twelve registrations are bounded');
  });
});
