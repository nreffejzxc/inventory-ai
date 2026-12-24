// `node scripts/write-integrity-heartbeat.mjs --with-production --expected-run-id=<id>`
//
// Publish the monitor's current-run result to the one operational heartbeat
// document read by `/api/health/integrity`. This is the hosted half of the
// freshness check: UptimeRobot polls that endpoint and alerts when the runner
// stops reporting.
//
// WHAT IS WRITTEN. Exactly one document in `integrity_monitor_heartbeats`, with
// the timestamp, audit status and aggregate counts. No inventory, ledger,
// purchase-order, product, location, user or baseline row is touched.
//
// WHY THE WRITER IS SEPARATE. The audit and the monitor remain read-only. This
// script is the only component allowed to write the heartbeat, it has no repair
// path, and it refuses a latest.json whose runId does not match the current run.

// Loaded from this script's own location, not process.cwd(): the scheduled
// wrapper runs from the repository root, where there is no `.env`.
import './lib/load-server-env.mjs';
import mongoose from 'mongoose';
import { readFile } from 'node:fs/promises';

import env, { DATABASE_NAMES } from '../src/config/env.ts';
import { databasesToCheck } from './seed/lib.mjs';
import {
  INTEGRITY_HEARTBEAT_COLLECTION,
  buildHeartbeat,
  buildNotCheckedHeartbeat,
  parseHeartbeatArgs,
} from './lib/integrity-heartbeat.mjs';
import { sanitizeIntegrityDetail } from './lib/integrity-security.mjs';

class NotChecked extends Error {}

const USAGE = `Publish the current read-only inventory-integrity result to the hosted heartbeat.

Usage:
  node scripts/write-integrity-heartbeat.mjs --with-production --expected-run-id=<id> [options]

Options:
  --with-production          write the production heartbeat (required)
  --expected-run-id=<id>     run id the current latest.json must carry (required)
  --source=<source>          windows-task (default) or github-actions
  --history-dir=<path>       directory holding latest.json (default under LOCALAPPDATA or ~/.local/state)
  --not-checked              write an explicit NOT CHECKED heartbeat when no current result exists
  --help                     this text

The only write is one document in integrity_monitor_heartbeats. No inventory,
ledger, purchase order, product, location, user or baseline row is touched.
`;

function defaultHistoryDir() {
  const base = process.env.LOCALAPPDATA || `${process.env.HOME || ''}/.local/state`;
  return `${base}/InventoryAI/integrity-audit`;
}

async function main() {
  const args = parseHeartbeatArgs();
  if (args.help) {
    console.log(USAGE);
    return 0;
  }
  if (args.problems.length > 0) {
    throw new NotChecked(`invalid arguments:\n  ${args.problems.join('\n  ')}`);
  }
  if (!env.mongodbUri) {
    throw new NotChecked('MONGODB_URI is not set. NOT CHECKED (exit 2). Nothing was written.');
  }
  if (env.mongodbDbName === DATABASE_NAMES.test) {
    throw new NotChecked(
      'this shell resolves the TEST database. Point MONGODB_DB_NAME away from test before writing the heartbeat.'
    );
  }

  const [database] = databasesToCheck({
    withProduction: true,
    databaseNames: DATABASE_NAMES,
  });

  let heartbeat;
  if (args.notChecked) {
    heartbeat = buildNotCheckedHeartbeat({
      runId: args.expectedRunId,
      now: new Date(),
      database,
      source: args.source,
    });
  } else {
    const historyDir = args.historyDir || defaultHistoryDir();
    const latestPath = `${historyDir}/latest.json`;
    let latest;
    try {
      latest = JSON.parse(await readFile(latestPath, 'utf8'));
    } catch {
      throw new NotChecked('current-run latest.json could not be read; refusing to reuse stale state');
    }
    heartbeat = buildHeartbeat(latest, {
      database,
      source: args.source,
      expectedRunId: args.expectedRunId,
    });
  }

  const { _id, ...fields } = heartbeat;
  await mongoose.connect(env.mongodbUri, {
    dbName: database,
    autoIndex: false,
    autoCreate: false,
  });
  try {
    await mongoose.connection.collection(INTEGRITY_HEARTBEAT_COLLECTION).updateOne(
      { _id },
      { $set: fields },
      { upsert: true }
    );
  } finally {
    await mongoose.disconnect();
  }

  console.log(
    `[integrity-heartbeat] ${database} runId=${heartbeat.runId} status=${heartbeat.status} ` +
      `source=${heartbeat.source} checkedAt=${heartbeat.checkedAt.toISOString()} ` +
      `new=${heartbeat.newCount} resolved=${heartbeat.resolvedCount}`
  );
  return 0;
}

try {
  process.exitCode = await main();
} catch (err) {
  const message = sanitizeIntegrityDetail(err?.message ?? err);
  console.error(`[integrity-heartbeat] NOT CHECKED (exit 2) — ${message}`);
  process.exitCode = 2;
}
