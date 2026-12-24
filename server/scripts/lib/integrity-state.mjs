// Pure helpers for the persistent online integrity state collection.
//
// One document (`_id: "production"`) stores the latest monitor summary needed
// for continuity/notification retries plus a bounded recent-run history. Updates
// use an optimistic revision check so concurrent writers cannot silently
// overwrite each other. No inventory or tenant data is written here beyond the
// minimal finding keys needed for notification state; public logs never print it.

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { previousStateProblems, MONITOR_STATUSES } from './inventory-integrity-monitor.mjs';
import { isAllowedHeartbeatSource, INTEGRITY_HEARTBEAT_SOURCE } from './integrity-heartbeat.mjs';
import { isValidRunId } from './integrity-security.mjs';

export const INTEGRITY_STATE_COLLECTION = 'integrity_audit_state';
export const INTEGRITY_STATE_ID = 'production';
export const INTEGRITY_STATE_SCHEMA_VERSION = 1;
export const INTEGRITY_STATE_HISTORY_LIMIT = 90;

function isDate(value) {
  return value != null && Number.isFinite(new Date(value).getTime());
}

export function validateStateDocument(doc) {
  if (doc == null) return ['state document is missing'];
  if (typeof doc !== 'object' || Array.isArray(doc)) return ['state document is not an object'];
  const problems = [];
  if (doc.schemaVersion !== INTEGRITY_STATE_SCHEMA_VERSION) {
    problems.push(`state schemaVersion ${JSON.stringify(doc.schemaVersion)} is not supported`);
  }
  if (!Number.isInteger(doc.revision) || doc.revision < 0) {
    problems.push('state revision must be a non-negative integer');
  }
  if (!Array.isArray(doc.history)) problems.push('state history must be an array');
  if (doc.latest != null) {
    if (typeof doc.latest !== 'object' || Array.isArray(doc.latest)) {
      problems.push('state latest must be an object or null');
    } else {
      problems.push(...previousStateProblems(doc.latest).map((p) => `latest: ${p}`));
      if (!isValidRunId(doc.latest.runId)) problems.push('latest: runId is invalid');
      if (!isDate(doc.latest.startedAt)) problems.push('latest: startedAt is invalid');
      if (!isDate(doc.latest.checkedAt)) problems.push('latest: checkedAt is invalid');
      if (isDate(doc.latest.startedAt) && isDate(doc.latest.checkedAt) &&
          new Date(doc.latest.checkedAt).getTime() < new Date(doc.latest.startedAt).getTime()) {
        problems.push('latest: checkedAt predates startedAt');
      }
      if (!Array.isArray(doc.latest.findingState?.currentKeys) ||
          !Array.isArray(doc.latest.findingState?.seenKeys)) {
        problems.push('latest: findingState currentKeys/seenKeys must be arrays');
      }
    }
  }
  return problems;
}

export function validateCurrentSummary(summary, { runId, database = 'inventoryai_prod_db' } = {}) {
  if (!summary || typeof summary !== 'object' || Array.isArray(summary)) return ['current result is not an object'];
  const problems = [];
  if (!MONITOR_STATUSES.includes(summary.status)) problems.push('current result has an unknown status');
  if (!isValidRunId(runId)) problems.push('expected runId is invalid');
  if (summary.runId !== runId) problems.push('current result runId does not match the expected run');
  if (summary.database !== database) problems.push('current result names a different database');
  if (!isDate(summary.startedAt)) problems.push('current result startedAt is invalid');
  if (!isDate(summary.checkedAt)) problems.push('current result checkedAt is invalid');
  if (isDate(summary.startedAt) && isDate(summary.checkedAt) &&
      new Date(summary.checkedAt).getTime() < new Date(summary.startedAt).getTime()) {
    problems.push('current result checkedAt predates startedAt');
  }
  if (!summary.comparison || typeof summary.comparison !== 'object' ||
      !Array.isArray(summary.comparison.newFindingIds) ||
      !Array.isArray(summary.comparison.resolvedFindingIds)) {
    problems.push('current result comparison finding lists must be arrays');
  }
  if (summary.findingState != null &&
      (!Array.isArray(summary.findingState.currentKeys) || !Array.isArray(summary.findingState.seenKeys))) {
    problems.push('current result findingState must carry currentKeys and seenKeys arrays');
  }
  return problems;
}

/** Compact state-safe copy of the latest monitor summary (no row payloads). */
export function compactMonitorSummary(summary, { source = INTEGRITY_HEARTBEAT_SOURCE } = {}) {
  const totals = summary.audit?.totals ?? null;
  return {
    command: summary.command ?? 'audit:integrity:monitor',
    readOnly: true,
    runId: summary.runId,
    startedAt: summary.startedAt,
    checkedAt: summary.checkedAt,
    status: summary.status,
    database: summary.database ?? null,
    source,
    audit: {
      exitCode: summary.audit?.exitCode ?? null,
      scannedStockIns: summary.audit?.scannedStockIns ?? null,
      totals: totals
        ? {
            orphanStockIns: totals.orphanStockIns ?? null,
            unreceiptedPoStockIns: totals.unreceiptedPoStockIns ?? null,
            total: totals.total ?? null,
          }
        : null,
      error: summary.audit?.error ?? null,
    },
    baseline: {
      acceptedAt: summary.baseline?.acceptedAt ?? null,
      knownCount: summary.baseline?.knownCount ?? null,
      counts: summary.baseline?.counts ?? null,
    },
    comparison: {
      currentCount: summary.comparison?.currentCount ?? 0,
      newCount: summary.comparison?.newCount ?? 0,
      resolvedCount: summary.comparison?.resolvedCount ?? 0,
      newFindingIds: Array.isArray(summary.comparison?.newFindingIds) ? summary.comparison.newFindingIds : [],
      resolvedFindingIds: Array.isArray(summary.comparison?.resolvedFindingIds) ? summary.comparison.resolvedFindingIds : [],
    },
    lifecycle: summary.lifecycle ? { counts: summary.lifecycle.counts ?? null } : null,
    findingState: summary.findingState
      ? {
          currentKeys: Array.isArray(summary.findingState.currentKeys) ? summary.findingState.currentKeys : [],
          seenKeys: Array.isArray(summary.findingState.seenKeys) ? summary.findingState.seenKeys : [],
        }
      : { currentKeys: [], seenKeys: [] },
    notification: summary.notification ?? null,
    activeAlert: summary.activeAlert ?? null,
    notificationPending: summary.notificationPending ?? null,
    note: summary.note ?? null,
  };
}

export function historyEntryFor(summary, { source = INTEGRITY_HEARTBEAT_SOURCE } = {}) {
  const totals = summary.audit?.totals ?? {};
  return {
    runId: summary.runId,
    startedAt: summary.startedAt,
    checkedAt: summary.checkedAt,
    status: summary.status,
    database: summary.database ?? null,
    source,
    scannedStockIns: summary.audit?.scannedStockIns ?? null,
    totals: {
      orphanStockIns: totals.orphanStockIns ?? null,
      unreceiptedPoStockIns: totals.unreceiptedPoStockIns ?? null,
      total: totals.total ?? null,
    },
    baselineKnown: summary.baseline?.knownCount ?? null,
    newCount: summary.comparison?.newCount ?? 0,
    resolvedCount: summary.comparison?.resolvedCount ?? 0,
    lifecycleCounts: summary.lifecycle?.counts ?? null,
    notificationAction: summary.notification?.action ?? null,
    notificationPending: Boolean(summary.notificationPending),
  };
}

export function buildNextState({ existing, summary, source = INTEGRITY_HEARTBEAT_SOURCE, now = new Date() } = {}) {
  if (!isAllowedHeartbeatSource(source)) throw new Error('state source is not in the allowlist');
  const currentProblems = validateStateDocument(existing);
  if (currentProblems.length) throw new Error(`persisted state is unusable: ${currentProblems.join('; ')}`);
  const history = [...existing.history, historyEntryFor(summary, { source })].slice(-INTEGRITY_STATE_HISTORY_LIMIT);
  return {
    schemaVersion: INTEGRITY_STATE_SCHEMA_VERSION,
    revision: existing.revision + 1,
    latest: compactMonitorSummary(summary, { source }),
    history,
    updatedAt: now,
    lastRunId: summary.runId,
  };
}

export function parseIntegrityStateArgs(argv = process.argv.slice(2)) {
  const args = Array.isArray(argv) ? argv : [];
  const problems = [];
  const positional = args.filter((arg) => !arg.startsWith('-'));
  const command = positional[0] ?? null;
  const valueOf = (flag) => {
    const prefix = `${flag}=`;
    const values = args.filter((arg) => arg.startsWith(prefix)).map((arg) => arg.slice(prefix.length));
    if (values.length > 1) return { repeated: true, value: values[0] };
    return values.length === 1 ? { repeated: false, value: values[0] } : null;
  };
  const historyDir = valueOf('--history-dir');
  const runId = valueOf('--run-id');
  const source = valueOf('--source');
  if (!['restore', 'persist'].includes(command)) {
    problems.push('command must be "restore" or "persist".');
  }
  if (positional.length > 1) problems.push(`unexpected argument: ${positional[1]}`);
  for (const [flag, seen] of [
    ['--history-dir', historyDir],
    ['--run-id', runId],
    ['--source', source],
  ]) {
    if (seen?.repeated) problems.push(`${flag} was given more than once.`);
  }
  if (!args.includes('--with-production')) problems.push('state commands are production-only; pass --with-production.');
  if (!historyDir?.value) problems.push('--history-dir is required.');
  if (!runId?.value) problems.push('--run-id is required.');
  else if (!isValidRunId(runId.value)) problems.push('--run-id is invalid.');
  if (source && !isAllowedHeartbeatSource(source.value)) {
    problems.push('--source must be windows-task or github-actions.');
  }
  for (const arg of args) {
    if (command && arg === command) continue;
    if (arg.startsWith('--') && !/^--(help|with-production|history-dir=|run-id=|source=)/.test(arg)) {
      problems.push(`Unknown argument: ${arg}`);
    }
  }
  return {
    help: args.includes('--help') || args.includes('-h'),
    command,
    withProduction: args.includes('--with-production'),
    historyDir: historyDir?.value ?? null,
    runId: runId?.value ?? null,
    source: source?.value ?? INTEGRITY_HEARTBEAT_SOURCE,
    problems,
  };
}

function atomicWriteJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, file);
}

function stateMetaPath(historyDir) {
  return path.join(historyDir, 'state-meta.json');
}

/** Restore previous state into the runner's temporary history directory. */
export async function restorePersistentState({
  collection,
  historyDir,
  runId,
  now = new Date(),
} = {}) {
  if (!isValidRunId(runId)) throw new Error('state restore requires a valid runId');
  const doc = await collection.findOne({ _id: INTEGRITY_STATE_ID });
  const problems = validateStateDocument(doc);
  if (problems.length) throw new Error(`persisted state is unusable: ${problems.join('; ')}`);
  mkdirSync(historyDir, { recursive: true });
  const latestPath = path.join(historyDir, 'latest.json');
  if (doc.latest == null) {
    rmSync(latestPath, { force: true });
  } else {
    atomicWriteJson(latestPath, doc.latest);
  }
  atomicWriteJson(stateMetaPath(historyDir), {
    schemaVersion: INTEGRITY_STATE_SCHEMA_VERSION,
    revision: doc.revision,
    expectedRunId: runId,
    restoredAt: new Date(now).toISOString(),
  });
  return { revision: doc.revision, hasLatest: doc.latest != null };
}

/** Atomically persist the current run result using an optimistic revision check. */
export async function persistPersistentState({
  collection,
  historyDir,
  runId,
  source = INTEGRITY_HEARTBEAT_SOURCE,
  now = new Date(),
} = {}) {
  if (!isValidRunId(runId)) throw new Error('state persist requires a valid runId');
  if (!isAllowedHeartbeatSource(source)) throw new Error('state source is not in the allowlist');
  let meta;
  let summary;
  try {
    meta = JSON.parse(readFileSync(stateMetaPath(historyDir), 'utf8'));
    summary = JSON.parse(readFileSync(path.join(historyDir, 'latest.json'), 'utf8'));
  } catch {
    throw new Error('current run state files are missing or unreadable');
  }
  if (!meta || meta.expectedRunId !== runId || !Number.isInteger(meta.revision) || meta.revision < 0) {
    throw new Error('current run does not match the restored persistent state');
  }
  const currentProblems = validateCurrentSummary(summary, { runId });
  if (currentProblems.length) throw new Error(`current run result is unusable: ${currentProblems.join('; ')}`);

  const existing = await collection.findOne({ _id: INTEGRITY_STATE_ID });
  const existingProblems = validateStateDocument(existing);
  if (existingProblems.length) throw new Error(`persisted state is unusable: ${existingProblems.join('; ')}`);
  if (existing.revision !== meta.revision) {
    throw new Error('persisted state changed concurrently; refusing to overwrite');
  }
  const next = buildNextState({ existing, summary, source, now });
  const result = await collection.updateOne(
    { _id: INTEGRITY_STATE_ID, schemaVersion: INTEGRITY_STATE_SCHEMA_VERSION, revision: existing.revision },
    {
      $set: {
        schemaVersion: next.schemaVersion,
        revision: next.revision,
        latest: next.latest,
        history: next.history,
        updatedAt: next.updatedAt,
        lastRunId: next.lastRunId,
      },
    }
  );
  const matched = result?.matchedCount ?? result?.modifiedCount ?? 0;
  if (matched !== 1) {
    throw new Error('persisted state changed concurrently; refusing to overwrite');
  }
  return { revision: next.revision, notificationPending: Boolean(next.latest.notificationPending) };
}
