// Health and readiness are point-in-time observations. A cached 200 can outlive
// the database connection it described, and a cached 503 can keep a recovered
// process looking down. This suite pins the header on every branch and on the
// backward-compatible bare aliases, not only the happy path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';

import express from 'express';

import { createHealthHandlers, createHealthRouter } from '../src/routes/health.routes.ts';

test('health and readiness responses carry Cache-Control: no-store on every branch', async () => {
  let ready = true;
  let indexesReady = true;

  const options = {
    getState: () => (ready ? 'connected' : 'disconnected'),
    isReady: () => ready,
    checkIndexes: async () =>
      indexesReady
        ? { ready: true, failures: [] }
        : { ready: false, failures: [{ name: 'required-indexes', reason: 'missing index' }] },
    build: () => ({ commit: 'test-sha', uptimeSeconds: 1 }),
    counters: () => ({}),
    environment: () => 'test',
    exchangeRates: () => ({}),
    auditEmail: () => ({}),
    readIntegrity: async () => ({
      state: 'ok',
      fresh: true,
      lastCheckedAt: '2026-11-25T00:00:00.000Z',
      ageSeconds: 0,
      maxAgeSeconds: 900,
      auditStatus: 'ok',
      newCount: 0,
      resolvedCount: 0,
      scannedStockIns: 0,
    }),
  };

  const app = express();
  app.use('/api/health', createHealthRouter(options));
  const aliases = createHealthHandlers(options);
  app.get('/health', aliases.health);
  app.get('/ready', aliases.ready);

  const server = app.listen(0);
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;

  async function get(path) {
    const response = await fetch(`${origin}${path}`);
    assert.equal(
      response.headers.get('cache-control'),
      'no-store',
      `${path} must not be cached (status ${response.status})`,
    );
    return response;
  }

  try {
    assert.equal((await get('/api/health')).status, 200);
    assert.equal((await get('/api/health/live')).status, 200);
    assert.equal((await get('/api/health/ready')).status, 200);
    assert.equal((await get('/api/health/integrity')).status, 200);

    assert.equal((await get('/health')).status, 200);
    assert.equal((await get('/ready')).status, 200);

    ready = false;
    assert.equal((await get('/api/health')).status, 200, 'liveness remains 200 while db is down');
    assert.equal((await get('/api/health/ready')).status, 503);
    assert.equal((await get('/ready')).status, 503);

    ready = true;
    indexesReady = false;
    assert.equal((await get('/api/health/ready')).status, 503);
    assert.equal((await get('/ready')).status, 503);

    indexesReady = true;
    assert.equal((await get('/api/health/ready')).status, 200);
    assert.equal((await get('/ready')).status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
