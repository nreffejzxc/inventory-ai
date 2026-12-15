// `npm run backup:drill` — restore the newest encrypted backup into a disposable database
// and prove it matches the manifest.
//
// WHY THIS EXISTS. `backup:db:encrypted --verify` proves the archive can be opened and that
// every file matches the manifest, but it writes nothing. A backup nobody has restored is a
// hypothesis, so this command performs the restore and compares the live result with what the
// archive recorded. The plan it implements is `docs/RESTORE_DRILL_PLAN.md`.
//
// THE DRILL IS THE MOST DANGEROUS READ OF PRODUCTION DATA IN THE REPOSITORY, so every path to
// the wrong place fails closed — and the drill adds guards the existing restore does not have:
//
//   1. the connection string comes ONLY from `DRILL_MONGODB_URI` (or the env var named by
//      `--scratch-uri-env=`). It never falls back to `MONGODB_URI`: a missing variable must
//      stop the drill, not point it at production;
//   2. the resolved host must not be the production host (from `MONGODB_URI`'s host plus
//      `DRILL_FORBIDDEN_HOSTS`) and, when `DRILL_ALLOWED_HOSTS` is set, must be in it;
//   3. the target is exactly `inventoryai_test_db` and the URI must agree with it;
//   4. `restore:db` re-runs its own allowlist, production-name, URI-mismatch, live-connection
//      and `CONFIRM=restore-db` checks, and the drill also requires the phrase before it
//      drops the scratch database or restores;
//   5. the archive is read with the read-only R2 credential; the drill never uploads, never
//      touches retention and never uses the writer token.
//
// CRASH SAFETY. Everything the drill decrypts lives in ONE directory under the OS temp
// directory, named `inventory-ai-drill-*` and carrying `drill-state.json` (tool id + run id +
// phase). On start the command reports any such directory left by an interrupted run. It
// deletes one only with `--cleanup-remnants`, and only when the marker proves it is the
// drill's own; a directory whose name matches but whose marker is missing or foreign is
// reported and left alone. Plaintext is overwritten before it is unlinked (best-effort).
//
// Usage:
//   npm run backup:drill -- --dry-run-only          # download, verify, restore:db --dry-run
//   npm run backup:drill -- --dry-run-only --archive=<path>
//   CONFIRM=restore-db npm run backup:drill          # the full drill
//   npm run backup:drill -- --cleanup-remnants       # remove abandoned drill directories
//   npm run backup:drill -- --recover-state          # clear a marker left before any restore
//   npm run backup:drill -- --abandon-previous       # empty a scratch database left by a crash
//
// Exit codes: 0 all checks passed; 1 a check failed or a legacy v1 archive was found;
// 2 the drill is not configured (no scratch URI, no R2 credential, no archive).
import 'dotenv/config';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import mongoose from 'mongoose';

import { validateArchiveListing } from './backup/archive.mjs';
import {
  DRILL_ARCHIVE_DATABASE,
  DRILL_DIR_PREFIX,
  DRILL_STATE_FILE,
  DRILL_TARGET_DATABASE,
  DRILL_TOOL_ID,
  assertArchiveAge,
  assertArchiveFresh,
  assertDrillHost,
  assertDrillTarget,
  classifyDurableState,
  classifyRemnants,
  clearDurableState,
  clearScratchDatabase,
  compareRestoredToManifest,
  configuredMaxAgeHours,
  durableStatePath,
  persistReport,
  hostFromUri,
  looksInterrupted,
  measureCollection,
  needsScratchCleanup,
  parseArchiveName,
  parseHostList,
  parseSidecar,
  readDurableState,
  secureRemoveOwnedTree,
  selectNewestArchive,
  writeDrillState,
  writeDurableState,
} from './backup/drill.mjs';
import {
  BACKUP_FORMAT,
  RESTORE_CONFIRM_PHRASE,
  BackupSafetyError,
  assertConfirm,
  formatBytes,
  readManifest,
  sha256File,
  verifyBackup,
} from './backup/lib.mjs';
import { assertTools, toolPath } from './backup/tools.mjs';

const COMMAND = 'restore:drill';
const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(here, '..');
const restoreScript = path.join(serverRoot, 'scripts', 'restore-db.mjs');
const DEFAULT_REMOTE = 'R2:inventoryai-backups/backups';

function usage() {
  console.log(`Usage:
  ${COMMAND} --dry-run-only [--archive=<path>] [--from-cloud[=<remote>]]
  CONFIRM=${RESTORE_CONFIRM_PHRASE} ${COMMAND} [--archive=<path>] [--from-cloud[=<remote>]]

Options:
  --dry-run-only            Download, verify and run restore:db --dry-run. Writes no database.
  --archive=<path>          Use an already-downloaded .tar.gz.gpg (its .sha256 must sit beside it).
  --from-cloud[=<remote>]   Resolve and download the newest archive (default ${DEFAULT_REMOTE}).
  --scratch-uri-env=<name>  Environment variable holding the scratch URI (default DRILL_MONGODB_URI).
  --max-age-hours=<n>       Refuse an archive older than n hours. The default is
                            BACKUP_MAX_AGE_HOURS — the backup health check's own threshold
                            (30 when unset) — never the 7-day retention ceiling.
  --report=<path>           Write the run's report JSON to exactly this file (its directory is
                            created if needed). Default: a dated file in DRILL_REPORT_DIR
                            (~/.inventory-ai/drill-reports/).
  --report-detail=<path>    Write the run's report AND the per-collection counts it measured to
                            this file, so a crashed or disputed run can be explained from its own
                            output instead of from a count taken afterwards.
  --keep-scratch            Leave ${DRILL_TARGET_DATABASE} in place after verification.
  --cleanup-remnants        Remove drill directories left by an interrupted run (marker required).
  --recover-state           Clear a durable marker left by a run that stopped before any restore
                            phase. Refuses a marker this drill cannot prove it wrote.
  --abandon-previous        Empty ${DRILL_TARGET_DATABASE} on the scratch host, collection by
                            collection, clear the durable marker, and exit
                            (requires CONFIRM=${RESTORE_CONFIRM_PHRASE}).

Durable state:
  Every run writes restore-drill-state.json outside the OS temp directory (DRILL_STATE_DIR, or
  ~/.inventory-ai/). An interrupted run leaves it behind and a later run reports it. It is removed
  when a run completes, by --recover-state (pre-restore phases only) and by --abandon-previous.
  A marker this drill cannot prove it wrote — another tool's, corrupt or unreadable — is reported and
  never overwritten or deleted; a drill run refuses to start until it is moved aside, while
  --abandon-previous may still empty the scratch database.

Environment:
  DRILL_MONGODB_URI         Scratch MongoDB URI. Never falls back to MONGODB_URI.
  DRILL_STATE_DIR           Directory for the durable marker (default ~/.inventory-ai).
  DRILL_FORBIDDEN_HOSTS     Extra hosts the drill must refuse (comma-separated).
  DRILL_ALLOWED_HOSTS       When set, the scratch host must be one of these.
  DRILL_PINENTRY_TIMEOUT_SECONDS
                            Seconds to wait for the passphrase prompt (default 300). A run
                            without a terminal now asks for it, so this bounds the wait
                            instead of refusing to ask.
  RCLONE_CONFIG_R2_*        Read-only R2 credential for --from-cloud.
  CONFIRM=${RESTORE_CONFIRM_PHRASE}       Required for the restore and for --abandon-previous.`);
}

function argValue(prefix) {
  const hit = process.argv.slice(2).find((arg) => arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : '';
}

function fail(message, code = 1) {
  console.error(`[${COMMAND}] ${message}`);
  process.exitCode = code;
}

function info(message) {
  console.log(`[${COMMAND}] ${message}`);
}

function wait(child) {
  return new Promise((resolve, reject) => {
    let stderr = '';
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
      if (stderr.length > 8_000) stderr = stderr.slice(-8_000);
    });
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal, stderr }));
  });
}

async function runQuiet(command, args) {
  const child = spawn(command, args, {
    cwd: serverRoot,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  child.stdout?.on('data', (chunk) => {
    stdout += String(chunk);
  });
  const result = await wait(child);
  if (result.code !== 0) {
    throw new Error(
      `${path.basename(command)} ${args.join(' ')} failed with exit ${result.code ?? result.signal}` +
        `${result.stderr.trim() ? `: ${result.stderr.trim()}` : ''}`,
    );
  }
  return { stdout, stderr: result.stderr };
}

async function runInherited(command, args, env = {}) {
  const child = spawn(command, args, {
    cwd: serverRoot,
    env: { ...process.env, ...env },
    stdio: 'inherit',
  });
  const result = await wait(child);
  if (result.code !== 0) {
    throw new Error(
      `${path.basename(command)} ${args[0] ?? ''} failed with exit ${result.code ?? result.signal}`,
    );
  }
  return result;
}

/**
 * How long a passphrase prompt may stay unanswered before the run gives up.
 *
 * A number of seconds, because the alternative to a timed prompt is the failure this drill
 * had already been designed around: `--pinentry-mode error` refused to ask at all without a
 * terminal, and an unbounded prompt is a dialog nobody sees and a process that never returns
 * (measured on this host 2026-11-26: gpg still blocked after 20 s with an orphaned pinentry).
 */
function pinentryWaitSeconds(env = process.env) {
  const parsed = Number(env.DRILL_PINENTRY_TIMEOUT_SECONDS);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 300;
}

/**
 * Decrypt with gpg's own agent/pinentry; stdin is inherited so a terminal can answer it.
 *
 * A TERMINAL IS NOT REQUIRED TO BE ASKED. This project's `gpg-agent.conf` pins
 * `pinentry-w32`, a GUI dialog that needs no tty. Suppressing pinentry whenever stdin was
 * not a terminal therefore made the key un-unlockable from a script, a scheduler or an
 * agent's shell — it failed with "No pinentry" while a prompt was one agent call away.
 * The prompt is now always requested, and the wait is bounded instead: a run nobody is
 * watching ends in `BackupSafetyError` after `DRILL_PINENTRY_TIMEOUT_SECONDS`, which is the
 * same refusal the old `error` mode gave, only after the prompt has actually gone unanswered.
 */
async function decryptArchive(archive, output) {
  const child = spawn(
    'gpg',
    ['--yes', '--decrypt', '--output', toolPath(output), toolPath(archive)],
    { cwd: serverRoot, env: process.env, stdio: ['inherit', 'pipe', 'pipe'] },
  );
  const seconds = pinentryWaitSeconds();
  let unanswered = false;
  // `kill` is the only way out of an unanswered pinentry: gpg waits on the agent, and the
  // agent closes the dialog when its client disconnects. Nothing has been written yet.
  const timer = setTimeout(() => {
    unanswered = true;
    child.kill();
  }, seconds * 1000);
  let result;
  try {
    result = await wait(child);
  } finally {
    clearTimeout(timer);
  }
  if (unanswered) {
    throw new BackupSafetyError(
      `Decryption was abandoned after ${seconds} second(s): the passphrase prompt was never ` +
        'answered. The prompt is a pinentry window that a run without a terminal can raise but ' +
        'cannot show you; raise DRILL_PINENTRY_TIMEOUT_SECONDS to wait longer. Nothing was restored.',
    );
  }
  if (result.code !== 0) {
    throw new BackupSafetyError(
      `Decryption failed with exit ${result.code ?? result.signal}. ` +
        'The GPG private key must be present and pinentry must be able to ask for its passphrase.' +
        `${result.stderr.trim() ? ` gpg said: ${result.stderr.trim().slice(0, 500)}` : ''}`,
    );
  }
}

/** Hosts this drill must never use: the configured production host. Never printed. */
function productionHosts() {
  const configured = parseHostList(process.env.DRILL_FORBIDDEN_HOSTS);
  const fromProductionUri = hostFromUri(process.env.MONGODB_URI);
  return [...configured, fromProductionUri].filter(Boolean);
}

function scratchUriFromEnv(envName) {
  return String(process.env[envName] ?? '').trim();
}

async function reportRemnants() {
  const parent = os.tmpdir();
  let entries;
  try {
    entries = await readdir(parent, { withFileTypes: true });
  } catch {
    return { owned: [], unrecognised: [] };
  }
  const candidates = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(DRILL_DIR_PREFIX)) continue;
    const dir = path.join(parent, entry.name);
    let state = null;
    try {
      state = JSON.parse(await readFile(path.join(dir, DRILL_STATE_FILE), 'utf8'));
    } catch {
      // A missing or malformed marker leaves `state` null, so the directory is never owned.
    }
    candidates.push({ name: entry.name, dir, state });
  }
  const { owned, unrecognised } = classifyRemnants(candidates);
  for (const entry of owned) {
    info(
      `remnant  : ${entry.dir} (phase ${entry.state.phase}, ` +
        `${looksInterrupted(entry.state) ? 'restore may be partial' : 'no restore started'})`,
    );
  }
  for (const entry of unrecognised) {
    info(`remnant  : ${entry.dir} has no drill marker — left untouched`);
  }
  if (owned.length || unrecognised.length) {
    info('remnant  : run --cleanup-remnants to remove only the marked drill directories.');
  }
  return { owned, unrecognised };
}

async function reportDurableState(file) {
  const read = await readDurableState(file);
  const verdict = classifyDurableState(read);
  if (verdict.kind === 'absent') return null;

  if (verdict.kind !== 'owned') {
    info(`durable  : ${file} exists but is not this drill's (${verdict.reason}) — left untouched.`);
    info('durable  : --recover-state explains what can be done about it.');
    return { kind: 'unowned', reason: verdict.reason, file };
  }

  const { state } = read;
  info(
    `durable  : ${file} — phase ${state.phase}, run ${state.runId}` +
      `${state.workDir ? `, temp ${state.workDir}` : ''}: ` +
      (looksInterrupted(state)
        ? `a restore may be partial in ${DRILL_TARGET_DATABASE}`
        : 'no restore phase was reached'),
  );
  info(
    'durable  : a completed run clears this marker; --recover-state clears a pre-restore marker, ' +
      '--abandon-previous empties a partial scratch database and then clears it.',
  );
  return { kind: 'owned', state, file };
}

async function cleanupRemnants(remnants) {
  for (const entry of remnants.owned) {
    await secureRemoveOwnedTree(entry.dir, entry.state);
    info(`cleaned  : ${entry.dir}`);
  }
  for (const entry of remnants.unrecognised) {
    info(`kept     : ${entry.dir} (not provably this drill's)`);
  }
}

/**
 * Empty the scratch database, collection by collection, with the restricted scratch user.
 *
 * `dropDatabase` needs `dbAdmin`, which the approved user does not hold and must not be given.
 * `readWrite` permits `dropCollection`, so every collection is dropped and the database is listed
 * again to prove nothing was left behind (`clearScratchDatabase` does both).
 */
async function clearScratchDatabaseOnHost(scratchUri, target) {
  await mongoose.connect(scratchUri, { dbName: target });
  try {
    return await clearScratchDatabase({
      db: mongoose.connection.db,
      connectionName: mongoose.connection.name,
      databaseName: target,
    });
  } finally {
    await mongoose.disconnect().catch(() => {});
  }
}

async function measureRestoredDatabase(scratchUri, manifest) {
  await mongoose.connect(scratchUri, { dbName: DRILL_TARGET_DATABASE });
  try {
    if (mongoose.connection.name !== DRILL_TARGET_DATABASE) {
      throw new BackupSafetyError(
        `the live connection is "${mongoose.connection.name}" but "${DRILL_TARGET_DATABASE}" was resolved.`,
      );
    }
    const db = mongoose.connection.db;
    const restored = [];
    for (const entry of manifest.collections) {
      // A collection with no documents, indexes or options has no namespace after the restore; it is
      // measured as empty (never as a read failure) and reported as a note below.
      restored.push(await measureCollection(db, entry.name));
    }
    // Collections the manifest does not list must be measured too, or the comparison's
    // extra-collection rule could never fire: a leftover would pass the drill unseen.
    const expected = new Set(manifest.collections.map((entry) => entry.name));
    const live = await db.listCollections({}, { nameOnly: true }).toArray();
    for (const { name } of live) {
      if (!name || name.startsWith('system.') || expected.has(name)) continue;
      restored.push({ name, documents: await db.collection(name).countDocuments({}), indexes: [], options: {} });
    }
    return restored;
  } finally {
    await mongoose.disconnect().catch(() => {});
  }
}

async function resolveCloudArchive(remote, maxAgeHours) {
  const listing = await runQuiet('rclone', ['lsf', remote, '--files-only']);
  const names = listing.stdout.split(/\r?\n/).filter(Boolean);
  return selectNewestArchive(names, { maxAgeHours });
}

/** One JSON report line, built the same way for a dry run and a real restore. */
function buildReport({ runId, archive, ageHours, manifest, totals, result, problems, startedAt }) {
  return {
    tool: DRILL_TOOL_ID,
    runId,
    archive,
    archiveAgeHours: Number(ageHours.toFixed(1)),
    format: manifest.format,
    collections: totals.collections,
    documents: totals.documents,
    indexes: totals.indexes,
    options: totals.options,
    result,
    problems,
    durationMs: Date.now() - startedAt,
  };
}

/**
 * Print the report, then keep it. A run that cannot leave a durable artifact is a failed run.
 *
 * The report is printed FIRST so the operator still sees the run's outcome when persistence fails;
 * the failure then propagates and exits non-zero with the reason. A drill whose evidence exists only
 * in a closed terminal proves nothing tomorrow.
 */
/** One line per collection the drill measured, in the shape the detail file records. */
function collectionCountsOf(restored) {
  return (restored ?? [])
    .map((entry) => ({
      name: entry.name,
      documents: Number(entry.documents) || 0,
      indexes: (entry.indexes ?? []).length,
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

async function publishReport(report, { file = '', detail = '', collectionCounts = null } = {}) {
  console.log(`[${COMMAND}] report: ${JSON.stringify(report)}`);
  const written = await persistReport(report, file ? { file } : {});
  console.log(`[${COMMAND}] evidence: ${written}`);
  if (!detail) return;
  // The detail file repeats the report verbatim under `report` rather than flattening it: the report
  // already has a `collections` COUNT, and a flattened array would silently change its type.
  const writtenDetail = await persistReport(
    {
      tool: DRILL_TOOL_ID,
      runId: report.runId,
      archive: report.archive,
      result: report.result,
      report,
      collectionCounts,
    },
    { file: detail },
  );
  console.log(`[${COMMAND}] detail  : ${writtenDetail}`);
}

async function main() {
  if (process.argv.slice(2).includes('--help') || process.argv.slice(2).includes('-h')) {
    usage();
    return;
  }

  const startedAt = Date.now();
  const dryRunOnly = process.argv.slice(2).includes('--dry-run-only');
  const keepScratch = process.argv.slice(2).includes('--keep-scratch');
  const cleanupRequested = process.argv.slice(2).includes('--cleanup-remnants');
  const recoverRequested = process.argv.slice(2).includes('--recover-state');
  const abandonPrevious = process.argv.slice(2).includes('--abandon-previous');
  const archiveArg = argValue('--archive=');
  // `--report=<path>` names the exact file this run's report is written to, so a drill can leave its
  // full report in the evidence directory it belongs to instead of only the default report folder.
  const reportFlag = process.argv.slice(2).find((arg) => arg === '--report' || arg.startsWith('--report='));
  let reportFile = '';
  if (reportFlag !== undefined) {
    reportFile = reportFlag.includes('=') ? reportFlag.slice(reportFlag.indexOf('=') + 1).trim() : '';
    if (!reportFile) {
      fail('--report needs a path: --report=<path>.', 2);
      return;
    }
    reportFile = path.resolve(reportFile);
  }
  // The detail file is the report PLUS every collection the run measured, so the numbers behind a
  // result survive the terminal it was printed in.
  const detailFlag = process.argv.slice(2).find(
    (arg) => arg === '--report-detail' || arg.startsWith('--report-detail='),
  );
  let detailFile = '';
  if (detailFlag !== undefined) {
    detailFile = detailFlag.includes('=') ? detailFlag.slice(detailFlag.indexOf('=') + 1).trim() : '';
    if (!detailFile) {
      fail('--report-detail needs a path: --report-detail=<path>.', 2);
      return;
    }
    detailFile = path.resolve(detailFile);
  }
  const cloudArg = process.argv.slice(2).find((arg) => arg === '--from-cloud' || arg.startsWith('--from-cloud='));
  const scratchEnvName = argValue('--scratch-uri-env=') || 'DRILL_MONGODB_URI';
  // HOURS, NOT DAYS. The window that matters is the six-hourly schedule, and the health endpoint
  // already calls an archive older than 30 hours stale; a day-granularity window could not express it.
  const ageArgRaw = argValue('--max-age-hours=');
  let maxAgeHours = configuredMaxAgeHours();

  // A renamed option is refused by name: silently falling back to the default would look like the
  // caller's window was honoured.
  if (argValue('--max-age-days=')) {
    fail(
    `--max-age-days was replaced by --max-age-hours (the backup health threshold is ${maxAgeHours}).`,
    2,
  );
    return;
  }

  if (ageArgRaw) {
    const ageArg = Number(ageArgRaw);
    if (!Number.isFinite(ageArg) || ageArg <= 0) {
      fail('--max-age-hours must be a positive number.', 2);
      return;
    }
    maxAgeHours = ageArg;
  }

  const durablePath = durableStatePath();
  const durable = await reportDurableState(durablePath);
  const remnants = await reportRemnants();
  if (cleanupRequested) {
    await cleanupRemnants(remnants);
    if (durable?.kind === 'owned') {
      info(
        'durable  : marker kept — run --recover-state (pre-restore phases) or --abandon-previous ' +
          'to empty a possible partial scratch database and clear it.',
      );
    } else if (durable) {
      info('durable  : marker kept — it is not this drill\'s, so it is never removed automatically.');
    }
    return;
  }

  // Recovery of a durable marker is explicit and never destructive to someone else's file.
  if (recoverRequested) {
    if (!durable) {
      info('recover  : no durable marker — nothing to recover.');
      return;
    }
    if (durable.kind !== 'owned') {
      fail(
        `refusing to clear "${durablePath}": it is not this drill's (${durable.reason}). ` +
          'A marker the drill cannot prove it wrote is never overwritten or deleted. Inspect that ' +
          'file and move it aside yourself if it is stale, or set DRILL_STATE_DIR to a new directory.',
        1,
      );
      return;
    }
    if (needsScratchCleanup(durable.state)) {
      fail(
        `refusing to clear "${durablePath}": it records phase "${durable.state.phase}", so ` +
          `${DRILL_TARGET_DATABASE} may hold a partial restore. Run --abandon-previous ` +
          `(CONFIRM=${RESTORE_CONFIRM_PHRASE}), which empties the scratch database and then clears the marker.`,
        1,
      );
      return;
    }
    await clearDurableState(durablePath);
    info(
      `recover  : cleared "${durablePath}" (phase "${durable.state.phase}"); no restore phase was ` +
        `reached, so ${DRILL_TARGET_DATABASE} was not written.`,
    );
    return;
  }

  const scratchUri = scratchUriFromEnv(scratchEnvName);
  if (!scratchUri) {
    fail(
      `not configured: ${scratchEnvName} is not set. The drill never falls back to MONGODB_URI. ` +
        `Set ${scratchEnvName} to an isolated "${DRILL_TARGET_DATABASE}" deployment.`,
      2,
    );
    return;
  }

  const forbiddenHosts = productionHosts();
  const allowedHosts = parseHostList(process.env.DRILL_ALLOWED_HOSTS);
  const host = assertDrillHost({ drillUri: scratchUri, forbiddenHosts, allowedHosts });
  const target = assertDrillTarget({ drillUri: scratchUri, databaseName: DRILL_TARGET_DATABASE });
  info(`scratch  : ${host} / ${target}`);

  if (abandonPrevious) {
    assertConfirm(process.env.CONFIRM, RESTORE_CONFIRM_PHRASE);
    const cleared = await clearScratchDatabaseOnHost(scratchUri, target);
    await clearDurableState(durablePath).catch((error) => {
      info(
        `WARNING  : the durable marker was kept (${error?.message ?? error}). ` +
          'It is not this drill\'s to delete — move it aside yourself if it is stale.',
      );
    });
    info(
      `scratch  : cleared ${cleared.collections} collection(s) in ${target} on ${host}; ` +
        'the next drill starts clean.',
    );
    return;
  }

  // An unowned marker would fail the run halfway through (the first state write refuses it), so the
  // refusal is moved here, before anything is downloaded or a work directory is created.
  if (durable && durable.kind !== 'owned') {
    fail(
      `refusing to start: the durable marker "${durablePath}" exists but is not this drill's ` +
        `(${durable.reason}). It is never overwritten or deleted, so the run would fail part-way. ` +
        'Inspect that file and move it aside yourself if it is stale, or set DRILL_STATE_DIR to a new ' +
        'directory. --abandon-previous still empties the scratch database.',
      1,
    );
    return;
  }

  const wantsCloud = cloudArg !== undefined || !archiveArg;
  if (wantsCloud) {
    const remote = cloudArg?.includes('=') ? cloudArg.slice(cloudArg.indexOf('=') + 1) : DEFAULT_REMOTE;
    if (!process.env.RCLONE_CONFIG_R2_ACCESS_KEY_ID) {
      fail('not configured: RCLONE_CONFIG_R2_* (read-only) is not set, so the archive cannot be read.', 2);
      return;
    }
    if (!remote) {
      fail('--from-cloud needs a remote when the "=" form is used.', 2);
      return;
    }
  }

  await assertTools(runQuiet);
  await mongoose.disconnect().catch(() => {});

  const workDir = await mkdtemp(path.join(os.tmpdir(), DRILL_DIR_PREFIX));
  const runId = path.basename(workDir);
  let state = { runId, startedAt: new Date(startedAt).toISOString(), phase: 'selected', archive: '', format: '' };
  // The durable marker gets the work directory too; the in-directory marker keeps its own shape.
  const persistState = async () => {
    await writeDrillState(workDir, state);
    await writeDurableState(durablePath, { ...state, workDir });
  };
  await persistState();

  let report;
  let exitCode = 0;
  // Filled only after a full restore has been measured, so a dry run never claims counts it did not take.
  let collectionCounts = null;

  try {
    // ---- 1/2. Resolve and download the archive ------------------------------------------
    let archivePath;
    let selected;

    if (archiveArg) {
      archivePath = path.resolve(archiveArg);
      if (!existsSync(archivePath)) {
        fail(`not configured: the archive "${archivePath}" does not exist.`, 2);
        return;
      }
      selected = parseArchiveName(path.basename(archivePath));
      if (!selected) {
        throw new BackupSafetyError(
          `Refusing to drill: "${path.basename(archivePath)}" is not an inventoryai_*.tar.gz.gpg archive, ` +
            'so its age cannot be proved.',
        );
      }
      if (selected.database !== DRILL_ARCHIVE_DATABASE) {
        throw new BackupSafetyError(
          `Refusing to drill: "${selected.archive}" is a "${selected.database}" archive; the drill ` +
            `restores only "${DRILL_ARCHIVE_DATABASE}".`,
        );
      }
      const ageHours = assertArchiveAge({
        archive: selected.archive,
        capturedAt: selected.capturedAt,
        maxAgeHours,
      });
      selected = { ...selected, ageHours };
      if (!existsSync(`${archivePath}.sha256`)) {
        throw new BackupSafetyError(
          `Refusing to drill: "${path.basename(archivePath)}.sha256" does not exist beside the archive.`,
        );
      }
    } else {
      const remote = cloudArg?.includes('=') ? cloudArg.slice(cloudArg.indexOf('=') + 1) : DEFAULT_REMOTE;
      const base = remote.replace(/\/+$/, '');
      info(`source   : ${base} (read-only)`);
      selected = await resolveCloudArchive(base, maxAgeHours);
      info(
        `archive  : ${selected.archive} (${selected.ageHours.toFixed(1)} hour(s) old` +
          `${selected.skippedWithoutSidecar.length ? `, skipped without sidecar: ${selected.skippedWithoutSidecar.join(', ')}` : ''})`,
      );
      state = { ...state, phase: 'downloading', archive: selected.archive };
      await writeDrillState(workDir, state);
      archivePath = path.join(workDir, selected.archive);
      await runQuiet('rclone', ['copyto', `${base}/${selected.archive}`, archivePath]);
      await runQuiet('rclone', ['copyto', `${base}/${selected.sidecar}`, `${archivePath}.sha256`]);
    }

    state = { ...state, archive: selected.archive };
    await persistState();

    // ---- 3. Verify the SHA-256 sidecar BEFORE decryption -------------------------------
    const sidecarText = await readFile(`${archivePath}.sha256`, 'utf8');
    const expected = parseSidecar(sidecarText);
    const actual = await sha256File(archivePath);
    if (actual !== expected) {
      throw new BackupSafetyError(
        `Archive checksum mismatch: the sidecar recorded ${expected}, the bytes are ${actual}. ` +
          'The archive was not decrypted.',
      );
    }
    const archiveInfo = await stat(archivePath);
    info(`checksum : ${expected} (${formatBytes(archiveInfo.size)})`);

    // ---- 4. Decrypt, validate the archive listing, extract, verify the manifest ---------
    const decrypted = path.join(workDir, 'decrypted.tar.gz');
    const extractDir = path.join(workDir, 'extracted');
    info('decrypt  : waiting for gpg-agent/pinentry if the key is protected');
    await decryptArchive(archivePath, decrypted);
    state = { ...state, phase: 'decrypted' };
    await persistState();

    const details = (await runQuiet('tar', ['-tvzf', toolPath(decrypted)])).stdout;
    const entries = (await runQuiet('tar', ['-tzf', toolPath(decrypted)])).stdout;
    const root = validateArchiveListing(details, entries);
    await mkdir(extractDir, { recursive: true });
    await runQuiet('tar', ['-xzf', toolPath(decrypted), '-C', toolPath(extractDir)]);
    await rm(decrypted, { force: true });

    const backupDir = path.join(extractDir, root);
    const manifest = await readManifest(backupDir);
    const verified = await verifyBackup(backupDir, manifest);
    // The filename check happened before decryption; this one is the archive's own evidence.
    assertArchiveFresh(manifest, { maxAgeHours });
    state = { ...state, phase: 'verified-manifest', format: manifest.format };
    await persistState();
    info(
      `manifest : ${manifest.database}, ${manifest.totals.collections} collection(s), ` +
        `${manifest.totals.documents} document(s), ${formatBytes(manifest.totals.uncompressedBytes)} to restore`,
    );
    info(`verified : ${verified.length} file(s) matched the manifest`);
    if (manifest.format !== BACKUP_FORMAT) {
      info(
        `WARNING  : format "${manifest.format}" predates structure capture — no index or ` +
          'collection option can be proved from this archive.',
      );
    }

    // ---- 5. restore:db --dry-run -------------------------------------------------------
    const childEnv = {
      MONGODB_URI: scratchUri,
      MONGODB_DB_NAME: target,
      CONFIRM: RESTORE_CONFIRM_PHRASE,
    };
    state = { ...state, phase: 'dry-run' };
    await persistState();
    info('dry-run  : restore:db --from=<dir> --dry-run');
    await runInherited(process.execPath, [restoreScript, `--from=${backupDir}`, '--dry-run'], childEnv);

    if (dryRunOnly) {
      report = buildReport({
        runId,
        archive: selected.archive,
        ageHours: selected.ageHours,
        manifest,
        totals: {
          collections: manifest.totals.collections,
          documents: manifest.totals.documents,
          indexes: 0,
          options: 0,
        },
        result: 'dry-run',
        problems: [],
        startedAt,
      });
      info('OK — archive verified and restore:db --dry-run passed; nothing was written to a database.');
      await clearDurableState(durablePath).catch((error) => {
        info(`WARNING  : the durable marker was not cleared (${error?.message ?? error}).`);
      });
      // The finally block still removes the decrypted copy before this returns.
      await publishReport(report, { file: reportFile, detail: detailFile });
      return;
    }

    // ---- 6. Confirmation, then the restore --------------------------------------------
    assertConfirm(process.env.CONFIRM, RESTORE_CONFIRM_PHRASE);
    // Drop first so a previous interrupted drill cannot leave collections the manifest does
    // not list, which would otherwise fail the extra-collection check for the wrong reason.
    state = { ...state, phase: 'restoring' };
    await persistState();
    info(`scratch  : clearing ${target} on ${host} before the restore`);
    const before = await clearScratchDatabaseOnHost(scratchUri, target);
    info(`scratch  : cleared ${before.collections} collection(s) left by an earlier run`);

    info(`restore  : ${manifest.totals.documents} document(s) into ${target}`);
    await runInherited(process.execPath, [restoreScript, `--from=${backupDir}`], childEnv);

    // ---- 7/8/9. Independent verification of the live database --------------------------
    state = { ...state, phase: 'verifying' };
    await persistState();
    const restored = await measureRestoredDatabase(scratchUri, manifest);
    for (const entry of restored.filter((item) => item.emptyNamespace)) {
      info(
        `note     : "${entry.name}" holds no documents, indexes or options, so MongoDB created no ` +
          'namespace; it was measured as an empty collection.',
      );
    }
    const comparison = compareRestoredToManifest({ manifest, restored });
    if (detailFile) collectionCounts = collectionCountsOf(restored);
    info(
      `verify   : ${comparison.totals.collections} collection(s), ${comparison.totals.documents} document(s), ` +
        `${comparison.totals.indexes} index(es), ${comparison.totals.options} option(s) checked`,
    );
    for (const problem of comparison.problems) info(`problem  : ${problem}`);

    if (manifest.format !== BACKUP_FORMAT) {
      exitCode = 1;
      info(
        'FINDING  : this is a v1 archive — counts were proved, but no index or collection option ' +
          'could be restored or verified. This is not a pass.',
      );
    }

    // ---- 10. Drop the scratch database and remove the plaintext -------------------------
    if (keepScratch) {
      info(`scratch  : kept ${target} on ${host} (--keep-scratch)`);
    } else {
      const after = await clearScratchDatabaseOnHost(scratchUri, target);
      info(`scratch  : cleared ${after.collections} collection(s) in ${target} on ${host}`);
    }

    await clearDurableState(durablePath).catch((error) => {
      info(`WARNING  : the durable marker was not cleared (${error?.message ?? error}).`);
    });

    report = buildReport({
      runId,
      archive: selected.archive,
      ageHours: selected.ageHours,
      manifest,
      totals: comparison.totals,
      result: !comparison.ok ? 'failed' : manifest.format === BACKUP_FORMAT ? 'pass' : 'legacy-v1',
      problems: comparison.problems,
      startedAt,
    });

    if (!comparison.ok) exitCode = 1;
    if (comparison.ok) {
      info(
        `OK — ${comparison.totals.collections} collection(s) and ${comparison.totals.documents} document(s) ` +
          `matched the manifest; ${comparison.totals.indexes} index(es) and ` +
          `${comparison.totals.options} option(s) recreated.`,
      );
    }
  } finally {
    try {
      state = { ...state, phase: 'cleaning' };
      await writeDrillState(workDir, state).catch(() => {});
      await secureRemoveOwnedTree(workDir);
    } catch (error) {
      info(`WARNING  : could not remove "${workDir}" (${error?.message ?? error}); run --cleanup-remnants.`);
    }
  }

  if (report) {
    await publishReport(report, {
      file: reportFile,
      detail: detailFile,
      collectionCounts,
    });
  }
  if (exitCode !== 0) process.exitCode = exitCode;
}

main().catch((error) => {
  const message = error instanceof BackupSafetyError ? error.message : error?.message ?? String(error);
  fail(message);
});
