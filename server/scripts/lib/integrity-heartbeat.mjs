// Pure half of the hosted integrity heartbeat writer.
//
// The audit remains read-only. This module only turns the monitor's current-run
// latest.json into one small operational document; the writer opens MongoDB and
// upserts that document into `integrity_monitor_heartbeats`. It never imports an
// inventory, ledger, purchase-order or business model.

import { isValidRunId } from './integrity-security.mjs';

export const INTEGRITY_HEARTBEAT_COLLECTION = 'integrity_monitor_heartbeats';
export const INTEGRITY_HEARTBEAT_ID = 'production';
export const INTEGRITY_HEARTBEAT_SOURCE = 'windows-task';
export const INTEGRITY_HEARTBEAT_SOURCES = ['windows-task', 'github-actions'];
export const INTEGRITY_HEARTBEAT_STATUSES = ['UNCHANGED', 'NEW_FINDINGS', 'NOT_CHECKED'];

export function isAllowedHeartbeatSource(value) {
  return typeof value === 'string' && INTEGRITY_HEARTBEAT_SOURCES.includes(value);
}

function valueOf(flag, argv) {
  const prefix = `${flag}=`;
  const values = argv.filter((arg) => arg.startsWith(prefix)).map((arg) => arg.slice(prefix.length));
  if (values.length > 1) return { repeated: true, value: values[0] };
  return values.length === 1 ? { repeated: false, value: values[0] } : null;
}

/** Parse the small CLI. Pure, so every refusal is asserted. */
export function parseHeartbeatArgs(argv = process.argv.slice(2)) {
  const args = Array.isArray(argv) ? argv : [];
  const problems = [];
  const historyDir = valueOf('--history-dir', args);
  const expectedRunId = valueOf('--expected-run-id', args);
  const source = valueOf('--source', args);

  for (const [flag, seen] of [
    ['--history-dir', historyDir],
    ['--expected-run-id', expectedRunId],
    ['--source', source],
  ]) {
    if (seen?.repeated) problems.push(`${flag} was given more than once.`);
  }
  if (!args.includes('--with-production')) {
    problems.push('the heartbeat writer is production-only; pass --with-production.');
  }
  if (!expectedRunId?.value) {
    problems.push('--expected-run-id is required; the heartbeat must match a specific completed run.');
  } else if (!isValidRunId(expectedRunId.value)) {
    problems.push('--expected-run-id must be 1-128 characters from letters, digits, ".", "_", ":" or "-".');
  }
  if (source && !isAllowedHeartbeatSource(source.value)) {
    problems.push(`--source must be one of: ${INTEGRITY_HEARTBEAT_SOURCES.join(', ')}.`);
  }

  for (const arg of args) {
    if (arg.startsWith('--database=') || arg === '--database') {
      problems.push('--database is not accepted. The heartbeat always targets production.');
    } else if (
      arg.startsWith('--') &&
      !/^--(help|with-production|not-checked|history-dir=|expected-run-id=|source=)/.test(arg)
    ) {
      problems.push(`Unknown argument: ${arg}`);
    } else if (!arg.startsWith('--') && !arg.startsWith('-')) {
      problems.push(`Unexpected argument: ${arg}`);
    }
  }

  return {
    help: args.includes('--help') || args.includes('-h'),
    withProduction: args.includes('--with-production'),
    historyDir: historyDir?.value ?? null,
    expectedRunId: expectedRunId?.value ?? null,
    source: source?.value ?? INTEGRITY_HEARTBEAT_SOURCE,
    notChecked: args.includes('--not-checked'),
    problems,
  };
}

function count(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function validDate(value) {
  if (value == null) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Build the one document from a current-run result. A NOT CHECKED result is
 * written too: it must make the hosted endpoint return 503 immediately, not
 * leave the previous fresh value in place. Every other status is a completed
 * audit. The runId must match the current execution and checkedAt must be a
 * completion time at/after startedAt.
 */
export function buildHeartbeat(
  latest,
  {
    now = new Date(),
    database = 'inventoryai_prod_db',
    source = INTEGRITY_HEARTBEAT_SOURCE,
    expectedRunId = null,
  } = {}
) {
  if (!isAllowedHeartbeatSource(source)) {
    throw new Error('heartbeat source is not in the allowlist');
  }
  if (!latest || typeof latest !== 'object') throw new Error('latest.json is not an object');
  if (!isValidRunId(latest.runId)) throw new Error('latest.json has no valid runId');
  if (expectedRunId != null && latest.runId !== expectedRunId) {
    throw new Error('latest.json belongs to a different run; refusing to reuse it');
  }
  const status = latest.status;
  if (!INTEGRITY_HEARTBEAT_STATUSES.includes(status)) {
    throw new Error(`latest.json has an unknown status: ${String(status)}`);
  }
  const startedAt = validDate(latest.startedAt);
  if (!startedAt) throw new Error('latest.json has no valid startedAt timestamp');
  const checkedAt = validDate(latest.checkedAt);
  if (!checkedAt) throw new Error('latest.json has no valid checkedAt timestamp');
  if (checkedAt.getTime() < startedAt.getTime()) {
    throw new Error('latest.json checkedAt predates startedAt; refusing an invalid completion time');
  }
  if (latest.database && latest.database !== database) {
    throw new Error(`latest.json names ${latest.database}, not ${database}`);
  }

  const totals = latest.audit?.totals ?? {};
  return {
    _id: INTEGRITY_HEARTBEAT_ID,
    runId: latest.runId,
    startedAt,
    checkedAt,
    status,
    scannedStockIns: count(latest.audit?.scannedStockIns),
    orphanStockIns: count(totals.orphanStockIns),
    unreceiptedPoStockIns: count(totals.unreceiptedPoStockIns),
    newCount: count(latest.comparison?.newCount),
    resolvedCount: count(latest.comparison?.resolvedCount),
    database,
    source,
    updatedAt: now,
  };
}

/** Explicit NOT CHECKED record when the monitor failed before writing a result. */
export function buildNotCheckedHeartbeat({
  runId,
  now = new Date(),
  database = 'inventoryai_prod_db',
  source = INTEGRITY_HEARTBEAT_SOURCE,
} = {}) {
  if (!isAllowedHeartbeatSource(source)) throw new Error('heartbeat source is not in the allowlist');
  if (!isValidRunId(runId)) throw new Error('a valid runId is required for NOT CHECKED');
  return {
    _id: INTEGRITY_HEARTBEAT_ID,
    runId: runId.trim(),
    startedAt: now,
    checkedAt: now,
    status: 'NOT_CHECKED',
    scannedStockIns: 0,
    orphanStockIns: 0,
    unreceiptedPoStockIns: 0,
    newCount: 0,
    resolvedCount: 0,
    database,
    source,
    updatedAt: now,
  };
}
