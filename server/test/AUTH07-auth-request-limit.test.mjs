// AUTH-07 — the per-IP bound on the routes that require a session.
//
// WHY THIS EXISTS. `requireAuth` verifies the JWT, loads the user and checks the
// session and account status before any handler runs. The account-scoped limiters
// on the individual routes run AFTER it and key on an account an anonymous caller
// does not have, so none of them bounds that work. The router now mounts a per-IP
// limiter BEFORE authentication, which is also what the open CodeQL
// `js/missing-rate-limiting` findings ask for.
//
// These cases are DB-FREE on purpose: an anonymous request is refused by
// `requireAuth` before any query, so the ordering and the 429 shape can be proved
// without Mongo. Each case builds a fresh router, so the limiter store is isolated.

import 'dotenv/config';

import { it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import { createAuthRouter } from '../src/routes/auth.routes.ts';
import notFound from '../src/middlewares/notFound.ts';
import errorHandler from '../src/middlewares/errorHandler.ts';
import { unitSuite } from './testEnv.mjs';

function buildApp(limits) {
  const app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRouter({ limits }));
  app.use(notFound);
  app.use(errorHandler);
  return app;
}

async function start(limits) {
  const app = buildApp(limits);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return {
    baseUrl,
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

async function withApp(limits, fn) {
  const ctx = await start(limits);
  try {
    await fn(ctx.baseUrl);
  } finally {
    await ctx.close();
  }
}

unitSuite('AUTH-07 — authenticated auth routes are limited before authentication', () => {
  it('refuses anonymous callers with 401 until the IP budget is spent, then 429', async () => {
    await withApp({ authRequestWindowMs: 60_000, authRequestMax: 2 }, async (baseUrl) => {
      const first = await call(baseUrl, 'GET', '/api/auth/sessions');
      assert.equal(first.status, 401);
      assert.equal(first.json.code, 'AUTH_REQUIRED');

      const second = await call(baseUrl, 'GET', '/api/auth/sessions');
      assert.equal(second.status, 401, 'the second request is still admitted');

      const third = await call(baseUrl, 'GET', '/api/auth/me');
      assert.equal(third.status, 429, 'the third request is refused by the limiter');
      assert.equal(third.json.code, 'AUTHENTICATION_RATE_LIMITED');
      assert.match(third.json.error, /Too many authentication requests/);
      assert.deepEqual(Object.keys(third.json).sort(), ['code', 'error'], 'no internal detail');
      assert.ok(third.headers.get('retry-after'), 'Retry-After is present');
    });
  });

  it('charges one bucket across every protected auth route and method', async () => {
    await withApp({ authRequestWindowMs: 60_000, authRequestMax: 1 }, async (baseUrl) => {
      const first = await call(baseUrl, 'GET', '/api/auth/sessions');
      assert.equal(first.status, 401);

      const second = await call(baseUrl, 'GET', '/api/auth/me');
      assert.equal(second.status, 429);
      assert.equal(second.json.code, 'AUTHENTICATION_RATE_LIMITED');

      const third = await call(baseUrl, 'POST', '/api/auth/logout');
      assert.equal(third.status, 429, 'the same bucket covers the POST routes');
      assert.equal(third.json.code, 'AUTHENTICATION_RATE_LIMITED');
    });
  });

  it('does not charge public auth routes', async () => {
    await withApp({ authRequestWindowMs: 60_000, authRequestMax: 1 }, async (baseUrl) => {
      const invalid = await call(baseUrl, 'POST', '/api/auth/login', {});
      assert.equal(invalid.status, 400, 'the public login route still validates first');
      assert.equal(invalid.json.code, 'VALIDATION_ERROR');

      const session = await call(baseUrl, 'GET', '/api/auth/sessions');
      assert.equal(session.status, 401, 'the public request spent no protected-route budget');
    });
  });

  it('admits requests again once the window elapses', async () => {
    const windowMs = 800;
    await withApp({ authRequestWindowMs: windowMs, authRequestMax: 1 }, async (baseUrl) => {
      assert.equal((await call(baseUrl, 'GET', '/api/auth/me')).status, 401);
      assert.equal((await call(baseUrl, 'GET', '/api/auth/me')).status, 429);

      await new Promise((resolve) => setTimeout(resolve, windowMs + 300));
      assert.equal((await call(baseUrl, 'GET', '/api/auth/me')).status, 401);
    });
  });
});
