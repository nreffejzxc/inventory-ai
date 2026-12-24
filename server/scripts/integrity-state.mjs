// Restore and persist the online integrity state collection for GitHub Actions.
//
// `restore` runs before the monitor and writes prior state into the runner's
// temporary history directory plus a revision marker. `persist` runs after the
// monitor, validates the current runId/completion timestamp, and atomically
// updates `integrity_audit_state` with an optimistic revision check. Neither
// command creates collections or deletes documents.

import './lib/load-server-env.mjs';
import mongoose from 'mongoose';

import env, { DATABASE_NAMES } from '../src/config/env.ts';
import { databasesToCheck } from './seed/lib.mjs';
import {
  INTEGRITY_STATE_COLLECTION,
  parseIntegrityStateArgs,
  persistPersistentState,
  restorePersistentState,
} from './lib/integrity-state.mjs';
import { sanitizeIntegrityDetail } from './lib/integrity-security.mjs';

class StateNotChecked extends Error {}

const USAGE = `Restore or persist the online inventory-integrity state document.

Usage:
  node scripts/integrity-state.mjs restore --with-production --history-dir=<path> --run-id=<id>
  node scripts/integrity-state.mjs persist --with-production --history-dir=<path> --run-id=<id> --source=github-actions

The collection integrity_audit_state must already exist; this command never
creates a collection, deletes a document or grants permissions.
`;

async function main() {
  const args = parseIntegrityStateArgs();
  if (args.help) {
    console.log(USAGE);
    return 0;
  }
  if (args.problems.length > 0) {
    throw new StateNotChecked(`invalid arguments:\n  ${args.problems.join('\n  ')}`);
  }
  if (!env.mongodbUri) throw new StateNotChecked('MONGODB_URI is not set. Nothing was written.');
  if (env.mongodbDbName === DATABASE_NAMES.test) {
    throw new StateNotChecked('this shell resolves the TEST database; refusing state access.');
  }
  const [database] = databasesToCheck({ withProduction: true, databaseNames: DATABASE_NAMES });

  await mongoose.connect(env.mongodbUri, {
    dbName: database,
    autoIndex: false,
    autoCreate: false,
  });
  let result;
  try {
    const collection = mongoose.connection.collection(INTEGRITY_STATE_COLLECTION);
    if (args.command === 'restore') {
      result = await restorePersistentState({
        collection,
        historyDir: args.historyDir,
        runId: args.runId,
      });
      console.log(
        `[integrity-state] restore ok database=${database} runId=${args.runId} ` +
          `revision=${result.revision} hadPrevious=${result.hasLatest ? 'yes' : 'no'}`
      );
    } else {
      result = await persistPersistentState({
        collection,
        historyDir: args.historyDir,
        runId: args.runId,
        source: args.source,
      });
      console.log(
        `[integrity-state] persist ok database=${database} runId=${args.runId} ` +
          `revision=${result.revision} notificationPending=${result.notificationPending ? 'yes' : 'no'}`
      );
    }
  } finally {
    await mongoose.disconnect().catch(() => {});
  }
  return 0;
}

try {
  process.exitCode = await main();
} catch (err) {
  console.error(`[integrity-state] NOT CHECKED (exit 2) — ${sanitizeIntegrityDetail(err?.message ?? err)}`);
  process.exitCode = 2;
}
