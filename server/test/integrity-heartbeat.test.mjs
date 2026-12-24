// Hosted freshness for the inventory-integrity monitor.
//
// The endpoint is the independent signal: UptimeRobot can see a stopped laptop
// without reading the laptop's local history. These tests pin the classifier, the
// HTTP 200/503 contract, and the writer's narrow surface without touching MongoDB.

import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import express from 'express';

import { unitSuite } from './testEnv.mjs';
import { createHealthRouter } from '../src/routes/health.routes.ts';
import {
  INTEGRITY_HEARTBEAT_MAX_AGE_MS,
  classifyIntegrityHeartbeat,
} from '../src/services/integrityHeartbeat.service.ts';
import {
  buildHeartbeat,
  buildNotCheckedHeartbeat,
  parseHeartbeatArgs,
} from '../scripts/lib/integrity-heartbeat.mjs';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOW = new Date('2026-11-15T12:00:00.000Z');

function beat(over = {}) {
  return {
    _id: 'production',
    checkedAt: new Date(NOW.getTime() - 60_000),
    status: 'UNCHANGED',
    scannedStockIns: 4896,
    orphanStockIns: 2516,
    unreceiptedPoStockIns: 0,
    newCount: 0,
    resolvedCount: 1,
    ...over,
  };
}

async function withHealthApp(readIntegrity, run) {
  const app = express();
  app.use('/api/health', createHealthRouter({ readIntegrity }));
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    return await run(server.address().port);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

unitSuite('integrity heartbeat — freshness classification', () => {
  it('reports a recent completed audit as fresh', () => {
    const view = classifyIntegrityHeartbeat(beat(), { now: NOW });
    assert.equal(view.state, 'fresh');
    assert.equal(view.fresh, true);
    assert.equal(view.auditStatus, 'UNCHANGED');
    assert.equal(view.resolvedCount, 1);
    assert.equal(view.ageSeconds, 60);
  });

  it('reports a missing heartbeat as missing, never fresh', () => {
    const view = classifyIntegrityHeartbeat(null, { now: NOW });
    assert.equal(view.state, 'missing');
    assert.equal(view.fresh, false);
    assert.equal(view.lastCheckedAt, null);
  });

  it('reports a heartbeat older than the threshold as stale', () => {
    const old = new Date(NOW.getTime() - INTEGRITY_HEARTBEAT_MAX_AGE_MS - 1);
    const view = classifyIntegrityHeartbeat(beat({ checkedAt: old }), { now: NOW });
    assert.equal(view.state, 'stale');
    assert.equal(view.fresh, false);
  });

  it('reports NOT CHECKED as not checked even when the timestamp is recent', () => {
    const view = classifyIntegrityHeartbeat(beat({ status: 'NOT_CHECKED' }), { now: NOW });
    assert.equal(view.state, 'not_checked');
    assert.equal(view.fresh, false);
  });

  it('rejects a future timestamp beyond tolerance and an invalid date', () => {
    const future = new Date(NOW.getTime() + 6 * 60 * 1000);
    assert.equal(classifyIntegrityHeartbeat(beat({ checkedAt: future }), { now: NOW }).state, 'invalid');
    assert.equal(classifyIntegrityHeartbeat(beat({ checkedAt: 'not-a-date' }), { now: NOW }).state, 'invalid');
  });

  it('rejects an unknown status instead of treating it as healthy', () => {
    assert.equal(
      classifyIntegrityHeartbeat(beat({ status: 'DONE' }), { now: NOW }).state,
      'invalid'
    );
  });
});

unitSuite('integrity heartbeat — endpoint contract', () => {
  it('returns 200 and no-store for a fresh heartbeat', async () => {
    const view = classifyIntegrityHeartbeat(beat(), { now: NOW });
    await withHealthApp(async () => view, async (port) => {
      const res = await fetch(`http://127.0.0.1:${port}/api/health/integrity`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      const body = await res.json();
      assert.equal(body.state, 'fresh');
      assert.equal(body.fresh, true);
      assert.equal(body.auditStatus, 'UNCHANGED');
    });
  });

  it('returns 503 for stale, missing and NOT CHECKED', async () => {
    const views = [
      classifyIntegrityHeartbeat(beat({ checkedAt: new Date(0) }), { now: NOW }),
      classifyIntegrityHeartbeat(null, { now: NOW }),
      classifyIntegrityHeartbeat(beat({ status: 'NOT_CHECKED' }), { now: NOW }),
    ];
    for (const view of views) {
      await withHealthApp(async () => view, async (port) => {
        const res = await fetch(`http://127.0.0.1:${port}/api/health/integrity`);
        assert.equal(res.status, 503, view.state);
        assert.equal((await res.json()).fresh, false);
      });
    }
  });

  it('returns 503, not a 500 or a false green, when the reader throws', async () => {
    await withHealthApp(
      async () => {
        throw new Error('database unavailable');
      },
      async (port) => {
        const res = await fetch(`http://127.0.0.1:${port}/api/health/integrity`);
        assert.equal(res.status, 503);
        const body = await res.json();
        assert.equal(body.state, 'not_checked');
        assert.equal(body.fresh, false);
      }
    );
  });
});

unitSuite('integrity heartbeat — writer and arguments', () => {
  it('builds a document from the current-run result without inventing counts', () => {
    const document = buildHeartbeat(
      {
        runId: 'run-1',
        startedAt: '2026-11-15T11:11:00.000Z',
        status: 'UNCHANGED',
        checkedAt: '2026-11-15T11:11:36.859Z',
        database: 'inventoryai_prod_db',
        audit: { scannedStockIns: 4896, totals: { orphanStockIns: 2516, unreceiptedPoStockIns: 0 } },
        comparison: { newCount: 0, resolvedCount: 1 },
      },
      { now: NOW, database: 'inventoryai_prod_db', expectedRunId: 'run-1' }
    );
    assert.equal(document._id, 'production');
    assert.equal(document.runId, 'run-1');
    assert.equal(document.status, 'UNCHANGED');
    assert.equal(document.scannedStockIns, 4896);
    assert.equal(document.resolvedCount, 1);
    assert.equal(document.database, 'inventoryai_prod_db');
  });

  it('accepts NOT CHECKED so the endpoint can fail closed immediately', () => {
    const document = buildHeartbeat(
      { runId: 'run-2', startedAt: NOW.toISOString(), status: 'NOT_CHECKED', checkedAt: NOW.toISOString() },
      { now: NOW, database: 'inventoryai_prod_db', expectedRunId: 'run-2' }
    );
    assert.equal(document.status, 'NOT_CHECKED');
    assert.equal(document.newCount, 0);
  });

  it('refuses an unknown status, a bad timestamp, a different database and a different run', () => {    assert.throws(() => buildHeartbeat({ runId: 'r', startedAt: NOW, status: 'DONE', checkedAt: NOW }, { now: NOW }));
    assert.throws(() => buildHeartbeat({ runId: 'r', startedAt: NOW, status: 'UNCHANGED', checkedAt: 'nope' }, { now: NOW }));
    assert.throws(() =>
      buildHeartbeat(
        { runId: 'r', startedAt: NOW, status: 'UNCHANGED', checkedAt: NOW, database: 'inventoryai_dev_db' },
        { now: NOW, database: 'inventoryai_prod_db' }
      )
    );
    assert.throws(() =>
      buildHeartbeat(
        { runId: 'stale-run', startedAt: NOW, status: 'UNCHANGED', checkedAt: NOW },
        { now: NOW, expectedRunId: 'current-run' }
      )
    );
    assert.throws(() =>
      buildHeartbeat(
        { runId: 'r', startedAt: new Date(NOW.getTime() + 60_000).toISOString(), status: 'UNCHANGED', checkedAt: NOW },
        { now: NOW }
      )
    );
  });

  it('requires --with-production, an expected run id and an allowlisted source', () => {
    const missing = parseHeartbeatArgs(['--history-dir=C:/tmp']);
    assert.ok(missing.problems.some((p) => /production-only/.test(p)));
    assert.ok(missing.problems.some((p) => /expected-run-id is required/.test(p)));
    const args = parseHeartbeatArgs([
      '--with-production',
      '--expected-run-id=run-1',
      '--source=github-actions',
      '--database=inventoryai_dev_db',
    ]);
    assert.equal(args.withProduction, true);
    assert.equal(args.source, 'github-actions');
    assert.ok(args.problems.some((p) => p.includes('--database is not accepted')));
    assert.match(
      parseHeartbeatArgs(['--with-production', '--expected-run-id=run-1', '--source=other']).problems.join(' '),
      /--source/
    );
  });

  it('writes only the heartbeat collection; no inventory or ledger model is imported', () => {
    const source = readFileSync(path.join(serverRoot, 'scripts', 'write-integrity-heartbeat.mjs'), 'utf8');
    assert.match(source, /INTEGRITY_HEARTBEAT_COLLECTION/);
    assert.doesNotMatch(source, /inventory\.model|inventoryTransaction\.model|purchaseOrder\.model/);
    assert.equal((source.match(/\.updateOne\(/g) || []).length, 1);
    assert.match(source, /expectedRunId/);
    assert.match(source, /--expected-run-id/);
    assert.match(source, /source: args\.source/);

    // CWD-INDEPENDENT ENV. The scheduled wrapper runs from the repository root;
    // `dotenv/config` looked for `.env` there, found none, and the writer exited 2
    // with "MONGODB_URI is not set" while the audit itself succeeded. The explicit
    // loader resolves `server/.env` from its own file location.
    assert.match(source, /import '\.\/lib\/load-server-env\.mjs'/);
    assert.doesNotMatch(source, /dotenv\/config/);
    const loader = readFileSync(path.join(serverRoot, 'scripts', 'lib', 'load-server-env.mjs'), 'utf8');
    assert.match(loader, /import\.meta\.url/, 'the env path comes from the module, not process.cwd()');
    assert.match(loader, /quiet:\s*true/, 'dotenv must not write a banner to stderr');
  });

  it('CLI refuses a stale latest.json whose runId does not match the current run', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'integrity-stale-'));
    try {
      writeFileSync(
        path.join(dir, 'latest.json'),
        JSON.stringify({
          runId: 'old-run',
          startedAt: '2026-12-23T00:00:00.000Z',
          checkedAt: '2026-12-23T00:01:00.000Z',
          status: 'UNCHANGED',
          database: 'inventoryai_prod_db',
          audit: { scannedStockIns: 1, totals: { orphanStockIns: 0, unreceiptedPoStockIns: 0, total: 0 } },
          comparison: { newCount: 0, resolvedCount: 0 },
        })
      );
      const result = spawnSync(
        process.execPath,
        [
          path.join(serverRoot, 'scripts', 'write-integrity-heartbeat.mjs'),
          '--with-production',
          '--expected-run-id=current-run',
          '--source=github-actions',
          `--history-dir=${dir}`,
        ],
        {
          cwd: serverRoot,
          encoding: 'utf8',
          timeout: 30_000,
          env: {
            ...process.env,
            TEST_MODE: '',
            NODE_ENV: 'production',
            MONGODB_DB_NAME: 'inventoryai_prod_db',
            // Unreachable on purpose: the run-id mismatch must refuse before any connection.
            MONGODB_URI: 'mongodb://127.0.0.1:1/inventoryai_prod_db',
          },
        }
      );
      assert.equal(result.status, 2, `stdout=${result.stdout} stderr=${result.stderr}`);
      assert.match(result.stderr, /different run|refusing to reuse/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the online workflow pins actions, limits permissions, and scopes GH_TOKEN to the monitor step', () => {
    const workflow = readFileSync(
      path.join(serverRoot, '..', '.github', 'workflows', 'integrity-audit.yml'),
      'utf8'
    );
    assert.match(workflow, /permissions:\n  contents: read\n  issues: write/);
    assert.match(workflow, /concurrency:\n  group: integrity-audit\n  cancel-in-progress: false/);
    assert.match(workflow, /timeout-minutes: 15/);
    assert.match(workflow, /if: github\.ref == 'refs\/heads\/main'/);
    assert.match(workflow, /actions\/checkout@[0-9a-f]{40}/);
    assert.match(workflow, /actions\/setup-node@[0-9a-f]{40}/);
    assert.match(workflow, /secrets\.INTEGRITY_MONGODB_URI/);
    assert.doesNotMatch(workflow, /secrets\.MONGODB_URI/);
    assert.match(workflow, /--source=github-actions/);
    assert.match(workflow, /--expected-run-id="\$INTEGRITY_RUN_ID"/);
    const monitorStep = workflow.slice(workflow.indexOf('- name: Run integrity monitor'), workflow.indexOf('- name: Persist integrity state'));
    const otherSteps = workflow.replace(monitorStep, '');
    assert.match(monitorStep, /GH_TOKEN: \$\{\{ github\.token \}\}/);
    assert.doesNotMatch(otherSteps, /GH_TOKEN/);
  });
});
