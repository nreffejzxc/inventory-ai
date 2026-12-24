// Pure + DB-backed tests for the persistent online integrity state.
//
// Unit cases pin the document/summary validation, compaction, bounded history,
// optimistic revision logic and CLI parsing. DB-backed cases use uniquely named
// collections inside the dedicated Atlas Test database only and drop only those
// collections.

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import mongoose from 'mongoose';
import { ensureDb, disconnectDb } from './helpers.mjs';
import { dbSuite, unitSuite } from './testEnv.mjs';
import {
  INTEGRITY_STATE_HISTORY_LIMIT,
  buildNextState,
  compactMonitorSummary,
  parseIntegrityStateArgs,
  persistPersistentState,
  restorePersistentState,
  validateCurrentSummary,
  validateStateDocument,
} from '../scripts/lib/integrity-state.mjs';
import { buildFindingLifecycle, buildMonitorSummary, compareWithBaseline } from '../scripts/lib/inventory-integrity-monitor.mjs';

const NOW = new Date('2026-12-24T00:00:00.000Z');

function sampleSummary(over = {}) {
  const audit = {
    database: 'inventoryai_prod_db',
    scannedStockIns: 10,
    totals: { orphanStockIns: 1, unreceiptedPoStockIns: 0, total: 1 },
    findings: {
      orphanStockIns: [{ kind: 'ORPHAN_STOCK_IN', transactionId: 'txn-a' }],
      unreceiptedPoStockIns: [],
    },
  };
  const baseline = { version: 1, acceptedAt: '2026-11-15T00:00:00Z', findingIds: [] };
  const lifecycle = buildFindingLifecycle({ audit, baseline, previousState: null });
  return {
    ...buildMonitorSummary({
      runId: 'run-1',
      startedAt: '2026-12-23T23:59:00.000Z',
      checkedAt: '2026-12-24T00:00:00.000Z',
      audit,
      baseline,
      comparison: compareWithBaseline(audit, baseline),
      auditExitCode: 1,
      lifecycle,
    }),
    ...over,
  };
}

function initialState() {
  return {
    _id: 'production',
    schemaVersion: 1,
    revision: 0,
    latest: null,
    history: [],
    lastRunId: null,
    updatedAt: NOW,
  };
}

function tempHistory(summary) {
  const dir = mkdtempSync(path.join(tmpdir(), 'integrity-state-'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'latest.json'), `${JSON.stringify(summary)}\n`);
  writeFileSync(path.join(dir, 'state-meta.json'), `${JSON.stringify({ schemaVersion: 1, revision: 0, expectedRunId: summary.runId })}\n`);
  return dir;
}

describe('integrity state — pure validation and parsing', () => {
  it('parses restore and persist arguments strictly', () => {
    const restore = parseIntegrityStateArgs(['restore', '--with-production', '--history-dir=C:/tmp', '--run-id=run-1']);
    assert.deepEqual(restore.problems, []);
    assert.equal(restore.command, 'restore');
    assert.equal(restore.runId, 'run-1');

    const persist = parseIntegrityStateArgs(['persist', '--with-production', '--history-dir=C:/tmp', '--run-id=run-1', '--source=github-actions']);
    assert.deepEqual(persist.problems, []);
    assert.equal(persist.source, 'github-actions');

    assert.match(parseIntegrityStateArgs(['other', '--with-production', '--history-dir=C:/tmp', '--run-id=run-1']).problems.join(' '), /restore|persist/);
    assert.match(parseIntegrityStateArgs(['restore', '--history-dir=C:/tmp', '--run-id=run-1']).problems.join(' '), /production-only/);
    assert.match(parseIntegrityStateArgs(['persist', '--with-production', '--history-dir=C:/tmp', '--run-id=run-1', '--source=bad']).problems.join(' '), /--source/);
  });

  it('validates state and current summary, including runId and timestamp ordering', () => {
    assert.deepEqual(validateStateDocument(initialState()), []);
    const badRun = sampleSummary({ runId: 'other-run' });
    assert.match(validateCurrentSummary(badRun, { runId: 'run-1' }).join(' '), /runId/);
    const badTime = sampleSummary({ startedAt: '2026-12-24T00:01:00.000Z', checkedAt: '2026-12-24T00:00:00.000Z' });
    assert.match(validateCurrentSummary(badTime, { runId: 'run-1' }).join(' '), /predates/);
    assert.match(validateStateDocument({ ...initialState(), revision: -1 }).join(' '), /revision/);
  });

  it('compacts summary without full finding payloads and bounds history', () => {
    const summary = sampleSummary();
    const compact = compactMonitorSummary(summary);
    assert.equal(compact.comparison.newFindings, undefined);
    assert.equal(compact.comparison.newFindingIds.length, 1);
    assert.equal(compact.findingState.currentKeys.length, 1);
    const existing = { ...initialState(), revision: 0, history: Array.from({ length: INTEGRITY_STATE_HISTORY_LIMIT }, (_, i) => ({ runId: `old-${i}` })) };
    const next = buildNextState({ existing, summary, source: 'github-actions', now: NOW });
    assert.equal(next.revision, 1);
    assert.equal(next.history.length, INTEGRITY_STATE_HISTORY_LIMIT);
    assert.equal(next.history.at(-1).runId, 'run-1');
    assert.equal(next.latest.runId, 'run-1');
  });
});

describe('integrity state — source guards', () => {
  it('uses no collection creation/deletion in the state scripts and no Mongo in the monitor', () => {
    const stateSource = readFileSync('scripts/integrity-state.mjs', 'utf8');
    const stateLib = readFileSync('scripts/lib/integrity-state.mjs', 'utf8');
    const monitorSource = readFileSync('scripts/monitor-inventory-integrity.mjs', 'utf8');
    assert.doesNotMatch(stateSource, /createCollection|dropCollection|deleteOne|deleteMany/);
    assert.doesNotMatch(stateLib, /deleteOne|deleteMany/);
    assert.doesNotMatch(monitorSource, /from ['"]mongoose['"]/);
  });
});

const dbOk = await ensureDb();

dbSuite('integrity state — DB-backed restore/persist/concurrency', dbOk, () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const stateName = `integrity_state_test_${suffix}`;
  const hbName = `integrity_heartbeat_test_${suffix}`;
  let stateCol;
  let hbCol;
  const dirs = [];

  before(async () => {
    stateCol = mongoose.connection.collection(stateName);
    hbCol = mongoose.connection.collection(hbName);
    await stateCol.insertOne({ ...initialState() });
  });

  after(async () => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    await stateCol.drop().catch(() => {});
    await hbCol.drop().catch(() => {});
    await disconnectDb();
  });

  it('restores empty state, persists a run atomically, then restores the previous summary', async () => {
    const summary = sampleSummary();
    const dir = tempHistory(summary);
    dirs.push(dir);
    const first = await persistPersistentState({ collection: stateCol, historyDir: dir, runId: 'run-1', source: 'github-actions', now: NOW });
    assert.equal(first.revision, 1);
    const doc = await stateCol.findOne({ _id: 'production' });
    assert.equal(doc.revision, 1);
    assert.equal(doc.lastRunId, 'run-1');
    assert.equal(doc.latest.runId, 'run-1');
    assert.equal(doc.history.length, 1);

    const dir2 = mkdtempSync(path.join(tmpdir(), 'integrity-restore-'));
    dirs.push(dir2);
    const restored = await restorePersistentState({ collection: stateCol, historyDir: dir2, runId: 'run-2', now: NOW });
    assert.equal(restored.revision, 1);
    assert.equal(restored.hasLatest, true);
    const latest = JSON.parse(readFileSync(path.join(dir2, 'latest.json'), 'utf8'));
    assert.equal(latest.runId, 'run-1');
  });

  it('rejects a second writer using the same revision without overwriting', async () => {
    const summaryA = sampleSummary({ runId: 'run-3' });
    const summaryB = sampleSummary({ runId: 'run-4' });
    const dirA = tempHistory(summaryA);
    const dirB = tempHistory(summaryB);
    dirs.push(dirA, dirB);
    const beforeDoc = await stateCol.findOne({ _id: 'production' });
    // Both dirs were created with revision 0, so both must refresh the revision marker from the current document.
    for (const dir of [dirA, dirB]) {
      writeFileSync(path.join(dir, 'state-meta.json'), `${JSON.stringify({ schemaVersion: 1, revision: beforeDoc.revision, expectedRunId: JSON.parse(readFileSync(path.join(dir, 'latest.json'), 'utf8')).runId })}\n`);
    }
    const [a, b] = await Promise.allSettled([
      persistPersistentState({ collection: stateCol, historyDir: dirA, runId: 'run-3', source: 'github-actions', now: NOW }),
      persistPersistentState({ collection: stateCol, historyDir: dirB, runId: 'run-4', source: 'github-actions', now: NOW }),
    ]);
    const fulfilled = [a, b].filter((r) => r.status === 'fulfilled');
    const rejected = [a, b].filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.match(rejected[0].reason.message, /concurrently/);
    const afterDoc = await stateCol.findOne({ _id: 'production' });
    assert.equal(afterDoc.revision, beforeDoc.revision + 1);
  });

  it('rejects corrupted/missing state and mismatched run ids', async () => {
    const bad = await mongoose.connection.collection(`integrity_bad_${suffix}`);
    await bad.insertOne({ _id: 'production', schemaVersion: 99, revision: 'x', history: null });
    try {
      const dir = mkdtempSync(path.join(tmpdir(), 'integrity-bad-'));
      dirs.push(dir);
      await assert.rejects(
        restorePersistentState({ collection: bad, historyDir: dir, runId: 'run-1', now: NOW }),
        /unusable/
      );
    } finally {
      await bad.drop().catch(() => {});
    }

    const summary = sampleSummary({ runId: 'wrong-run' });
    const dir = tempHistory(summary);
    dirs.push(dir);
    await assert.rejects(
      persistPersistentState({ collection: stateCol, historyDir: dir, runId: 'expected-run', source: 'github-actions', now: NOW }),
      /does not match|unusable|missing/
    );
  });

  it('heartbeat upsert shape works on an existing collection with only insert/update-style operations', async () => {
    await hbCol.insertOne({ _id: 'production', runId: 'seed', status: 'UNCHANGED', checkedAt: NOW });
    const res = await hbCol.updateOne(
      { _id: 'production' },
      { $set: { runId: 'run-1', status: 'UNCHANGED', checkedAt: NOW, updatedAt: NOW } },
      { upsert: true }
    );
    assert.equal(res.matchedCount, 1);
    const doc = await hbCol.findOne({ _id: 'production' });
    assert.equal(doc.runId, 'run-1');
  });
});
