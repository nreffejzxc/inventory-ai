// `npm run backup:daily` — one unattended run: create, copy off-machine, prune.
//
// This is the body of the Windows Scheduled Task (scripts/run-db-backup.ps1); it
// is deliberately a separate command so the same run can be repeated by hand.
//
// It does three things and no more:
//
//   1. runs `backup:db:encrypted` exactly as documented, so the encryption, the
//      manifest-before-encryption check and the `.sha256` sidecar are unchanged;
//   2. places the new archive AND its sidecar off the machine, verifying the
//      SHA-256 — either into a second local directory (`--copy-to`) or onto a
//      cloud remote (`--cloud`, used by the GitHub Actions schedule, which then
//      reads the archive back from the remote before claiming `verified`), and
//      optionally onto a SECOND cloud remote (`--cloud-secondary`); every
//      configured remote is attempted, and any of them failing fails the run;
//   3. applies the 7-day age policy in every destination, independently, never touching
//      the archive just created: an archive older than `--max-age-days` (7 by default) is
//      removed with its sidecar, and everything younger is kept. A count policy is still
//      available to a caller that omits the window, but the scheduled backup never does.
//
// `--local-only` IS THE ONE EXCEPTION to the off-machine requirement. It writes the
// archive and applies retention in `--out` only, and records `offsite: 'present'`.
// It exists for the laptop's local archive folder, which is the restore drill's
// source — an artifact for testing recovery, not a backup on its own.
//
// WHAT IT DOES NOT DO. It never restores, never writes to a database, never
// needs the private key or the passphrase (encryption uses only the public key),
// and never deletes the newest archive. A failure at any step exits non-zero and
// leaves the local archive in place — a copy that could not be placed in
// OneDrive is still a backup, so it is never removed as compensation.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { BackupSafetyError, assertBackupDir, formatBytes, sha256File } from './backup/lib.mjs';
import { RETENTION_DEFAULTS, parseArchiveName, planRetention } from './backup/retention.mjs';
import { RETENTION_MAX_AGE_DAYS } from './backup/retentionPolicy.mjs';
// `cloudSync.mjs` is imported below the local helpers on purpose: the local path
// is still the one that runs on the owner's laptop, and the cloud path is only
// reached when a remote is configured.
import { notifyInterruptedRuns, notifyRunFailure, notifySuccessfulRun } from './backup/alerts.mjs';
import { describeHeartbeat, sendHeartbeat } from './backup/heartbeat.mjs';
import { deriveTrigger, readProvenance } from './backup/provenance.mjs';
import {
  assertRemote,
  precheckRecent,
  precheckSameDay,
  rcloneRunner,
  readSidecarDigest,
  summarizeRetention,
  syncDestinations,
  syncOffsite,
} from './backup/cloudSync.mjs';
import { closeRunRecord, closeRunStore, openRunRecord } from './backup/runStore.mjs';

const COMMAND = 'backup:daily';

/** The maximum age of an automated backup archive, in days. */
// The ceiling comes from `backup/retentionPolicy.mjs`, the same module the console reads, so the
// policy the page states and the policy this runner enforces cannot drift apart.
const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(here, '..');
const repoRoot = path.resolve(serverRoot, '..');
const encryptedScript = path.join(serverRoot, 'scripts', 'backup-db-encrypted.mjs');

function argValue(name) {
  const prefix = `${name}=`;
  const hit = process.argv.slice(2).find((arg) => arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : '';
}

function fail(message) {
  console.error(`[${COMMAND}] ${message}`);
  process.exitCode = 1;
}

async function listArchives(directory) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => parseArchiveName(entry.name))
    .filter(Boolean)
    .sort((a, b) => b.at.getTime() - a.at.getTime() || (a.name < b.name ? 1 : -1));
}

function runEncryptedBackup({ outDir, recipient }) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [encryptedScript, `--out=${outDir}`, `--recipient=${recipient}`],
      { cwd: serverRoot, env: process.env, stdio: 'inherit' },
    );
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
}

/**
 * Copy an archive and its sidecar into the off-machine directory.
 *
 * WRITE UNDER A TEMPORARY NAME, VERIFY, THEN RENAME. A half-copied `.gpg` under
 * its real name is worse than no copy: it looks like a backup to every later
 * reader, including the retention planner. `rename` is what makes the pair
 * appear complete.
 */
async function copyArchive(archive, destinationDir) {
  const digest = await readSidecarDigest(archive);
  const name = path.basename(archive);
  const destArchive = path.join(destinationDir, name);
  const destSidecar = `${destArchive}.sha256`;

  if (existsSync(destArchive)) {
    const existing = (await sha256File(destArchive)) === digest &&
      existsSync(destSidecar) &&
      (await readSidecarDigest(destArchive)) === digest;
    if (!existing) {
      throw new BackupSafetyError(
        `"${name}" already exists in the off-machine directory with different bytes; nothing was overwritten.`,
      );
    }
    console.log(`[${COMMAND}] copy     : ${name} already present and identical`);
    return { name, digest, copied: false };
  }

  const incomingArchive = `${destArchive}.incoming`;
  const incomingSidecar = `${destSidecar}.incoming`;
  await rm(incomingArchive, { force: true });
  await rm(incomingSidecar, { force: true });

  await copyFile(archive, incomingArchive);
  await copyFile(`${archive}.sha256`, incomingSidecar);

  const copiedDigest = await sha256File(incomingArchive);
  if (copiedDigest !== digest) {
    await rm(incomingArchive, { force: true });
    await rm(incomingSidecar, { force: true });
    throw new BackupSafetyError(
      `copy of "${name}" hashes to ${copiedDigest} but its sidecar records ${digest}; the broken copy was removed.`,
    );
  }

  await rename(incomingArchive, destArchive);
  await rename(incomingSidecar, destSidecar);

  const placedDigest = await sha256File(destArchive);
  if (placedDigest !== digest) {
    throw new BackupSafetyError(
      `"${name}" hashes to ${placedDigest} after being placed in the off-machine directory; expected ${digest}.`,
    );
  }
  console.log(`[${COMMAND}] offsite  : ${destArchive} (${formatBytes((await stat(destArchive)).size)}, sha256 verified)`);
  return { name, digest, copied: true };
}

async function prune(directory, counts, protect, maxAgeDays) {
  const archives = await listArchives(directory);
  if (archives.length === 0) {
    console.log(`[${COMMAND}] retain   : no archives in ${directory}`);
    return [];
  }
  const plan = planRetention(
    archives.map((entry) => entry.name),
    // Age decides when a window is configured; the count buckets are reported only.
    { ...counts, maxAgeDays, now: new Date(), protect },
  );
  for (const name of plan.remove) {
    await rm(path.join(directory, name), { force: true });
    await rm(path.join(directory, `${name}.sha256`), { force: true });
    console.log(`[${COMMAND}] prune    : removed ${name} (+ sidecar)`);
  }
  console.log(
    `[${COMMAND}] retain   : ${plan.keep.length} archive(s) kept in ${directory} ` +
      `(max age ${maxAgeDays}d, ${plan.expired.length} expired)`,
  );
  return plan.remove;
}

// The durable record's identity. A run that is retried by the scheduler is a
// new execution and gets a new id; a repeated write inside one execution
// updates its own row, so the history cannot gain duplicates.
let activeRunId = null;

// What each destination reported, kept for the failure path as well as the success
// one. The aggregate `offsite` cannot say WHICH provider was weak, and a run that
// fails on R2 after Drive verified must still leave that evidence behind: the process
// is about to exit, so anything not written here is lost. `detail` is the runner's own
// failure text, never a credential.
let activeDestinations = null;

// The per-object removal audit, kept for the failure path for the same reason. A cleanup
// that removed three archives and then met an object the provider refused is still a run
// whose evidence has to be written: the process is about to exit, so what is not written
// here is lost. Only the remote reports this; a local removal that throws fails the run.
let activeDeletions = null;

// What the R2 cleanup pass itself found and did. Written to the run record so the console
// can show the policy, the inventory before and after, and every expiry it identified
// without reading the runner's log or this laptop's filesystem.
let activeRetention = null;

// Who this process is, as the runtime reports it. Read once: it cannot change mid-run, and
// every row this execution writes must carry the same answer.
const RUN_PROVENANCE = readProvenance();

/**
 * Open the run record for this execution.
 *
 * Used by two paths — a normal run, and a run whose same-day pre-check could not
 * reach Drive — because both describe the same execution and the failure path is
 * the one that must never be skipped. Setting `activeRunId` first is what lets the
 * outer catch close this row as FAILED and send the one failure alert.
 */
async function beginRunRecord({ runId, trigger, outDir, copyDir, cloud }) {
  activeRunId = runId;
  await openRunRecord({
    runId,
    trigger,
    archiveDir: outDir || null,
    copyDir: copyDir || cloud || null,
    host: process.platform,
    provenance: RUN_PROVENANCE,
  });
}

/**
 * A positive hours window, or 0 when the option is absent.
 *
 * A TYPO MUST NOT TURN THE GUARD OFF. `Number('5h')` is `NaN`, and `NaN > 0` is
 * false, so a bare `Number()` would quietly disable the idempotency guard and let a
 * workflow typo produce duplicate archives instead of a failed job.
 */
function parseHours(raw, flag) {
  if (raw === undefined || raw === null || raw === '') return 0;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new BackupSafetyError(`${flag} must be a positive number of hours, got "${raw}".`);
  }
  return value;
}

/**
 * A positive age window in days.
 *
 * THE SAME TRAP AS `parseHours`: `Number('7d')` is `NaN`, and a bare `NaN` compared
 * against a cutoff would quietly delete every archive or none. A bad value fails the run.
 */
function parseDays(raw, flag) {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new BackupSafetyError(`${flag} must be a positive number of days, got "${raw}".`);
  }
  return value;
}

async function main() {
  const outDir = argValue('--out') || process.env.BACKUP_DIR || '';
  const copyDir = argValue('--copy-to') || process.env.BACKUP_COPY_DIR || '';
  const cloud = argValue('--cloud') || process.env.BACKUP_CLOUD_REMOTE || '';
  // A SECOND offsite provider. Absent means the run has one destination and behaves
  // exactly as it did before this option existed — which is why it is opt-in.
  const secondary = argValue('--cloud-secondary') || process.env.BACKUP_CLOUD_REMOTE_SECONDARY || '';
  const skipIfToday = process.argv.slice(2).includes('--skip-if-today');
  const localOnly = process.argv.slice(2).includes('--local-only');
  const recipient = argValue('--recipient') || process.env.BACKUP_GPG_RECIPIENT || '';
  const runId = argValue('--run-id') || randomUUID();
  // PROVENANCE FIRST, THEN THE TRIGGER IT JUSTIFIES. Under GitHub Actions the platform's
  // event is authoritative — a workflow_dispatch is MANUAL however the step's environment
  // is written, which is how the workflow's unconditional `BACKUP_TRIGGER: SCHEDULED` used
  // to mislabel dispatches. Everywhere else the wrapper's request is honoured (a local
  // Scheduled Task really is scheduled) but cannot be attested; the read path says so.
  const requestedTrigger = argValue('--trigger') || process.env.BACKUP_TRIGGER || 'UNKNOWN';
  const trigger = deriveTrigger({ provenance: RUN_PROVENANCE, requested: requestedTrigger });
  // A refused claim is said out loud: the backup still runs, but the record no longer states
  // something no reader would accept. Only a GitHub `schedule` event can produce SCHEDULED,
  // and only a Worker-dispatched `workflow_dispatch` carrying its marker can produce DISPATCHED.
  const requested = String(requestedTrigger).toUpperCase();
  if (requested === 'SCHEDULED' && trigger !== 'SCHEDULED') {
    console.log(
      `[${COMMAND}] trigger  : SCHEDULED refused — only a GitHub schedule event can claim it; ` +
        `recording ${trigger}.`,
    );
  } else if (requested === 'DISPATCHED' && trigger !== 'DISPATCHED') {
    console.log(
      `[${COMMAND}] trigger  : DISPATCHED refused — only the Cloudflare Worker workflow_dispatch ` +
        `can claim it; recording ${trigger}.`,
    );
  }
  const counts = {
    daily: Number(argValue('--daily') || RETENTION_DEFAULTS.daily),
    weekly: Number(argValue('--weekly') || RETENTION_DEFAULTS.weekly),
    monthly: Number(argValue('--monthly') || RETENTION_DEFAULTS.monthly),
    // Archives the newest-first window keeps regardless of the day/week/month buckets.
    // 0 (the default) is the daily policy; a six-hourly schedule sets it to 8 so the
    // intraday recovery points survive the next run instead of being pruned as a
    // second archive of a day the daily bucket has already filled.
    recent: Number(argValue('--recent') || process.env.BACKUP_RETENTION_RECENT || 0),
  };
  // THE 7-DAY CEILING. The owner replaced the count policy with a maximum age: nothing
  // older than this survives, and anything younger does. A bad value is refused here, in
  // the failure path that already has a run record to close, rather than read as NaN.
  const maxAgeDays = parseDays(
    argValue('--max-age-days') || process.env.BACKUP_RETENTION_MAX_AGE_DAYS || RETENTION_MAX_AGE_DAYS,
    '--max-age-days',
  );

  // A TYPO IN THE WINDOW IS A FAILED RUN, NOT A SILENT EXIT. `parseHours` refuses `5h` — a
  // bare Number() would read it as NaN and switch the guard off — so this run's record is
  // opened first and the refusal is let out; the failure path below then closes that record
  // as FAILED and sends its one alert.
  //
  // The sub-daily equivalent of `--skip-if-today`: skip only when every destination already
  // holds an archive newer than this many hours. Without it a six-hourly schedule would
  // treat its own earlier run as "today is done" and make one backup a day.
  let skipIfRecent;
  try {
    skipIfRecent = parseHours(
      argValue('--skip-if-recent') || process.env.BACKUP_SKIP_IF_RECENT_HOURS,
      '--skip-if-recent',
    );
  } catch (error) {
    await beginRunRecord({ runId, trigger, outDir, copyDir, cloud: cloud || secondary });
    throw error;
  }

  // A previous execution that never finished has no result to write, so this is
  // the first process that can notice it. Best-effort: never affects this run.
  await notifyInterruptedRuns();

  // ONE QUESTION, NOT TWO. The two guards answer different questions — "has today been
  // backed up?" and "has this interval been covered?" — and letting the interval guard
  // silently win would make a caller that passed both behave unlike what it says. A caller
  // that wants no pre-check passes neither.
  //
  // Checked BEFORE the pre-check on purpose: once the pre-check is allowed to run, a skip
  // returns success and this error is never reached, so a contradictory invocation could be
  // answered with "nothing to do". The record is opened first so the failure path still
  // closes a FAILED row and sends its one alert.
  if (skipIfToday && skipIfRecent > 0) {
    await beginRunRecord({ runId, trigger, outDir, copyDir, cloud: cloud || secondary });
    throw new BackupSafetyError(
      'pass either --skip-if-today or --skip-if-recent, not both: they answer different questions.',
    );
  }

  // SAME-DAY IDEMPOTENCY. GitHub can deliver both its schedule and a manual
  // dispatch on one day; the second must not create a second archive, a second
  // run row or a second email. The remote is asked because it is the only place
  // that knows what already landed, and the day is read from the archive's own
  // stamped name rather than from a clock that may have rolled over between the
  // two deliveries.
  //
  // A PRECHECK THAT CANNOT RUN IS A FAILED RUN. Asking Drive requires the OAuth
  // token to be valid and the service to answer; when either is not true this is
  // an execution that produced no backup, so the record is opened first and the
  // error is rethrown into the failure path below (FAILED row + one alert). A
  // successful skip still writes nothing: no archive, no row, no email.
  // THE SAME-DAY GUARD CHECKS EVERY DESTINATION. A run may only be skipped when today's
  // archive is on ALL configured destinations: Drive holding it says nothing about R2, and
  // skipping on Drive's evidence alone would leave the second provider a day behind with no
  // error in any log. A destination that cannot be listed fails the run before the dump,
  // rather than being read as "nothing there".
  const offsiteRemotes = [cloud, secondary].filter(Boolean);
  if (offsiteRemotes.length > 0 && (skipIfRecent > 0 || skipIfToday)) {
    // The two guards take the same wiring and differ only in the question they ask, so
    // the wiring is built once here: a lambda that captured a stale `runId` or `outDir`
    // in one branch only would be a silent asymmetry.
    const precheckOptions = {
      run: rcloneRunner(),
      remotes: offsiteRemotes,
      log: (line) => console.log(`[${COMMAND}] ${line}`),
      beginRun: () => beginRunRecord({ runId, trigger, outDir, copyDir, cloud: cloud || secondary }),
    };
    const precheck = skipIfRecent > 0
      ? await precheckRecent({ ...precheckOptions, withinHours: skipIfRecent })
      : await precheckSameDay(precheckOptions);
    if (precheck.skip) {
      const covered = skipIfRecent > 0
        ? `${precheck.archive} is newer than ${skipIfRecent}h`
        : `${precheck.archive} already exists for ${precheck.dayKey}`;
      console.log(
        `[${COMMAND}] skip     : ${covered} on every destination ` +
          `(${offsiteRemotes.join(', ')}); no second backup was made.`,
      );
      return;
    }
  }

  // Opened before validation on purpose: a run that fails on a bad directory is
  // still an execution the console should be able to see.
  await beginRunRecord({ runId, trigger, outDir, copyDir, cloud: cloud || secondary });

  if (!outDir) {
    throw new BackupSafetyError('no archive directory. Pass --out=<dir> or set BACKUP_DIR.');
  }
  if (!copyDir && !cloud && !secondary && !localOnly) {
    throw new BackupSafetyError(
      'no off-machine destination. Pass --copy-to=<dir> or --cloud=<remote:path>, or set ' +
        'BACKUP_COPY_DIR / BACKUP_CLOUD_REMOTE — a backup on one disk is not a backup.',
    );
  }
  // BOTH remotes are guarded before anything is uploaded: a malformed second remote
  // must fail the run now, not after the first destination has already been written.
  if (cloud) assertRemote(cloud);
  if (secondary) assertRemote(secondary);
  if (!recipient) {
    throw new BackupSafetyError('no GPG recipient. Pass --recipient=<fingerprint> or set BACKUP_GPG_RECIPIENT.');
  }

  const target = assertBackupDir(outDir, { repoRoot });
  const copyTarget = copyDir ? assertBackupDir(copyDir, { repoRoot }) : '';
  if (copyTarget && target === copyTarget) {
    throw new BackupSafetyError('the archive directory and the off-machine directory are the same path.');
  }
  await mkdir(target, { recursive: true });
  if (copyTarget) await mkdir(copyTarget, { recursive: true });

  const before = new Set((await listArchives(target)).map((entry) => entry.name));
  console.log(`[${COMMAND}] start    : ${new Date().toISOString()}`);

  const result = await runEncryptedBackup({ outDir: target, recipient });
  if (result.code !== 0) {
    throw new Error(
      `backup:db:encrypted failed with exit ${result.code ?? result.signal}; no copy was attempted.`,
    );
  }

  const created = (await listArchives(target)).find((entry) => !before.has(entry.name));
  if (!created) {
    throw new Error('the encrypted wrapper reported success but no new archive appeared; nothing copied.');
  }
  const archive = path.join(target, created.name);
  const archiveSize = (await stat(archive)).size;
  console.log(
    `[${COMMAND}] created  : ${created.name} (${formatBytes(archiveSize)})`,
  );

  // OFFSITE FIRST, THEN THE LOCAL COPY. The offsite step is the one that proves the
  // archive left the machine, so its failure must fail the run — and it must do so
  // before retention runs anywhere.
  //
  // EVERY CONFIGURED DESTINATION IS ATTEMPTED, and the run then fails if ANY of them
  // failed. A second provider exists so that one revoked OAuth client or one suspended
  // account is not the end of the offsite copy, and that is only true if the second
  // upload is still tried after the first fails. The converse matters just as much: two
  // destinations where one did not verify is not a dual-destination backup, so anything
  // short of all of them verified leaves `offsite` off 'verified' — the single field
  // `/api/health/backup` reads.
  // ONE LOGGER FOR THE WHOLE DESTINATION. `syncDestinations` logs per-destination status, and
  // `syncOffsite` logs the upload, the read-back verification and every prune it performs. Both
  // need the same sink, or the remote cleanup runs with no line in the Actions log.
  const destinationLog = (line, level) =>
    (level === 'error' ? console.error : console.log)(`[${COMMAND}] ${line}`);
  const { results: offsite, failed, allVerified } = await syncDestinations({
    remotes: [cloud, secondary].filter(Boolean),
    sync: (remote) =>
      syncOffsite({ run: rcloneRunner(), remote, archive, counts, maxAgeDays, now: new Date(), log: destinationLog }),
    log: destinationLog,
  });
  // Collected BEFORE the failure check, so a run that fails on one destination still
  // records what every other destination reported.
  activeDestinations = offsite.map(({ name, remote, status, detail }) => ({ name, remote, status, detail }));
  // Collected before the failure check below, so a run that fails on a LATER step still
  // records what its cleanup deleted and what it could not.
  activeDeletions = offsite.flatMap((entry) => entry.deletions ?? []);
  // The cleanup evidence, taken from a VERIFIED destination's own listing before and after
  // its pass. A run that later fails on the local copy still leaves this behind.
  //
  // A FAILED DESTINATION PRODUCES NO SUMMARY. Nothing was verified, so no prune could have
  // run against confirmed bytes; recording an execution time with empty counts would claim a
  // cleanup that never happened. `summarizeRetention` returns null unless a destination
  // completed upload, read-back and prune.
  activeRetention = summarizeRetention(offsite, { maxAgeDays });
  if (failed.length > 0) {
    // Raised before the local copy and before any retention, so nothing is pruned on
    // the strength of a run that did not reach every destination.
    throw new BackupSafetyError(
      `offsite copy incomplete — ${failed.map((entry) => `${entry.name}: ${entry.detail}`).join('; ')}. ` +
        `The archive stays at ${archive}, but this run is not an offsite-verified backup.`,
    );
  }
  const copy = copyTarget ? await copyArchive(archive, copyTarget) : null;
  const digest = allVerified ? offsite[0].digest : copy ? copy.digest : await readSidecarDigest(archive);

  const pruned = [
    ...(await prune(target, counts, [created.name], maxAgeDays)),
    ...(copyTarget ? await prune(copyTarget, counts, [created.name], maxAgeDays) : []),
    ...offsite.flatMap((entry) => entry.pruned),
  ];

  console.log(
    `[${COMMAND}] OK — ${created.name} created, ` +
      (allVerified
        ? `placed on ${offsite.map((entry) => entry.remote).join(' and ')} and read back verified`
        : localOnly
          ? 'written to the local archive directory only (--local-only: not an offsite copy)'
          : 'copied off-machine and verified') +
      '.',
  );
  console.log(`[${COMMAND}] finish   : ${new Date().toISOString()}`);

  activeRunId = null;
  const recorded = await closeRunRecord({
    runId,
    outcome: 'SUCCESS',
    archive: created.name,
    sha256: digest,
    sizeBytes: archiveSize,
    // The aggregate keeps its meaning: 'verified' means every configured destination
    // was re-downloaded and matched. Per-destination outcomes are stored beside it, so
    // one provider's success can never stand in for another's failure.
    offsite: allVerified ? 'verified' : copy && copy.copied ? 'copied' : 'present',
    destinations: activeDestinations,
    pruned,
    // Every removal attempt, deleted or refused, and the cleanup's own summary.
    deletions: activeDeletions ?? undefined,
    retention: activeRetention ?? undefined,
    detail: null,
  });

  // HEARTBEAT LAST, AND ONLY WHEN BOTH HOLES ARE FILLED. The signal means "a verified
  // archive exists AND its evidence was written", so it goes out after the record write
  // reports success — never after a bare upload, and never after a lost row. The URL only
  // exists as a GitHub secret, so a laptop run cannot satisfy the monitor.
  if (recorded) {
    const beat = await sendHeartbeat({ url: process.env.BACKUP_HEARTBEAT_URL, outcome: 'success' });
    console.log(`[${COMMAND}] heartbeat: ${describeHeartbeat(beat, 'success')}`);
    // A CADENCE SHORTFALL OR AN UNVERIFIED OFFSITE ARCHIVE NEVER REACHES THE
    // FAILURE PATH. Every run can succeed while either condition holds, so the
    // service is asked here, after the result is durable, and stays silent only
    // when both the cadence and the offsite archive are healthy.
    await notifySuccessfulRun(runId);
  } else {
    console.log(`[${COMMAND}] heartbeat: skipped — the run record was not written`);
  }
}

main().catch(async (error) => {
  const message = error instanceof BackupSafetyError
    ? error.message
    : (error && error.message ? error.message : String(error));
  fail(message);
  if (activeRunId) {
    const runId = activeRunId;
    activeRunId = null;
    await closeRunRecord({
      runId,
      outcome: 'FAILED',
      // What each destination reported before the run gave up. The aggregate `offsite`
      // stays 'unknown': a failed run has not verified an offsite copy. Undefined when
      // the failure happened before any destination was attempted, so the field is not
      // rewritten as an empty list.
      destinations: activeDestinations ?? undefined,
      deletions: activeDeletions ?? undefined,
      retention: activeRetention ?? undefined,
      detail: message,
    });
    // After the record is durable, and never able to change the exit status.
    await notifyRunFailure(runId);
    // Active failure signal. The dead-man would notice this 30 hours later; a run that
    // already knows it failed should say so now, so the alert carries the real cause.
    const beat = await sendHeartbeat({ url: process.env.BACKUP_HEARTBEAT_URL, outcome: 'failure' });
    console.log(`[${COMMAND}] heartbeat: ${describeHeartbeat(beat, 'failure')}`);
  }
}).finally(async () => {
  await closeRunStore();
});
