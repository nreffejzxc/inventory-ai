// The offsite (Google Drive) half of the daily backup, and the alarm that watches it.
//
// WHY THIS FILE EXISTS. The cloud sync is the only part of the backup that talks
// to a service this repository does not run, so its failure modes are the ones a
// person cannot see: a transfer the provider accepted but did not store, a
// retention pass that removed the newest archive, a second same-day dispatch
// that made a second copy, and a "verified" status granted because a command
// exited 0. Each of those is pinned here against a temporary directory standing
// in for the remote, so none of them depends on credentials or the network.
//
// WHAT IT DOES NOT PROVE. That Google Drive accepts an upload. That needs the
// owner's OAuth token and is stated as unverified in the report rather than
// implied by these tests.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import express from 'express';

import { BackupSafetyError } from '../scripts/backup/lib.mjs';
import {
  assertRemote,
  hasArchiveForDay,
  listRemoteArchives,
  precheckRecent,
  precheckSameDay,
  pruneRemote,
  readSidecarDigest,
  summarizeRetention,
  syncDestinations,
  syncOffsite,
  utcDayKey,
  verifyRemoteArchive,
} from '../scripts/backup/cloudSync.mjs';
import { planRetention } from '../scripts/backup/retention.mjs';
import {
  DEFAULT_BACKUP_CADENCE_OVERDUE_HOURS,
  DEFAULT_BACKUP_CADENCE_WARNING_HOURS,
  DEFAULT_SCHEDULED_RUNS_REQUIRED_24H,
  computeBackupCadence,
  readBackupFreshness,
  scheduledCadence,
} from '../src/services/backupFreshness.service.ts';
import { createHealthHandlers, createHealthRouter } from '../src/routes/health.routes.ts';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(testDir, '..', '..');
const REMOTE = 'drive:InventoryAI-Backups';

/**
 * A stand-in for `rclone`, backed by two local directories.
 *
 * It implements exactly the subcommands the module uses, so the module cannot
 * quietly start depending on another one without a test noticing.
 */
function fakeRclone({ remoteDir, localDir }) {
  const calls = [];
  const run = async (args) => {
    calls.push(args);
    const [command] = args;
    const resolved = (target) => {
      if (target.startsWith(`${REMOTE}/`)) return path.join(remoteDir, target.slice(REMOTE.length + 1));
      if (target === REMOTE) return remoteDir;
      return path.isAbsolute(target) ? target : path.join(localDir, target);
    };
    if (command === 'mkdir') {
      await mkdir(resolved(args.at(-1)), { recursive: true });
      return { stdout: '', stderr: '' };
    }
    if (command === 'lsf') {
      const directory = resolved(args.at(-1));
      const entries = existsSync(directory) ? await readdir(directory, { withFileTypes: true }) : [];
      return {
        stdout: entries
          .filter((entry) => entry.isFile())
          .map((entry) => entry.name)
          .sort()
          .join('\n'),
        stderr: '',
      };
    }
    if (command === 'copyto') {
      // `copyto [--checksum] <source> <destination>`
      const source = resolved(args.at(-2));
      const destination = resolved(args.at(-1));
      await mkdir(path.dirname(destination), { recursive: true });
      await writeFile(destination, await readFile(source));
      return { stdout: '', stderr: '' };
    }
    if (command === 'deletefile') {
      const target = resolved(args[1]);
      if (!existsSync(target)) throw new Error(`rclone deletefile failed: ${args[1]} is not on the remote`);
      const { rm } = await import('node:fs/promises');
      await rm(target, { force: true });
      return { stdout: '', stderr: '' };
    }
    throw new Error(`unexpected rclone subcommand: ${command}`);
  };
  return { run, calls };
}

async function makeArchive(directory, name, contents = 'encrypted-bytes') {
  await mkdir(directory, { recursive: true });
  const archive = path.join(directory, name);
  // Owner-only, like the real archive: these live in a `mkdtemp` directory, and
  // an explicit secure mode keeps that true even where the platform's umask is
  // permissive.
  await writeFile(archive, contents, { mode: 0o600 });
  const { createHash } = await import('node:crypto');
  const digest = createHash('sha256').update(contents).digest('hex');
  await writeFile(`${archive}.sha256`, `${digest}  ${name}\n`, { mode: 0o600 });
  return { archive, digest };
}

async function workspace() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'inventory-ai-cloud-test-'));
  const localDir = path.join(root, 'local');
  const remoteDir = path.join(root, 'remote');
  await mkdir(localDir, { recursive: true });
  await mkdir(remoteDir, { recursive: true });
  return { root, localDir, remoteDir, ...fakeRclone({ remoteDir, localDir }) };
}

const CONFLICT =
  /pass either --skip-if-today or --skip-if-recent, not both: they answer different questions\./;

/**
 * Run the CLI with nothing it could reach: no database, no heartbeat endpoint, and
 * whichever cloud and window configuration the caller passes.
 */
function runCli(args, env = {}) {
  const base = { ...process.env };
  for (const name of [
    'MONGODB_URI',
    'BACKUP_HEARTBEAT_URL',
    'BACKUP_CLOUD_REMOTE',
    'BACKUP_CLOUD_REMOTE_SECONDARY',
    'BACKUP_SKIP_IF_RECENT_HOURS',
  ]) {
    delete base[name];
  }
  const serverRoot = path.join(REPO_ROOT, 'server');
  // Asynchronous on purpose: a test that serves the heartbeat this run sends has to answer
  // on this event loop, and a blocking spawn would hold it shut.
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [path.join(serverRoot, 'scripts', 'backup-daily.mjs'), ...args],
      { cwd: serverRoot, env: { ...base, ...env } },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => child.kill(), 120_000);
    child.on('close', (status) => {
      clearTimeout(timer);
      // The refusal and the run-record warnings go to stderr, the skip and listing lines
      // to stdout, so every assertion reads the two streams together.
      resolve({ result: { status }, output: `${stdout}
${stderr}` });
    });
  });
}

/** Both guards at once: the invocation whose contradiction used to be answered as a skip. */
function runWithBothGuards(env = {}) {
  return runCli(['--skip-if-today', '--skip-if-recent=5'], env);
}

/**
 * A destination that cannot be listed: an empty rclone config defines no such remote, and
 * a machine without rclone fails the spawn instead. Either way the pre-check's own listing
 * is what breaks, never the network.
 */
async function unlistableRemote() {
  // mkdtemp, not a fixed name: the directory is unique and created 0700, so nothing else
  // on the machine can pre-create the config rclone is pointed at or read what is in it.
  const dir = await mkdtemp(path.join(os.tmpdir(), 'inventory-ai-rclone-'));
  const config = path.join(dir, 'empty.conf');
  await writeFile(config, '');
  return { remote: 'zzz-test-nonexistent:/backups', config };
}

describe('cloud remote guard', () => {
  it('accepts remote:folder and refuses everything that is not one', () => {
    assert.equal(assertRemote('gdrive:InventoryAI-Backups'), 'gdrive:InventoryAI-Backups');
    assert.equal(assertRemote(' gdrive:Backups/2026 '), 'gdrive:Backups/2026');

    // A bare word would be read by rclone as a local path.
    assert.throws(() => assertRemote('InventoryAI-Backups'), /remote:folder/);
    // The remote root is where a prune could reach files this job never wrote.
    assert.throws(() => assertRemote('gdrive:'), /must name a folder/);
    assert.throws(() => assertRemote('gdrive:/'), /must name a folder/);
    // Climbing out of the configured folder.
    assert.throws(() => assertRemote('gdrive:Backups/../Other'), /must name a folder/);
    // An option, not a destination.
    assert.throws(() => assertRemote('--dry-run'), /must not start with/);
    assert.throws(() => assertRemote(''), /no cloud remote/);
  });
});

describe('upload, read back, and retention on the remote', () => {
  it('uploads the archive with its sidecar and proves it by re-downloading it', async () => {
    const { run, remoteDir } = await workspace();
    const name = 'inventoryai_prod_db-20261127T024501Z.tar.gz.gpg';
    const { archive, digest } = await makeArchive(path.join(os.tmpdir(), `local-${Date.now()}`), name);

    const result = await syncOffsite({ run, remote: REMOTE, archive, counts: { daily: 14, weekly: 4, monthly: 3 } });

    assert.equal(result.verified, true);
    assert.equal(result.digest, digest);
    // Both halves of the recovery point are on the remote.
    assert.ok(existsSync(path.join(remoteDir, name)));
    assert.ok(existsSync(path.join(remoteDir, `${name}.sha256`)));
    assert.equal(await readSidecarDigest(path.join(remoteDir, name)), digest);
  });

  it('refuses an archive whose offsite bytes do not match the sidecar', async () => {
    const { run, remoteDir } = await workspace();
    const name = 'inventoryai_prod_db-20261127T024501Z.tar.gz.gpg';
    const { digest } = await makeArchive(path.join(os.tmpdir(), `local-${Date.now()}`), name);
    await mkdir(remoteDir, { recursive: true });
    // The provider accepted the bytes and stored something else.
    await writeFile(path.join(remoteDir, name), 'truncated');

    await assert.rejects(
      () => verifyRemoteArchive(run, REMOTE, name, digest),
      /does not match|hashes to/,
    );
  });

  it('fails a corrupted upload without reaching retention', async () => {
    const { run, remoteDir } = await workspace();
    const name = 'inventoryai_prod_db-20261127T024501Z.tar.gz.gpg';
    const older = 'inventoryai_prod_db-20261126T024501Z.tar.gz.gpg';
    await writeFile(path.join(remoteDir, older), 'yesterday');
    const { archive } = await makeArchive(path.join(os.tmpdir(), `local-${Date.now()}`), name);

    const calls = [];
    // The provider accepted the transfer and stored something else.
    const corrupting = async (args) => {
      calls.push(args[0]);
      if (args[0] === 'copyto' && args.at(-1).startsWith(`${REMOTE}/`)) {
        await writeFile(path.join(remoteDir, path.basename(args.at(-1))), 'truncated');
        return { stdout: '', stderr: '' };
      }
      return run(args);
    };

    await assert.rejects(
      () => syncOffsite({ run: corrupting, remote: REMOTE, archive, counts: { daily: 14, weekly: 4, monthly: 3 } }),
      /hashes to/,
    );
    // Verification failed, so no deletion was attempted: yesterday's archive is
    // still the newest copy a restore could use.
    assert.equal(calls.includes('deletefile'), false);
    assert.ok(existsSync(path.join(remoteDir, older)));
  });

  it('takes the expected digest from the sidecar, not from a caller-supplied value', async () => {
    const { run, remoteDir } = await workspace();
    const name = 'inventoryai_prod_db-20261127T024501Z.tar.gz.gpg';
    const { archive, digest } = await makeArchive(path.join(os.tmpdir(), `local-${Date.now()}`), name);

    // `digest` is no longer a parameter. A stray key must neither fail a good
    // upload nor stand in for the sidecar.
    const result = await syncOffsite({
      run,
      remote: REMOTE,
      archive,
      digest: 'c'.repeat(64),
      counts: { daily: 14, weekly: 4, monthly: 3 },
    });

    assert.equal(result.digest, digest);
    assert.equal(await readSidecarDigest(path.join(remoteDir, name)), digest);
  });

  it('keeps the intraday archives whole when --recent asks for them', async () => {
    // Three UTC days, four six-hourly runs each — what the schedule writes in its
    // first three days. One name per day is what the daily bucket keeps.
    const days = ['20261127', '20261128', '20261129'];
    const hours = ['000501', '060501', '120501', '180501'];
    const names = days.flatMap((day) =>
      hours.map((hour) => `inventoryai_prod_db-${day}T${hour}Z.tar.gz.gpg`),
    );

    const seed = async (remoteDir) => {
      for (const name of names) {
        await writeFile(path.join(remoteDir, name), name);
        await writeFile(path.join(remoteDir, `${name}.sha256`), `${'b'.repeat(64)}  ${name}\n`);
      }
    };

    // Without the window, the 00:05 archive of a day is pruned by a later run of the
    // same day: three days of four runs retain exactly three archives.
    const plain = await workspace();
    await mkdir(plain.remoteDir, { recursive: true });
    await seed(plain.remoteDir);
    const withoutRecent = await pruneRemote(plain.run, REMOTE, {
      counts: { daily: 14, weekly: 4, monthly: 3 },
    });
    assert.equal(withoutRecent.kept, 3);

    // `recent: 4` keeps today's four runs as recovery points of their own.
    const windowed = await workspace();
    await mkdir(windowed.remoteDir, { recursive: true });
    await seed(windowed.remoteDir);
    const withRecent = await pruneRemote(windowed.run, REMOTE, {
      counts: { daily: 14, weekly: 4, monthly: 3, recent: 4 },
    });
    assert.equal(withRecent.kept, 6);
    const remaining = await readdir(windowed.remoteDir);
    for (const hour of hours) {
      assert.ok(remaining.includes(`inventoryai_prod_db-20261129T${hour}Z.tar.gz.gpg`));
    }
    // The window is a guarantee about the newest archives only; the older intraday
    // copies still go, which is what keeps the policy bounded.
    assert.equal(remaining.includes('inventoryai_prod_db-20261128T120501Z.tar.gz.gpg'), false);
  });

  it('applies 14/4/3 on the remote and never deletes the newest archive', async () => {
    const { run, remoteDir } = await workspace();
    await mkdir(remoteDir, { recursive: true });
    // 20 consecutive days, plus the sidecars.
    const names = [];
    for (let day = 1; day <= 20; day += 1) {
      const name = `inventoryai_prod_db-202611${String(day).padStart(2, '0')}T024501Z.tar.gz.gpg`;
      names.push(name);
      await writeFile(path.join(remoteDir, name), `bytes-${day}`);
      await writeFile(path.join(remoteDir, `${name}.sha256`), `${'a'.repeat(64)}  ${name}\n`);
    }

    const result = await pruneRemote(run, REMOTE, { counts: { daily: 14, weekly: 4, monthly: 3 } });

    const remaining = await readdir(remoteDir);
    const newest = names.at(-1);
    assert.ok(remaining.includes(newest), 'the newest archive must survive retention');
    // 15, not 14: the daily window is the 14 newest days (Nov 7–20) and the 4th
    // weekly bucket reaches back to the week of Oct 26–Nov 1, whose newest archive
    // is Nov 1. The union is the point — a bucket never deletes what another keeps.
    assert.equal(result.kept, 15);
    assert.equal(result.removed.length, 5);
    for (const name of result.removed) {
      assert.equal(remaining.includes(name), false, `${name} should be gone`);
      assert.equal(remaining.includes(`${name}.sha256`), false, `${name} sidecar should be gone with it`);
    }
    // Unrecognised files are never touched.
    await writeFile(path.join(remoteDir, 'notes.txt'), 'keep me');
    await pruneRemote(run, REMOTE, { counts: { daily: 14, weekly: 4, monthly: 3 } });
    assert.ok((await readdir(remoteDir)).includes('notes.txt'));
  });
});

describe('same-day idempotency', () => {
  it('recognises a run for a given UTC day from the archive name alone', async () => {
    const { run, remoteDir } = await workspace();
    await mkdir(remoteDir, { recursive: true });
    await writeFile(path.join(remoteDir, 'inventoryai_prod_db-20261127T024501Z.tar.gz.gpg'), 'x');

    const archives = await listRemoteArchives(run, REMOTE);
    assert.equal(hasArchiveForDay(archives, '2026-11-27'), true);
    assert.equal(hasArchiveForDay(archives, '2026-11-28'), false);
    assert.equal(utcDayKey(new Date('2026-11-27T23:59:00Z')), '2026-11-27');
  });
});

describe('same-day pre-check failure handling', () => {
  const DAY = '2026-11-27';
  const TODAY = 'inventoryai_prod_db-20261127T024501Z.tar.gz.gpg';

  it('skips without opening a run record when today\'s archive already landed', async () => {
    const { run, remoteDir } = await workspace();
    await writeFile(path.join(remoteDir, TODAY), 'x');
    let opened = 0;

    const result = await precheckSameDay({
      run,
      remotes: [REMOTE],
      dayKey: DAY,
      beginRun: async () => {
        opened += 1;
      },
    });

    assert.equal(result.skip, true);
    assert.equal(result.archive, TODAY);
    // The duplicate delivery must leave no row, no archive and no alert behind.
    assert.equal(opened, 0);
  });

  it('proceeds without opening a run record when today has no archive', async () => {
    const { run } = await workspace();
    let opened = 0;

    const result = await precheckSameDay({
      run,
      remotes: [REMOTE],
      dayKey: DAY,
      beginRun: async () => {
        opened += 1;
      },
    });

    assert.equal(result.skip, false);
    assert.equal(result.archive, null);
    assert.equal(opened, 0);
  });

  it('opens the run record before failing when the OAuth token is rejected', async () => {
    const order = [];
    const runner = async (args) => {
      order.push(args[0]);
      // rclone reports a revoked/expired token on the very first call.
      throw new Error('rclone mkdir failed with exit 1: invalid_grant: Token has been expired or revoked');
    };

    await assert.rejects(
      () =>
        precheckSameDay({
          run: runner,
          remotes: [REMOTE],
          dayKey: DAY,
          beginRun: async () => {
            order.push('record');
          },
        }),
      (error) =>
        error instanceof BackupSafetyError &&
        /same-day pre-check could not list/.test(error.message) &&
        /invalid_grant/.test(error.message),
    );

    // The record exists before the throw, so the caller's failure path has a row
    // to close as FAILED and one alert to send.
    assert.deepEqual(order, ['mkdir', 'record']);
  });

  it('opens the run record when Drive is unreachable after the folder exists', async () => {
    let opened = 0;
    const runner = async (args) => {
      if (args[0] === 'mkdir') return { stdout: '', stderr: '' };
      throw new Error('rclone lsf failed with exit 1: 502 Bad Gateway');
    };

    await assert.rejects(
      () =>
        precheckSameDay({
          run: runner,
          remotes: [REMOTE],
          dayKey: DAY,
          beginRun: async () => {
            opened += 1;
          },
        }),
      (error) => error instanceof BackupSafetyError && /502 Bad Gateway/.test(error.message),
    );
    assert.equal(opened, 1);
  });
});

// THE CONFLICTING GUARDS.
//
// `--skip-if-today` and `--skip-if-recent` answer different questions, so an invocation that
// passes both is a caller mistake, not a scheduling preference. The mistake used to be
// checked AFTER the pre-check, which meant a run whose archive had landed inside the window
// was answered with "skip" and exit 0: the contradiction was silently turned into success.
describe('conflicting skip guards', () => {
  it('exits 1 with a run record, before any destination is listed', async () => {
    // An unlistable destination on purpose: below the pre-check this invocation is decided
    // by what the remote holds, so consulting one here fails the listing instead of reaching
    // the refusal. Nothing leaves the machine.
    const { remote, config } = await unlistableRemote();
    const { result, output } = await runWithBothGuards({ BACKUP_CLOUD_REMOTE: remote, RCLONE_CONFIG: config });

    assert.equal(result.status, 1, output);
    assert.match(output, CONFLICT);
    // The pre-check was never consulted: had it been, its listing failure would be here.
    assert.doesNotMatch(output, /could not list/);

    // The record exists to be closed as FAILED. Nothing opens one before the throw except
    // the interrupted-runs sweep, so a database attempt after the refusal means the failure
    // path had a run id to close.
    const afterThrow = output.slice(output.search(CONFLICT));
    assert.match(afterThrow, /\[backup:run-record\]/);
  });

  it('the skip it used to lose to is real: a fresh archive inside the window skips', async () => {
    const { run, remoteDir } = await workspace();
    // 3.5 hours old, inside the 5-hour window the six-hourly workflow passes.
    const fresh = 'inventoryai_prod_db-20261127T024501Z.tar.gz.gpg';
    await writeFile(path.join(remoteDir, fresh), 'x');
    let opened = 0;

    const result = await precheckRecent({
      run,
      remotes: [REMOTE],
      withinHours: 5,
      now: new Date('2026-11-27T06:00:00Z'),
      beginRun: async () => {
        opened += 1;
      },
    });

    assert.equal(result.skip, true);
    assert.equal(result.archive, fresh);
    // A skip opens no record and sends no alert, which is why the guard above has to be
    // decided before this one is allowed to look at the remote.
    assert.equal(opened, 0);
  });
});

// THE SAME CONFLICT, FROM THE TWO DESTINATION STATES IT USED TO LOSE FROM: one where the
// pre-check would have skipped the delivery, and one where no destination is configured at all.
describe('conflicting skip guards against each destination state', () => {
  it('fails the run even when the pre-check would have skipped it', async () => {
    // The state that used to produce exit 0: an archive inside the five-hour window.
    const { run, remoteDir } = await workspace();
    const fresh = 'inventoryai_prod_db-20261127T024501Z.tar.gz.gpg';
    await writeFile(path.join(remoteDir, fresh), 'x');

    const precheck = await precheckRecent({
      run,
      remotes: [REMOTE],
      withinHours: 5,
      now: new Date('2026-11-27T06:00:00Z'),
      beginRun: async () => {},
    });
    assert.equal(precheck.skip, true, 'the archive must be inside the window');

    // The same invocation at the CLI. The stub cannot cross the process boundary, so the
    // proof the skip never happened is that the destination was never asked: an unlistable
    // one would have failed the listing.
    const { remote, config } = await unlistableRemote();
    const { result, output } = await runWithBothGuards({ BACKUP_CLOUD_REMOTE: remote, RCLONE_CONFIG: config });
    assert.equal(result.status, 1, output);
    assert.match(output, CONFLICT);
    assert.doesNotMatch(output, /could not list/);
  });

  it('fails the run with no remote configured, and still records it', async () => {
    const { result, output } = await runWithBothGuards();
    assert.equal(result.status, 1, output);
    assert.match(output, CONFLICT);

    // The refusal is not swallowed: nothing opens a record before the throw except the
    // interrupted-runs sweep, so a database attempt after it means the failure path had a
    // run id to close — the FAILED row and its alert.
    const afterThrow = output.slice(output.search(CONFLICT));
    assert.match(afterThrow, /\[backup:run-record\]/);
  });
});

// THE SAME-DAY GUARD ACROSS DESTINATIONS.
//
// Skipping a delivery is only safe when EVERY configured destination already holds the
// day's archive. Drive holding it says nothing about R2, and the failure this pins is
// silent: a second dispatch that skips because Drive is current leaves the second
// provider a day behind with no error in the log, the run record or the health probe.
describe('same-day pre-check across destinations', () => {
  const DAY = '2026-11-27';
  const TODAY = 'inventoryai_prod_db-20261127T024501Z.tar.gz.gpg';
  const DRIVE = 'gdrive:InventoryAI-Backups';
  const R2 = 'r2:inventoryai-backups/backups';

  /** rclone stand-in that keeps each remote's objects in its own directory. */
  function multiRemote(dirs) {
    return async (args) => {
      const [command] = args;
      const target = args.at(-1);
      const remote = Object.keys(dirs).find((name) => target === name || target.startsWith(`${name}/`));
      if (!remote) throw new Error(`unexpected rclone target: ${target}`);
      const directory =
        target === remote ? dirs[remote] : path.join(dirs[remote], target.slice(remote.length + 1));
      if (command === 'mkdir') {
        await mkdir(directory, { recursive: true });
        return { stdout: '', stderr: '' };
      }
      if (command === 'lsf') {
        const entries = existsSync(directory) ? await readdir(directory, { withFileTypes: true }) : [];
        return {
          stdout: entries
            .filter((entry) => entry.isFile())
            .map((entry) => entry.name)
            .sort()
            .join('\n'),
          stderr: '',
        };
      }
      throw new Error(`unexpected rclone subcommand: ${command}`);
    };
  }

  async function twoRemotes() {
    const root = await mkdtemp(path.join(os.tmpdir(), 'inventory-ai-precheck-'));
    const driveDir = path.join(root, 'drive');
    const r2Dir = path.join(root, 'r2');
    await mkdir(driveDir, { recursive: true });
    await mkdir(r2Dir, { recursive: true });
    return { driveDir, r2Dir, run: multiRemote({ [DRIVE]: driveDir, [R2]: r2Dir }) };
  }

  it('skips when every destination already holds the day\'s archive', async () => {
    const { driveDir, r2Dir, run } = await twoRemotes();
    await writeFile(path.join(driveDir, TODAY), 'x');
    await writeFile(path.join(r2Dir, TODAY), 'x');
    let opened = 0;

    const result = await precheckSameDay({
      run,
      remotes: [DRIVE, R2],
      dayKey: DAY,
      beginRun: async () => {
        opened += 1;
      },
    });

    assert.equal(result.skip, true);
    assert.equal(result.archive, TODAY);
    assert.deepEqual(result.missing, []);
    assert.deepEqual(
      result.destinations.map((entry) => [entry.remote, entry.archive]),
      [
        [DRIVE, TODAY],
        [R2, TODAY],
      ],
    );
    assert.equal(opened, 0);
  });

  it('does not skip when the second destination is missing the day\'s archive', async () => {
    const { driveDir, run } = await twoRemotes();
    // Drive is current; R2 never received it. This is the exact case the guard used to
    // wave through, because it only ever asked Drive.
    await writeFile(path.join(driveDir, TODAY), 'x');
    let opened = 0;

    const result = await precheckSameDay({
      run,
      remotes: [DRIVE, R2],
      dayKey: DAY,
      beginRun: async () => {
        opened += 1;
      },
    });

    assert.equal(result.skip, false);
    assert.equal(result.archive, null);
    assert.deepEqual(result.missing, [R2]);
    assert.equal(result.destinations[0].archive, TODAY);
    assert.equal(result.destinations[1].archive, null);
    // A skip is a run that never happens: no dump, no upload, no row, no alert.
    assert.equal(opened, 0);
  });

  it('does not skip when only the second destination holds the day\'s archive', async () => {
    const { r2Dir, run } = await twoRemotes();
    await writeFile(path.join(r2Dir, TODAY), 'x');

    const result = await precheckSameDay({ run, remotes: [DRIVE, R2], dayKey: DAY });

    assert.equal(result.skip, false);
    assert.deepEqual(result.missing, [DRIVE]);
  });

  it('skips on the interval, not the day, for a six-hourly schedule', async () => {
    const { driveDir, r2Dir, run } = await twoRemotes();
    const archived = 'inventoryai_prod_db-20261127T060501Z.tar.gz.gpg';
    await writeFile(path.join(driveDir, archived), 'x');
    await writeFile(path.join(r2Dir, archived), 'x');

    // Two hours later the interval is covered, even though a later run would be the
    // same UTC day — which is exactly what `--skip-if-today` got wrong at four a day.
    const inside = await precheckRecent({
      run,
      remotes: [DRIVE, R2],
      withinHours: 5,
      now: new Date('2026-11-27T08:00:00Z'),
    });
    assert.equal(inside.skip, true);
    assert.equal(inside.archive, archived);

    // 12:30 is more than five hours past 06:05, so the next delivery must make one.
    const expired = await precheckRecent({
      run,
      remotes: [DRIVE, R2],
      withinHours: 5,
      now: new Date('2026-11-27T12:30:00Z'),
    });
    assert.equal(expired.skip, false);
    assert.deepEqual(expired.missing, [DRIVE, R2]);
  });

  it('does not skip on the interval when one destination is behind', async () => {
    const { driveDir, r2Dir, run } = await twoRemotes();
    await writeFile(path.join(driveDir, 'inventoryai_prod_db-20261127T060501Z.tar.gz.gpg'), 'x');
    await writeFile(path.join(r2Dir, 'inventoryai_prod_db-20261127T000501Z.tar.gz.gpg'), 'x');

    const result = await precheckRecent({
      run,
      remotes: [DRIVE, R2],
      withinHours: 5,
      now: new Date('2026-11-27T08:00:00Z'),
    });

    assert.equal(result.skip, false);
    assert.deepEqual(result.missing, [R2]);
  });

  it('opens the run record before throwing when the interval pre-check cannot list', async () => {
    let opened = 0;

    await assert.rejects(
      () =>
        precheckRecent({
          run: async () => {
            throw new Error('connection refused');
          },
          remotes: [DRIVE],
          withinHours: 5,
          beginRun: async () => {
            opened += 1;
          },
        }),
      /could not list/,
    );
    assert.equal(opened, 1);
  });

  it('keeps the single-destination behaviour when one remote is configured', async () => {
    const { driveDir, run } = await twoRemotes();
    await writeFile(path.join(driveDir, TODAY), 'x');

    const present = await precheckSameDay({ run, remotes: [DRIVE], dayKey: DAY });
    assert.equal(present.skip, true);
    assert.deepEqual(present.destinations, [{ remote: DRIVE, archive: TODAY }]);

    const absent = await precheckSameDay({ run, remotes: [DRIVE], dayKey: '2026-11-26' });
    assert.equal(absent.skip, false);
  });

  it('fails the run when a destination cannot be listed, even if another is current', async () => {
    const { driveDir, run: driveRun } = await twoRemotes();
    await writeFile(path.join(driveDir, TODAY), 'x');
    let opened = 0;
    // R2 answers with a rejected credential instead of an empty folder: "cannot tell"
    // must never be read as "nothing there", or the guard would skip a backup it cannot
    // prove exists.
    const run = async (args) => {
      if (String(args.at(-1)).startsWith('r2:')) {
        throw new Error('rclone mkdir failed with exit 1: 401 Unauthorized');
      }
      return driveRun(args);
    };

    await assert.rejects(
      () =>
        precheckSameDay({
          run,
          remotes: [DRIVE, R2],
          dayKey: DAY,
          beginRun: async () => {
            opened += 1;
          },
        }),
      (error) =>
        error instanceof BackupSafetyError &&
        /could not list r2:inventoryai-backups\/backups/.test(error.message) &&
        /401 Unauthorized/.test(error.message),
    );
    // The row exists before the throw so the caller can close it as FAILED and alert.
    assert.equal(opened, 1);
  });
});

// TWO DESTINATIONS: Google Drive AND Cloudflare R2.
//
// The rule that matters is not "both uploads ran". It is that a run can only be
// reported as a verified offsite backup when EVERY configured destination was read
// back and matched — and that one provider failing never stops the other from being
// attempted, because the second provider only earns its place if it still receives
// the archive when the first one refuses.
describe('a second offsite destination', () => {
  const REMOTES = ['gdrive:InventoryAI-Backups', 'r2:inventoryai-backups/backups'];

  it('records each destination separately and verifies only when all of them did', async () => {
    const seen = [];
    const { results, failed, allVerified } = await syncDestinations({
      remotes: REMOTES,
      sync: async (remote) => {
        seen.push(remote);
        return { name: 'archive.tar.gz.gpg', digest: remote.startsWith('r2') ? 'b'.repeat(64) : 'a'.repeat(64), pruned: ['old'] };
      },
    });

    assert.deepEqual(seen, REMOTES);
    assert.equal(allVerified, true);
    assert.deepEqual(failed, []);
    // One row per provider, named by its rclone remote, each with its own outcome.
    assert.deepEqual(
      results.map((entry) => [entry.name, entry.remote, entry.status, entry.digest[0]]),
      [
        ['gdrive', REMOTES[0], 'verified', 'a'],
        ['r2', REMOTES[1], 'verified', 'b'],
      ],
    );
  });

  it('keeps going after a failure and never reports the run as verified', async () => {
    const levels = [];
    const attempted = [];
    const { results, failed, allVerified } = await syncDestinations({
      remotes: REMOTES,
      sync: async (remote) => {
        attempted.push(remote);
        if (remote.startsWith('r2')) {
          throw new BackupSafetyError('the archive read back from r2 hashes to 11 but its sidecar records 22');
        }
        return { name: 'archive.tar.gz.gpg', digest: 'a'.repeat(64), pruned: [] };
      },
      log: (_line, level) => levels.push(level ?? 'info'),
    });

    // The failing provider is the SECOND one, and the first has already succeeded;
    // the aggregate must still be false, or one provider's success would stand in for
    // the other's failure.
    assert.equal(allVerified, false);
    assert.deepEqual(attempted, REMOTES);
    assert.equal(results[0].status, 'verified');
    assert.equal(results[1].status, 'failed');
    assert.match(results[1].detail, /sidecar records 22/);
    assert.deepEqual(failed.map((entry) => entry.name), ['r2']);
    // A failed destination is logged at error level, so it is visible in the run log.
    assert.deepEqual(levels, ['info', 'error']);
  });

  it('still attempts the second destination when the first one fails', async () => {
    const attempted = [];
    const { results, allVerified } = await syncDestinations({
      remotes: REMOTES,
      sync: async (remote) => {
        attempted.push(remote);
        if (remote.startsWith('gdrive')) throw new Error('rclone copyto failed with exit 1: unauthorized_client');
        return { name: 'archive.tar.gz.gpg', digest: 'b'.repeat(64), pruned: [] };
      },
    });

    // This is the whole point of a second provider.
    assert.deepEqual(attempted, REMOTES);
    assert.equal(results[1].status, 'verified');
    // R2 having the archive does not make the run a verified dual-destination backup.
    assert.equal(allVerified, false);
    assert.match(results[0].detail, /unauthorized_client/);
  });

  it('verifies nothing when no destination is configured at all', async () => {
    const { results, allVerified } = await syncDestinations({ remotes: [], sync: async () => ({}) });
    assert.deepEqual(results, []);
    // An archive placed nowhere offsite is not a verified offsite copy.
    assert.equal(allVerified, false);
  });
});

describe('freshness verdict', () => {
  const verifiedRun = (overrides = {}) => ({
    runId: 'r1',
    trigger: 'SCHEDULED',
    startedAt: '2026-11-27T02:40:00.000Z',
    finishedAt: '2026-11-27T02:45:00.000Z',
    outcome: 'SUCCESS',
    archive: 'inventoryai_prod_db-20261127T024501Z.tar.gz.gpg',
    sha256: 'b'.repeat(64),
    sizeBytes: 2_200_000,
    offsite: 'verified',
    pruned: [],
    detail: null,
    alert: { kind: null, sentAt: null, error: null },
    ...overrides,
  });

  it('is fresh only for a SUCCESS run carrying a verified offsite archive', async () => {
    const now = new Date('2026-11-27T12:00:00.000Z');
    const fresh = await readBackupFreshness({ now, listRuns: async () => [verifiedRun()] });
    assert.equal(fresh.fresh, true);
    assert.equal(fresh.state, 'fresh');
    assert.equal(fresh.archive, 'inventoryai_prod_db-20261127T024501Z.tar.gz.gpg');

    // A run that only copied locally is not an offsite backup.
    const copied = await readBackupFreshness({
      now,
      listRuns: async () => [verifiedRun({ offsite: 'copied' })],
    });
    assert.equal(copied.fresh, false);
    assert.equal(copied.state, 'missing');

    // A SUCCESS row with no digest cannot be restored from.
    const noDigest = await readBackupFreshness({
      now,
      listRuns: async () => [verifiedRun({ sha256: null })],
    });
    assert.equal(noDigest.fresh, false);

    // A stored timestamp that does not parse must fail closed, not throw out of
    // the service the health route calls.
    const malformed = await readBackupFreshness({
      now,
      listRuns: async () => [verifiedRun({ finishedAt: 'not-a-date' })],
    });
    assert.equal(malformed.fresh, false);
    assert.equal(malformed.lastVerifiedAt, null);
    assert.equal(malformed.ageHours, null);
  });

  it('publishes why the newest failure alert did not reach the operator', async () => {
    const now = new Date('2026-11-27T12:00:00.000Z');
    const REJECTED = 'The email service rejected the message (HTTP 401, unauthorized).';
    const failed = (alert, runId = 'r1') =>
      verifiedRun({ runId, outcome: 'FAILED', archive: null, sha256: null, offsite: 'unknown', alert });
    // A good archive always sits behind these rows, so `fresh` stays true and the alert
    // verdict is the only thing under test.
    const read = (runs) => readBackupFreshness({ now, listRuns: async () => [...runs, verifiedRun()] });

    // The 2026-11-30T12:13Z case: nothing outside the run history said the failure was unreported.
    const rejected = await read([failed({ kind: 'FAILED', sentAt: null, error: REJECTED })]);
    assert.equal(rejected.lastAlertError, REJECTED);
    // A REJECTED ALERT IS AN INCIDENT, NOT A FOOTNOTE: the monitor is told, not just the field.
    assert.equal(rejected.alertingHealthy, false);
    // The archive verdict is separate: an unreported alert never makes a good backup stale.
    assert.equal(rejected.fresh, true);

    // The same failure, its alert delivered: nothing is owed, so nothing is published.
    const delivered = await read([failed({ kind: 'FAILED', sentAt: '2026-11-27T02:46:00.000Z', error: null })]);
    assert.equal(delivered.lastAlertError, null);
    assert.equal(delivered.alertingHealthy, true);

    // AN OLD 401 DOES NOT LINGER: a later failure whose alert went out decides, even though
    // the older row still carries its rejection in the history.
    const repaired = await read([
      failed({ kind: 'FAILED', sentAt: '2026-11-27T02:46:00.000Z', error: null }, 'r-new'),
      failed({ kind: 'FAILED', sentAt: null, error: 'older 401' }, 'r-old'),
    ]);
    assert.equal(repaired.lastAlertError, null);
    assert.equal(repaired.alertingHealthy, true);

    // A later SUCCESS says nothing about the channel: the newest failure still decides.
    const stillBroken = await read([verifiedRun(), failed({ kind: 'FAILED', sentAt: null, error: REJECTED }, 'r-old')]);
    assert.equal(stillBroken.lastAlertError, REJECTED);
    assert.equal(stillBroken.alertingHealthy, false);
  });

  it('turns stale past the threshold, and fails closed when unreadable or empty', async () => {
    const stale = await readBackupFreshness({
      now: new Date('2026-11-29T02:45:00.000Z'),
      maxAgeHours: 30,
      listRuns: async () => [verifiedRun()],
    });
    assert.equal(stale.state, 'stale');
    assert.equal(stale.fresh, false);
    assert.ok(stale.ageHours > 30);

    const none = await readBackupFreshness({ now: new Date(), listRuns: async () => [] });
    assert.equal(none.state, 'missing');
    assert.equal(none.fresh, false);

    const broken = await readBackupFreshness({
      listRuns: async () => {
        throw new Error('connection lost');
      },
    });
    assert.equal(broken.state, 'unreadable');
    assert.equal(broken.fresh, false);
    // The reason is carried, without the connection string.
    assert.match(broken.detail ?? '', /connection lost/);
  });
});

describe('workflow and runner guards', () => {
  const workflow = readFileSync(path.join(REPO_ROOT, '.github/workflows/backup-daily.yml'), 'utf8');
      const runner = readFileSync(path.join(REPO_ROOT, 'server/scripts/backup-daily.mjs'), 'utf8');
    // The pre-check runs before any archive exists, so its failure needs the run
    // record opened for it — otherwise a revoked Drive token produces no durable
    // FAILED row and no alert.
    assert.match(runner, /beginRun: \(\) => beginRunRecord\(/);

  it('schedules itself, with the GitHub schedule as the fallback and no Actions token here', () => {
    // A comment sits between the key and the entry in this file, so the cron is
    // matched across the intervening lines rather than on the next one.
    // HOURLY TICK, FOUR DELIVERIES A DAY. The tick is matched through the comment
    // block that explains the cadence, so the value and the reason stay together;
    // the delivery rate comes from `--skip-if-recent=5`, asserted below.
    assert.match(workflow, /\n\s{2}schedule:[\s\S]{0,900}?- cron: '\d+ \* \* \* \*'/);
    assert.match(workflow, /--skip-if-recent=5/);
    assert.match(workflow, /workflow_dispatch:/);
    // The Cloudflare Worker holds its own Actions token as a Worker secret and calls the API
    // from there; this workflow and its repository secrets still carry no Actions token and
    // never call the GitHub API. The Worker's marker arrives as an ordinary dispatch input.
    assert.doesNotMatch(workflow, /ACTIONS_TOKEN|WORKFLOW_DISPATCH_TOKEN|api\.github\.com\/repos/);
    assert.match(workflow, /dispatch_source:/);
    assert.match(workflow, /BACKUP_DISPATCH_SOURCE: \$\{\{ github\.event\.inputs\.dispatch_source \}\}/);
    assert.match(workflow, /permissions:\s*\n\s*contents: read/);
  });

  it('never carries the private key or the passphrase', () => {
    // The comment above says the key is absent; what must be absent is any way to
    // PUT it there — a secret named for a private key, a passphrase value, or the
    // loopback trick that would let gpg read one from a file.
    assert.doesNotMatch(workflow, /secrets\.[A-Z_]*PRIVATE[A-Z_]*|secrets\.[A-Z_]*PASSPHRASE/i);
    assert.doesNotMatch(workflow, /gpg-passphrase|--passphrase|--pinentry-mode\s+loopback/i);
    assert.match(workflow, /BACKUP_GPG_PUBLIC_KEY/);
    // The job must not write an rclone config file: the token arrives in the env.
    assert.doesNotMatch(workflow, /rclone config|--config /);
  });

  it('runs the cloud mode with the interval guard, and verifies before recording', () => {
    // The guard is dispatch-conditional: the schedule (where `inputs.force` is empty)
    // always sets it, and only an explicit `force: true` omits it, so two deliveries
    // inside the five-hour window cannot gain two archives.
    assert.match(workflow, /args=\(--cloud="\$BACKUP_CLOUD_REMOTE"\)/);
    assert.match(workflow, /if \[ "\$\{\{ inputs\.force \}\}" != "true" \]; then\s*\n\s*args\+=\(--skip-if-recent=5\)/);
    // The interval guard must not be the day-based one: that one suppresses three of
    // every four runs, which is the failure this cadence change exists to avoid.
    // Retention is the owner's 7-day age policy, passed by the active schedule itself.
    assert.match(workflow, /args\+=\(--max-age-days=7\)/);
    // The audit asked for the recent-8 protection to be preserved alongside the age window.
    assert.match(workflow, /args\+=\(--recent=8\)/);
    assert.match(workflow, /force:[\s\S]{0,200}?default: false/);
    assert.doesNotMatch(
      workflow,
      /node scripts\/backup-daily\.mjs --cloud="\$BACKUP_CLOUD_REMOTE" --skip-if-recent=5/,
      'the guard must not be unconditional, or a dispatch could never run a backup',
    );
    // `offsite: 'verified'` may only be recorded for a run whose every configured
    // destination came back verified, and only after the sync ran.
    const verifiedAt = runner.indexOf("offsite: allVerified ? 'verified'");
    const syncAt = runner.indexOf('syncOffsite({ run: rcloneRunner(), remote, archive, counts');
    assert.ok(syncAt > 0, 'the runner must sync through syncOffsite');
    // The active runner passes the age window, a real clock and the job's own logger into
    // that sync, so the cleanup the schedule relies on is the 7-day policy and not an inert
    // default — and its removals reach the Actions log instead of only the run record.
    assert.match(
      runner,
      /syncOffsite\(\{[\s\S]{0,200}?maxAgeDays,[\s\S]{0,80}?now: new Date\(\)[\s\S]{0,40}?log: destinationLog[\s\S]{0,20}?\}\)/,
    );
    assert.ok(verifiedAt > syncAt, 'verified must be recorded only after the sync ran');

    // A SECOND DESTINATION IS ATTEMPTED, RECORDED SEPARATELY, AND CANNOT BE MASKED.
    // Every configured remote goes through `syncDestinations`, which catches per
    // destination (so the second upload is still tried after the first fails) and
    // returns one result per remote plus the aggregate verdict.
    assert.match(runner, /await syncDestinations\(\{/);
    assert.match(runner, /remotes: \[cloud, secondary\]\.filter\(Boolean\)/);
    assert.match(runner, /const \{ results: offsite, failed, allVerified \} = await syncDestinations\(/);
    const failedAt = runner.indexOf('if (failed.length > 0)');
    assert.ok(failedAt > syncAt, 'the failure set is derived from the sync results');
    // The failure throws BEFORE the record is closed, so a run with a failed
    // destination cannot be written as SUCCESS + verified.
    const closeAt = runner.indexOf('await closeRunRecord(');
    assert.ok(failedAt < closeAt, 'a failed destination must fail the run before the record is closed');
    // And the per-destination outcomes are stored beside the aggregate — collected once,
    // so a run that fails on one destination still records every destination's outcome
    // instead of losing them with the process.
    assert.match(runner, /activeDestinations = offsite\.map\(\(\{ name, remote, status, detail \}\)/);
    assert.match(runner, /destinations: activeDestinations,/);
    // The failure path writes the same array, so `destinations[]` is populated for a
    // FAILED run too.
    assert.match(runner, /destinations: activeDestinations \?\? undefined/);
    // destination and behaves exactly as it did before.
    assert.match(runner, /BACKUP_CLOUD_REMOTE_SECONDARY/);
    // destination and behaves exactly as it did before.
    assert.match(runner, /BACKUP_CLOUD_REMOTE_SECONDARY/);
    // And the sync itself is upload → read back → compare → prune.
    const module = readFileSync(path.join(REPO_ROOT, 'server/scripts/backup/cloudSync.mjs'), 'utf8');
    assert.ok(module.indexOf('verifyRemoteArchive(') < module.indexOf('pruneRemote(run, remote'));
    // A destination is only marked verified AFTER its own sync resolved, which is what
    // makes 'verified' a statement about bytes that came back rather than one about a
    // request that was accepted.
    assert.ok(
      module.indexOf("status: 'verified',") > module.indexOf('const synced = await sync(remote)'),
    );
  });
});

// The HTTP contract a monitor actually polls. The service is pinned above; this
// pins that the route EXISTS at `/api/health/backup` (it answered 404 before the
// route was registered), that a fresh verified archive is a 200, and that
// everything else — stale, missing, unreadable — is a 503 so an uptime monitor
// treats it as an incident with no parsing.
describe('GET /api/health/backup', () => {
  const verifiedRun = (overrides = {}) => ({
    runId: 'r1',
    trigger: 'SCHEDULED',
    startedAt: '2026-11-27T02:40:00.000Z',
    finishedAt: '2026-11-27T02:45:00.000Z',
    outcome: 'SUCCESS',
    archive: 'inventoryai_prod_db-20261127T024501Z.tar.gz.gpg',
    sha256: 'c'.repeat(64),
    sizeBytes: 2_200_000,
    offsite: 'verified',
    pruned: [],
    detail: null,
    alert: { kind: null, sentAt: null, error: null },
    ...overrides,
  });

  /** A failed run whose alert Brevo rejected — the state `/backup` must publish. */
  const failedAlertRun = () =>
    verifiedRun({
      outcome: 'FAILED',
      archive: null,
      sha256: null,
      offsite: 'unknown',
      alert: {
        kind: 'FAILED',
        sentAt: null,
        error: 'The email service rejected the message (HTTP 401, unauthorized).',
      },
    });

  async function request(readBackup, run) {
    const app = express();
    app.use('/api/health', createHealthRouter({ readBackup }));
    const server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    try {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api/health/backup`);
      return await run(res, await res.json());
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  it('is mounted and answers 200 for a fresh verified archive', async () => {
    const now = new Date('2026-11-27T12:00:00.000Z');
    await request(
      () =>
        readBackupFreshness({
          now,
          // Four scheduled runs inside the 24 h window: the four-a-day promise this route enforces.
          listRuns: async () => [
            verifiedRun(),
            verifiedRun({ runId: 'r2', startedAt: '2026-11-27T08:40:00.000Z', finishedAt: '2026-11-27T08:45:00.000Z' }),
            verifiedRun({ runId: 'r3', startedAt: '2026-11-27T10:40:00.000Z', finishedAt: '2026-11-27T10:45:00.000Z' }),
            verifiedRun({ runId: 'r4', startedAt: '2026-11-27T11:40:00.000Z', finishedAt: '2026-11-27T11:45:00.000Z' }),
          ],
        }),
      (res, body) => {
        assert.equal(res.status, 200);
        assert.equal(res.headers.get('cache-control'), 'no-store');
        assert.equal(body.state, 'fresh');
        assert.equal(body.fresh, true);
        assert.equal(body.archive, 'inventoryai_prod_db-20261127T024501Z.tar.gz.gpg');
        assert.equal(body.sha256, 'c'.repeat(64));
        assert.equal(body.maxAgeHours, 30);
        assert.ok(body.ageHours > 0);
        // Nothing failed to be reported for this run, so the field is present and empty.
        assert.equal(body.lastAlertError, null);
        // The same exposure class as /api/health/integrity: a verdict, never a
        // connection string, credential or run-record detail.
        assert.deepEqual(
          Object.keys(body).sort(),
          [
            'ageHours',
            'alertingHealthy',
            'archive',
            // Provenance attestation (2026-11-28): the same exposure class — a verdict and
            // a short reason. It says whether the newest SCHEDULED claim came from the GitHub
            // schedule, never which credential or connection produced the archive.
            'attestationReason',
            'attestedAt',
            'automatedRunsLast24h',
            'cadence',
            'detail',
            'dispatchedAttestationReason',
            'dispatchedAttested',
            'dispatchedAttestedAt',
            'dispatchedRunId',
            'dispatchedRunsLast24h',
            'fresh',
            'lastAlertError',
            'lastOutcome',
            'lastOutcomeAt',
            'lastVerifiedAt',
            'maxAgeHours',
            'missedScheduledRuns',
            'scheduledAttested',
            'scheduledCadenceDetail',
            'scheduledRunId',
            'scheduledRunsLast24h',
            'scheduledRunsRequired24h',
            'sha256',
            'state',
            'timestamp',
          ],
        );
      },
    );
  });

  it('answers 503 when a fresh archive has an alert nobody received', async () => {
    // The state that used to answer 200: the archive is good, so the backup half is fine —
    // but the one channel that would report the next failure is the half that is broken.
    const now = new Date('2026-11-27T12:00:00.000Z');
    await request(
      () => readBackupFreshness({ now, listRuns: async () => [verifiedRun(), failedAlertRun()] }),
      (res, body) => {
        assert.equal(res.status, 503);
        assert.equal(body.fresh, true);
        assert.equal(body.alertingHealthy, false);
        assert.equal(
          body.lastAlertError,
          'The email service rejected the message (HTTP 401, unauthorized).',
        );
      },
    );
  });

  it('answers 503 for a stale archive and for no verified run at all', async () => {
    await request(
      () =>
        readBackupFreshness({
          now: new Date('2026-11-30T02:45:00.000Z'),
          maxAgeHours: 30,
          listRuns: async () => [verifiedRun()],
        }),
      (res, body) => {
        assert.equal(res.status, 503);
        assert.equal(body.state, 'stale');
        assert.equal(body.fresh, false);
      },
    );

    // The monitor must see a provider that rejects every alert: the run row carried this
    // from the first failure, but only whoever opened the history saw it.
    await request(
      () => readBackupFreshness({ now: new Date('2026-11-30T02:45:00.000Z'), listRuns: async () => [failedAlertRun()] }),
      (res, body) => {
        assert.equal(res.status, 503);
        assert.match(body.lastAlertError ?? '', /HTTP 401/);
      },
    );

    // A SUCCESS run that only copied locally is NOT a verified offsite backup,
    // so it must not be reported as fresh.
    await request(
      () => readBackupFreshness({ now: new Date(), listRuns: async () => [verifiedRun({ offsite: 'copied' })] }),
      (res, body) => {
        assert.equal(res.status, 503);
        assert.equal(body.state, 'missing');
        assert.equal(body.fresh, false);
      },
    );
  });

  it('answers 503 when the run history cannot be read', async () => {
    await request(
      async () => {
        throw new Error('the backup run history could not be read');
      },
      (res, body) => {
        assert.equal(res.status, 503);
        assert.equal(body.state, 'unreadable');
        assert.equal(body.fresh, false);
        assert.doesNotMatch(JSON.stringify(body), /mongodb(\+|:\/\/)/i);
      },
    );
  });
});


// A WINDOW THAT CANNOT BE READ IS A FAILED RUN. `parseHours` refuses `5h` rather than
// reading it as NaN and silently switching the guard off, and that refusal must still leave
// a record the console can show and an alert can be written for — it used to be thrown
// before any record existed, so the run exited 1 with no row and no mail.
describe('invalid skip window', () => {
  it('opens a run record before refusing the window', async () => {
    // The failure heartbeat is sent only from the branch that holds a run id, and only
    // `beginRunRecord` sets one. A stub endpoint that receives exactly one POST to /fail
    // therefore proves the record existed — no log line, no database, no parsing.
    const paths = [];
    const server = createServer((request, response) => {
      paths.push(request.url);
      response.writeHead(200);
      response.end('ok');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { result, output } = await runCli(['--skip-if-recent=5h'], {
        BACKUP_HEARTBEAT_URL: `http://127.0.0.1:${server.address().port}`,
      });

      assert.equal(result.status, 1, output);
      assert.match(output, /--skip-if-recent must be a positive number of hours, got "5h"/);
      assert.deepEqual(paths, ['/fail']);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});


describe('7-day age retention', () => {
  const NOW = new Date('2026-12-06T12:00:00Z');
  const archiveName = (at) =>
    `inventoryai_prod_db-${at.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')}.tar.gz.gpg`;

  /** Nine days of the schedule: one archive every six hours, ending four hours before NOW. */
  function scheduledHistory() {
    const made = [];
    for (let hoursAgo = 4; hoursAgo <= 9 * 24; hoursAgo += 6) {
      const at = new Date(NOW.getTime() - hoursAgo * 3_600_000);
      made.push({ name: archiveName(at), at });
    }
    return made;
  }

  async function seed(remoteDir, entries) {
    await mkdir(remoteDir, { recursive: true });
    for (const entry of entries) {
      await writeFile(path.join(remoteDir, entry.name), entry.name);
      await writeFile(path.join(remoteDir, `${entry.name}.sha256`), `${'a'.repeat(64)}  ${entry.name}\n`);
    }
  }

  it('keeps every archive younger than 7 days and removes only older ones', async () => {
    const { run, remoteDir } = await workspace();
    const history = scheduledHistory();
    await seed(remoteDir, history);
    const cutoff = NOW.getTime() - 7 * 86_400_000;
    const expired = history.filter((entry) => entry.at.getTime() < cutoff);
    const retained = history.filter((entry) => entry.at.getTime() >= cutoff);
    assert.ok(expired.length > 0 && retained.length > 0, 'the fixture must straddle the window');

    const result = await pruneRemote(run, REMOTE, { maxAgeDays: 7, now: NOW });
    const remaining = await readdir(remoteDir);

    assert.deepEqual(result.expired.sort(), expired.map((entry) => entry.name).sort());
    assert.deepEqual(result.removed.sort(), expired.map((entry) => entry.name).sort());
    assert.equal(result.scanned, history.length);
    for (const entry of retained) {
      assert.ok(remaining.includes(entry.name), `${entry.name} is younger than 7 days and must be kept`);
      assert.ok(remaining.includes(`${entry.name}.sha256`), `${entry.name} sidecar must be kept`);
    }
    for (const entry of expired) {
      assert.equal(remaining.includes(entry.name), false, `${entry.name} is older than 7 days`);
      assert.equal(remaining.includes(`${entry.name}.sha256`), false, `${entry.name} sidecar travels with it`);
    }
  });

  it('never deletes the newest archive, even when it is older than the window', async () => {
    const { run, remoteDir } = await workspace();
    const old = 'inventoryai_prod_db-20200101T000000Z.tar.gz.gpg';
    await seed(remoteDir, [{ name: old, at: new Date('2020-01-01T00:00:00Z') }]);

    const result = await pruneRemote(run, REMOTE, { maxAgeDays: 7, now: NOW });
    const remaining = await readdir(remoteDir);

    assert.equal(result.removed.length, 0);
    assert.ok(remaining.includes(old));
    assert.ok(remaining.includes(`${old}.sha256`));
  });

  it('records a refused archive deletion and continues with the rest', async () => {
    const { run, remoteDir } = await workspace();
    const history = scheduledHistory();
    await seed(remoteDir, history);
    const cutoff = NOW.getTime() - 7 * 86_400_000;
    const expired = history.filter((entry) => entry.at.getTime() < cutoff);
    const blocked = expired[0].name;

    const refusingOne = async (args) => {
      if (args[0] === 'deletefile' && args[1] === `${REMOTE}/${blocked}`) {
        throw new Error('Object is locked by a retention policy');
      }
      return run(args);
    };

    const result = await pruneRemote(refusingOne, REMOTE, { maxAgeDays: 7, now: NOW });
    const remaining = await readdir(remoteDir);

    assert.equal(result.removed.includes(blocked), false);
    assert.ok(remaining.includes(blocked), 'a refused archive is still there');
    assert.ok(remaining.includes(`${blocked}.sha256`), 'its sidecar is not orphaned by the refusal');
    const failure = result.deletions.find((entry) => entry.name === blocked && entry.status === 'failed');
    assert.ok(failure, 'the refusal is recorded');
    assert.match(failure.detail, /locked/);
    // The other expired archives were still removed.
    assert.equal(result.removed.length, expired.length - 1);
    for (const entry of expired.filter((entry) => entry.name !== blocked)) {
      assert.equal(remaining.includes(entry.name), false);
    }
  });

  it('records a sidecar deletion failure without claiming the archive survived it', async () => {
    const { run, remoteDir } = await workspace();
    const history = scheduledHistory();
    await seed(remoteDir, history);

    const refusingSidecars = async (args) => {
      if (args[0] === 'deletefile' && args[1].endsWith('.sha256')) {
        throw new Error('sidecar refused');
      }
      return run(args);
    };

    const result = await pruneRemote(refusingSidecars, REMOTE, { maxAgeDays: 7, now: NOW });
    const failures = result.deletions.filter((entry) => entry.status === 'failed');
    assert.ok(failures.length > 0);
    assert.ok(failures.every((entry) => entry.name.endsWith('.sha256') && /refused/.test(entry.detail)));
    for (const name of result.removed) {
      assert.equal(result.deletions.find((entry) => entry.name === name).status, 'deleted');
    }
  });

  it('leaves unrecognised objects and the protected archive alone', async () => {
    const { run, remoteDir } = await workspace();
    const history = scheduledHistory();
    await seed(remoteDir, history);
    await writeFile(path.join(remoteDir, 'notes.txt'), 'keep me');

    const result = await pruneRemote(run, REMOTE, { maxAgeDays: 7, now: NOW });
    const remaining = await readdir(remoteDir);
    assert.ok(remaining.includes('notes.txt'));
    assert.equal(remaining.includes(history[0].name), true);
    assert.equal(result.removed.includes(history[0].name), false);
  });

  it('keeps the newest eight archives even when the whole set is past the window', () => {
    // The audit asked for the recent-8 protection to survive the age policy. A stalled
    // schedule is exactly when it matters: every archive is old, and the newest eight must
    // still be recovery points.
    const names = [];
    for (let day = 1; day <= 10; day += 1) {
      names.push(`inventoryai_prod_db-202611${String(day).padStart(2, '0')}T000000Z.tar.gz.gpg`);
    }
    const plan = planRetention(names, { maxAgeDays: 7, now: NOW, recent: 8 });
    assert.equal(plan.keep.length, 8);
    assert.deepEqual(plan.remove.sort(), names.slice(0, 2).sort());
    assert.equal(plan.keep.includes(names[9]), true, 'the newest archive is always kept');
  });

  it('refuses a window that is not a positive number of days', () => {
    assert.throws(() => planRetention(['x'], { maxAgeDays: 0 }), /positive number of days/);
    assert.throws(() => planRetention(['x'], { maxAgeDays: -1 }), /positive number of days/);
    assert.throws(() => planRetention(['x'], { maxAgeDays: 'seven' }), /positive number of days/);
  });
});


describe('missed scheduled-run alert', () => {
  const NOW = new Date('2026-12-06T12:00:00Z');
  const VALID_SHA = 'a'.repeat(64);
  const verify = (overrides = {}) => ({
    outcome: 'SUCCESS',
    offsite: 'verified',
    archive: 'inventoryai_prod_db-20261206T060000Z.tar.gz.gpg',
    sha256: VALID_SHA,
    ...overrides,
  });
  const run = (hoursAgo, trigger = 'SCHEDULED', overrides = {}) => ({
    trigger,
    startedAt: new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString(),
    finishedAt: new Date(NOW.getTime() - hoursAgo * 3_600_000 + 60_000).toISOString(),
    ...verify(overrides),
  });

  it('the default floor is the four runs a day the workflow promises', () => {
    assert.equal(DEFAULT_SCHEDULED_RUNS_REQUIRED_24H, 4);
    assert.equal(scheduledCadence([run(2)], NOW).required, DEFAULT_SCHEDULED_RUNS_REQUIRED_24H);
  });

  it('flags fewer than four verified automated deliveries in the trailing 24 hours, counting SCHEDULED and DISPATCHED', () => {
    const cadence = scheduledCadence([run(2), run(8)], NOW, 4);
    assert.equal(cadence.windowHours, 24);
    assert.equal(cadence.scheduledRuns, 2);
    assert.equal(cadence.dispatchedRuns, 0);
    assert.equal(cadence.automatedRuns, 2);
    assert.equal(cadence.required, 4);
    assert.equal(cadence.missed, true);

    // A verified Worker-dispatched delivery is an unattended delivery too: it stands in for the schedule.
    const mixed = scheduledCadence([run(2), run(8, 'DISPATCHED'), run(14, 'DISPATCHED'), run(20)], NOW, 4);
    assert.equal(mixed.scheduledRuns, 2);
    assert.equal(mixed.dispatchedRuns, 2);
    assert.equal(mixed.automatedRuns, 4);
    assert.equal(mixed.missed, false);
  });

  it('does not flag four or more verified deliveries, and never counts manual, stale, failed, unverified or incomplete rows', () => {
    assert.equal(scheduledCadence([run(2), run(8), run(20), run(22)], NOW, 4).missed, false);
    // Exactly at the floor.
    assert.equal(scheduledCadence([run(2), run(8), run(20), run(23)], NOW, 4).scheduledRuns, 4);

    const manual = scheduledCadence([run(2), run(8), run(20), run(1, 'MANUAL')], NOW, 4);
    assert.equal(manual.scheduledRuns, 3, 'a manual run must not stand in for the schedule');
    assert.equal(manual.automatedRuns, 3);
    assert.equal(manual.missed, true);

    // Only the Worker's DISPATCHED trigger counts beside SCHEDULED — the same hold on
    // MANUAL applies to a dispatch that is not marked as the Worker's.
    const manualDispatch = scheduledCadence([run(2), run(8), run(20), run(1, 'MANUAL'), run(1, 'DISPATCHED')], NOW, 4);
    assert.equal(manualDispatch.dispatchedRuns, 1);
    assert.equal(manualDispatch.automatedRuns, 4);
    assert.equal(manualDispatch.missed, false);

    const stale = scheduledCadence([run(25), run(30), run(40), run(41)], NOW, 4);
    assert.equal(stale.scheduledRuns, 0);
    assert.equal(stale.missed, true);

    const excluded = [
      run(1, 'SCHEDULED', { outcome: 'FAILED' }),
      run(2, 'SCHEDULED', { outcome: 'RUNNING' }),
      run(3, 'SCHEDULED', { outcome: 'INTERRUPTED' }),
      run(4, 'SCHEDULED', { outcome: 'UNKNOWN' }),
      run(5, 'CONSOLE'),
      run(6, 'UNKNOWN'),
      run(7, 'WORKER'),
      run(8, 'SCHEDULED', { offsite: 'copied' }),
      run(9, 'SCHEDULED', { offsite: 'present' }),
      run(10, 'SCHEDULED', { offsite: 'missing' }),
      run(11, 'SCHEDULED', { offsite: 'unknown' }),
      run(12, 'SCHEDULED', { offsite: undefined }),
      run(13, 'SCHEDULED', { archive: '' }),
      run(14, 'SCHEDULED', { archive: '   ' }),
      run(15, 'SCHEDULED', { archive: null }),
      run(16, 'SCHEDULED', { archive: 42 }),
      run(17, 'SCHEDULED', { sha256: null }),
      run(18, 'SCHEDULED', { sha256: 'a'.repeat(63) }),
      run(19, 'SCHEDULED', { sha256: 'a'.repeat(65) }),
      run(20, 'SCHEDULED', { sha256: 'A'.repeat(64) }),
      run(21, 'SCHEDULED', { sha256: 'g'.repeat(64) }),
      run(22, 'SCHEDULED', { finishedAt: null }),
      run(23, 'SCHEDULED', { finishedAt: '' }),
      run(24, 'SCHEDULED', { finishedAt: 'not-a-date' }),
      run(25, 'SCHEDULED', { finishedAt: 1720000000000 }),
    ];
    const none = scheduledCadence(excluded, NOW, 4);
    assert.equal(none.scheduledRuns, 0);
    assert.equal(none.dispatchedRuns, 0);
    assert.equal(none.automatedRuns, 0);
    assert.equal(none.missed, true);
  });

  it('places verified deliveries by finishedAt, not by startedAt', () => {
    // Started inside the window, finished outside it: excluded.
    const staleFinish = run(2, 'SCHEDULED', {
      startedAt: new Date(NOW.getTime() - 2 * 3_600_000).toISOString(),
      finishedAt: new Date(NOW.getTime() - 25 * 3_600_000).toISOString(),
    });
    assert.equal(scheduledCadence([staleFinish], NOW, 4).automatedRuns, 0);

    // Started outside the window, finished inside it: included.
    const freshFinish = run(2, 'SCHEDULED', {
      startedAt: new Date(NOW.getTime() - 30 * 3_600_000).toISOString(),
      finishedAt: new Date(NOW.getTime() - 2 * 3_600_000).toISOString(),
    });
    assert.equal(scheduledCadence([freshFinish], NOW, 4).automatedRuns, 1);
  });

  it('answers 200 for a fresh archive with only three verified deliveries in 24 h', async () => {
    // Freshness is independent of the four-a-day cadence count: a fresh verified archive must
    // not turn this endpoint into 503 merely because the trailing-24 h delivery count is short.
    const now = new Date('2026-11-27T12:00:00.000Z');
    const row = (overrides = {}) => ({
      runId: 'r1',
      trigger: 'SCHEDULED',
      startedAt: '2026-11-27T02:40:00.000Z',
      finishedAt: '2026-11-27T02:45:00.000Z',
      outcome: 'SUCCESS',
      archive: 'inventoryai_prod_db-20261127T024501Z.tar.gz.gpg',
      sha256: 'c'.repeat(64),
      sizeBytes: 2_200_000,
      offsite: 'verified',
      pruned: [],
      detail: null,
      alert: { kind: null, sentAt: null, error: null },
      ...overrides,
    });
    const handlers = createHealthHandlers({
      readBackup: () =>
        readBackupFreshness({
          now,
          listRuns: async () => [
            row(),
            row({ runId: 'r2', startedAt: '2026-11-27T08:40:00.000Z', finishedAt: '2026-11-27T08:45:00.000Z' }),
            row({ runId: 'r3', startedAt: '2026-11-27T10:40:00.000Z', finishedAt: '2026-11-27T10:45:00.000Z' }),
          ],
        }),
    });
    let status = 0;
    let body = null;
    const res = {
      setHeader() {},
      status(code) { status = code; return this; },
      json(value) { body = value; return this; },
    };
    await handlers.backup({}, res);
    assert.equal(status, 200);
    assert.equal(body.fresh, true);
    assert.equal(body.alertingHealthy, true);
    assert.equal(body.missedScheduledRuns, true, 'the count stays in the body for compatibility');
    assert.equal(body.automatedRunsLast24h, 3);
    assert.equal(body.cadence.state, 'ok');
  });

  it('answers 503 with the shortfall only when freshness or alerting fails, not on cadence alone', async () => {
    const handlers = createHealthHandlers({
      readBackup: async () => ({
        state: 'fresh',
        fresh: true,
        lastVerifiedAt: NOW.toISOString(),
        ageHours: 1,
        maxAgeHours: 30,
        archive: 'inventoryai_prod_db-20261206T060000Z.tar.gz.gpg',
        sha256: 'a'.repeat(64),
        lastOutcome: 'SUCCESS',
        lastOutcomeAt: NOW.toISOString(),
        detail: null,
        lastAlertError: null,
        alertingHealthy: true,
        scheduledAttested: true,
        attestationReason: null,
        attestedAt: NOW.toISOString(),
        scheduledRunId: 'run-1',
        scheduledRunsLast24h: 2,
        dispatchedRunsLast24h: 0,
        automatedRunsLast24h: 2,
        scheduledRunsRequired24h: 4,
        missedScheduledRuns: true,
        scheduledCadenceDetail:
          '2 of 4 verified automated deliveries landed in the last 24 hours (2 scheduled, 0 dispatched); the workflow asks for 4/day.',
        cadence: computeBackupCadence([], NOW),
      }),
    });
    let status = 0;
    let body = null;
    const res = {
      setHeader() {},
      status(code) { status = code; return this; },
      json(value) { body = value; return this; },
    };
    await handlers.backup({}, res);
    assert.equal(status, 200, 'the shortfall is informational on the freshness endpoint');
    assert.equal(body.missedScheduledRuns, true);
    assert.equal(body.scheduledRunsLast24h, 2);
    assert.equal(body.scheduledRunsRequired24h, 4);
    assert.match(body.scheduledCadenceDetail, /2 of 4 verified automated deliveries landed/);
  });
});

describe('GET /api/health/backup-cadence', () => {
  const NOW = new Date('2026-12-06T12:00:00.000Z');
  const VALID_SHA = 'a'.repeat(64);
  const verified = (hoursAgo, trigger = 'SCHEDULED', overrides = {}) => ({
    runId: `r-${hoursAgo}-${trigger}`,
    trigger,
    startedAt: new Date(NOW.getTime() - hoursAgo * 3_600_000 - 60_000).toISOString(),
    finishedAt: new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString(),
    outcome: 'SUCCESS',
    archive: 'inventoryai_prod_db-20261206T060000Z.tar.gz.gpg',
    sha256: VALID_SHA,
    sizeBytes: 1_000,
    offsite: 'verified',
    pruned: [],
    detail: null,
    alert: { kind: null, sentAt: null, error: null },
    ...overrides,
  });

  async function cadenceRequest(readBackup, run) {
    const app = express();
    app.use('/api/health', createHealthRouter({ readBackup }));
    const server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    try {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api/health/backup-cadence`);
      return await run(res, await res.json());
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  async function backupRequest(readBackup, run) {
    const app = express();
    app.use('/api/health', createHealthRouter({ readBackup }));
    const server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    try {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api/health/backup`);
      return await run(res, await res.json());
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  it('answers 200 for ok, warning and exactly 12/17.999 h, and 503 for 18 h', async () => {
    for (const [hours, status, state] of [
      [0, 200, 'ok'],
      [11.999, 200, 'ok'],
      [12, 200, 'warning'],
      [17.999, 200, 'warning'],
      [18, 503, 'overdue'],
    ]) {
      await cadenceRequest(
        () => readBackupFreshness({ now: NOW, listRuns: async () => [verified(hours)] }),
        (res, body) => {
          assert.equal(res.status, status, `${hours} h`);
          assert.equal(body.state, state, `${hours} h`);
          assert.equal(body.warning, state === 'warning');
          assert.equal(body.overdue, state === 'overdue');
          assert.equal(body.warningAfterHours, 12);
          assert.equal(body.overdueAfterHours, 18);
          assert.equal(res.headers.get('cache-control'), 'no-store');
          assert.ok(body.timestamp);
        },
      );
    }
  });

  it('uses the same raw-millisecond boundary at 12.000 h and 18.000 h', () => {
    const at = (hours) => computeBackupCadence([verified(hours)], NOW);
    assert.equal(at(12 - 1 / 3_600_000).state, 'ok');
    assert.equal(at(12).state, 'warning');
    assert.equal(at(18 - 1 / 3_600_000).state, 'warning');
    assert.equal(at(18).state, 'overdue');
  });

  it('answers 503 missing when no verified automated delivery exists', async () => {
    for (const rows of [
      [],
      [verified(1, 'MANUAL')],
      [verified(1, 'SCHEDULED', { offsite: 'copied' })],
      [verified(1, 'SCHEDULED', { outcome: 'FAILED' })],
    ]) {
      await cadenceRequest(
        () => readBackupFreshness({ now: NOW, listRuns: async () => rows }),
        (res, body) => {
          assert.equal(res.status, 503);
          assert.equal(body.state, 'missing');
          assert.equal(body.lastVerifiedAt, null);
          assert.equal(body.ageHours, null);
        },
      );
    }
  });

  it('answers 503 unreadable when the run history cannot be read', async () => {
    await cadenceRequest(
      () => readBackupFreshness({ now: NOW, listRuns: async () => { throw new Error('db down'); } }),
      (res, body) => {
        assert.equal(res.status, 503);
        assert.equal(body.state, 'unreadable');
        assert.equal(body.lastVerifiedAt, null);
        assert.doesNotMatch(JSON.stringify(body), /db down/);
      },
    );
  });

  it('is independent of /api/health/backup in both directions', async () => {
    // Fresh backup with a stale cadence: freshness 200, cadence 503.
    const staleCadence = [verified(19)];
    await cadenceRequest(
      () => readBackupFreshness({ now: NOW, listRuns: async () => staleCadence }),
      (res, body) => {
        assert.equal(res.status, 503);
        assert.equal(body.state, 'overdue');
      },
    );
    await backupRequest(
      () => readBackupFreshness({ now: NOW, listRuns: async () => staleCadence }),
      (res, body) => {
        assert.equal(res.status, 200);
        assert.equal(body.state, 'fresh');
        assert.equal(body.cadence.state, 'overdue');
      },
    );

    // Failing alert channel with a recent verified delivery: freshness 503, cadence 200.
    const alertBroken = [
      verified(0),
      verified(0.5, 'SCHEDULED', {
        outcome: 'FAILED',
        archive: null,
        sha256: null,
        offsite: 'unknown',
        alert: { kind: 'FAILED', sentAt: null, error: 'The email service rejected the message (HTTP 401, unauthorized).' },
      }),
    ];
    await backupRequest(
      () => readBackupFreshness({ now: NOW, listRuns: async () => alertBroken }),
      (res, body) => {
        assert.equal(res.status, 503);
        assert.equal(body.alertingHealthy, false);
      },
    );
    await cadenceRequest(
      () => readBackupFreshness({ now: NOW, listRuns: async () => alertBroken }),
      (res, body) => {
        assert.equal(res.status, 200);
        assert.equal(body.state, 'ok');
      },
    );
  });

  it('counts SCHEDULED and DISPATCHED, excludes manual/failed/unverified rows, and reports the newest by finishedAt', async () => {
    const rows = [
      verified(1, 'SCHEDULED'),
      verified(2, 'DISPATCHED'),
      verified(0.5, 'MANUAL'),
      verified(0.25, 'SCHEDULED', { outcome: 'FAILED' }),
      verified(0.1, 'SCHEDULED', { offsite: 'copied' }),
    ];
    await cadenceRequest(
      () => readBackupFreshness({ now: NOW, listRuns: async () => rows }),
      (res, body) => {
        assert.equal(res.status, 200);
        assert.equal(body.state, 'ok');
        assert.equal(body.scheduledRunsLast24h, 1);
        assert.equal(body.dispatchedRunsLast24h, 1);
        assert.equal(body.automatedRunsLast24h, 2);
        assert.equal(body.lastVerifiedAt, new Date(NOW.getTime() - 3_600_000).toISOString());
      },
    );
  });

  it('exposes only cadence fields and a timestamp', async () => {
    await cadenceRequest(
      () => readBackupFreshness({ now: NOW, listRuns: async () => [verified(1)] }),
      (_res, body) => {
        assert.deepEqual(Object.keys(body).sort(), [
          'ageHours',
          'automatedRunsLast24h',
          'detail',
          'dispatchedRunsLast24h',
          'lastVerifiedAt',
          'overdue',
          'overdueAfterHours',
          'scheduledRunsLast24h',
          'scheduledRunsRequired24h',
          'state',
          'timestamp',
          'warning',
          'warningAfterHours',
        ]);
      },
    );
  });

  it('exposes the cadence thresholds as exported constants', () => {
    assert.equal(DEFAULT_BACKUP_CADENCE_WARNING_HOURS, 12);
    assert.equal(DEFAULT_BACKUP_CADENCE_OVERDUE_HOURS, 18);
  });
});

describe('retention summary is recorded only for a verified destination', () => {
  const NOW = new Date('2026-12-06T12:00:00Z');
  const VERIFIED = {
    name: 'r2',
    remote: 'r2:inventoryai-backups/backups',
    status: 'verified',
    scanned: 12,
    kept: 10,
    expired: ['a.tar.gz.gpg', 'b.tar.gz.gpg'],
    pruned: ['a.tar.gz.gpg', 'b.tar.gz.gpg'],
    deletions: [
      { name: 'a.tar.gz.gpg', status: 'deleted', detail: null },
      { name: 'a.tar.gz.gpg.sha256', status: 'deleted', detail: null },
      { name: 'b.tar.gz.gpg', status: 'deleted', detail: null },
      { name: 'b.tar.gz.gpg.sha256', status: 'failed', detail: 'sidecar refused' },
    ],
  };
  const FAILED = {
    name: 'r2',
    remote: 'r2:inventoryai-backups/backups',
    status: 'failed',
    detail: 'rclone copyto failed with exit 1',
    scanned: null,
    kept: null,
    expired: [],
    pruned: [],
    deletions: [],
  };

  it('summarises a verified destination with its counts and confirmed deletions', () => {
    const summary = summarizeRetention([VERIFIED], { maxAgeDays: 7, now: NOW });
    assert.equal(summary.maxAgeDays, 7);
    assert.equal(summary.archivesBefore, 12);
    assert.equal(summary.archivesAfter, 10);
    assert.deepEqual(summary.expired, VERIFIED.expired);
    assert.deepEqual(summary.deleted, VERIFIED.pruned);
    assert.deepEqual(summary.failed, [{ name: 'b.tar.gz.gpg.sha256', detail: 'sidecar refused' }]);
    assert.equal(summary.executedAt, NOW.toISOString());
  });

  it('returns null when the only destination failed its upload', () => {
    assert.equal(summarizeRetention([FAILED], { maxAgeDays: 7, now: NOW }), null);
  });

  it('returns null when read-back verification failed before any cleanup', () => {
    // `syncOffsite` refuses on a digest mismatch, so this destination never reaches `verified`
    // and carries no cleanup counts; the summary must not invent an execution time.
    const readBackFailure = {
      ...FAILED,
      detail: 'the archive read back from the remote hashes to … but its sidecar records …',
    };
    assert.equal(summarizeRetention([readBackFailure], { maxAgeDays: 7, now: NOW }), null);
  });

  it('uses the verified destination in a mixed result and never the failed one', () => {
    const summary = summarizeRetention([FAILED, { ...VERIFIED, name: 'r2-secondary' }], {
      maxAgeDays: 7,
      now: NOW,
    });
    assert.equal(summary.remote, VERIFIED.remote);
    assert.equal(summary.archivesBefore, 12);
  });

  it('is what the runner records, and a failed-only run cannot produce one', () => {
    const runner = readFileSync(path.join(REPO_ROOT, 'server/scripts/backup-daily.mjs'), 'utf8');
    assert.match(runner, /activeRetention = summarizeRetention\(offsite, \{ maxAgeDays \}\);/);
    // The defect this pins: a failed destination used to be read as `offsite[0]`.
    assert.doesNotMatch(runner, /offsite\[0\] \?\? null/);
  });
});
