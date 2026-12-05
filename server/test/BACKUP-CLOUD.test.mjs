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
  syncDestinations,
  syncOffsite,
  utcDayKey,
  verifyRemoteArchive,
} from '../scripts/backup/cloudSync.mjs';
import { planRetention } from '../scripts/backup/retention.mjs';
import { deletionAuditRows } from '../src/services/platformBackups.service.ts';
import { readBackupFreshness } from '../src/services/backupFreshness.service.ts';
import { createHealthRouter } from '../src/routes/health.routes.ts';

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

// THE SEVEN-DAY CEILING, AND WHY A COUNT POLICY CANNOT EXPRESS IT. 14/4/3 bounds how many
// copies each period keeps; it does not bound how OLD the oldest one may be, so a quiet
// month keeps a monthly archive for as long as that month is the newest of its bucket.
// The window is a separate rule: off unless asked for, measured from the newest archive
// when no clock is supplied, and it wins over a bucket.
describe('seven-day age window', () => {
  // Four six-hourly runs per UTC day for seven days: the 28 archives the audit asked about.
  const days = ['20261124', '20261125', '20261126', '20261127', '20261128', '20261129', '20261130'];
  const hours = ['000501', '060501', '120501', '180501'];
  const twentyEight = days.flatMap((day) =>
    hours.map((hour) => `inventoryai_prod_db-${day}T${hour}Z.tar.gz.gpg`),
  );
  // Generous counts, so the age rule is the only thing under test.
  const roomy = { daily: 40, weekly: 12, monthly: 6 };

  it('keeps all 28 archives of the last seven days', () => {
    assert.equal(twentyEight.length, 28);
    // `recent` names every one of the 28 as a recovery point in its own right, so the age
    // rule is the only thing that could take one away.
    const plan = planRetention(twentyEight, { ...roomy, recent: 28, maxAgeDays: 7 });
    assert.deepEqual(plan.expired, []);
    assert.deepEqual(plan.remove, []);
    assert.equal(plan.keep.length, 28);
  });

  it('identifies the archive that falls outside the window', () => {
    // 7 days 6 hours before the newest archive, so the 7-day window excludes it.
    const older = 'inventoryai_prod_db-20261123T120501Z.tar.gz.gpg';
    const plan = planRetention([older, ...twentyEight], { ...roomy, recent: 28, maxAgeDays: 7 });
    assert.deepEqual(plan.expired, [older]);
    assert.deepEqual(plan.remove, [older]);
    assert.equal(plan.keep.length, 28);
  });

  it('is a ceiling over the buckets, not a fourth bucket', () => {
    // The daily bucket still names it, and the window removes it anyway.
    const first = 'inventoryai_prod_db-20261101T000501Z.tar.gz.gpg';
    const plan = planRetention([first, ...twentyEight], { ...roomy, recent: 28, maxAgeDays: 7 });
    assert.ok(plan.buckets.daily.includes(first), 'the count policy still names it');
    assert.deepEqual(plan.expired, [first]);
    assert.equal(plan.keep.includes(first), false);
    assert.equal(plan.keep.length, 28);
  });

  it('never removes the newest archive, a protected name or an unreadable name', () => {
    // A clock jump: the only archive is far older than the window, and it is still the newest.
    const alone = 'inventoryai_prod_db-20260101T000501Z.tar.gz.gpg';
    const keptNewest = planRetention([alone], { maxAgeDays: 7 });
    assert.deepEqual(keptNewest.expired, []);
    assert.deepEqual(keptNewest.keep, [alone]);

    // The archive this run just created outranks the window.
    const older = 'inventoryai_prod_db-20261101T000501Z.tar.gz.gpg';
    const protectedPlan = planRetention([older, ...twentyEight], {
      ...roomy,
      recent: 28,
      maxAgeDays: 7,
      protect: [older],
    });
    assert.deepEqual(protectedPlan.expired, []);
    assert.ok(protectedPlan.keep.includes(older));

    // A name this module cannot parse is never evidence that it is safe to delete.
    const unknownPlan = planRetention(['notes.txt', ...twentyEight], {
      ...roomy,
      recent: 28,
      maxAgeDays: 7,
    });
    assert.deepEqual(unknownPlan.unknown, ['notes.txt']);
    assert.deepEqual(unknownPlan.remove, []);
  });

  it('changes nothing when no window is asked for', () => {
    // The documented count policy, unchanged: one name per UTC day for the seven days.
    const counted = planRetention(twentyEight, { daily: 14, weekly: 4, monthly: 3 });
    assert.deepEqual(counted.expired, []);
    assert.equal(counted.keep.length, 7);
    assert.equal(counted.remove.length, 21);
  });

  it('measures from an explicit now when one is supplied', () => {
    const plan = planRetention(twentyEight, {
      ...roomy,
      maxAgeDays: 7,
      now: '2026-12-03T18:05:01Z',
    });
    // Everything older than 2026-11-26T18:05:01Z goes: three days, the last only part-way.
    assert.equal(plan.expired.length, 11);
    // The daily bucket named the newest archive of each of the seven days; the window takes
    // back the two of those that are already older than it, leaving five kept.
    assert.equal(plan.keep.length, 5);
    assert.equal(plan.remove.length, 23);
    // The window is the ceiling: nothing it expired is kept by any bucket.
    for (const name of plan.expired) assert.equal(plan.keep.includes(name), false);
  });

  it('refuses a window that is not a positive number of days', () => {
    assert.throws(() => planRetention(twentyEight, { maxAgeDays: 0 }), /maxAgeDays/);
    assert.throws(() => planRetention(twentyEight, { maxAgeDays: -7 }), /maxAgeDays/);
    assert.throws(() => planRetention(twentyEight, { maxAgeDays: 'week' }), /maxAgeDays/);
  });
});

// THE CONSOLE'S VIEW OF THE AUDIT. The run rows carry deletions[]; this is the shape the
// Backups & restore page renders, so a failed removal is visible per object instead of only
// as a count.
describe('cleanup audit visibility', () => {
  const runs = [
    {
      runId: 'run-newest',
      startedAt: '2026-11-30T12:00:00.000Z',
      deletions: [
        { name: 'inventoryai_prod_db-20261123T000501Z.tar.gz.gpg', status: 'deleted', detail: null },
        { name: 'inventoryai_prod_db-20261123T000501Z.tar.gz.gpg.sha256', status: 'failed', detail: 'AccessDenied: the token may not delete this object' },
      ],
    },
    {
      runId: 'run-older',
      startedAt: '2026-11-30T06:00:00.000Z',
      deletions: [{ name: 'inventoryai_prod_db-20261122T180501Z.tar.gz.gpg', status: 'deleted', detail: null }],
    },
    // A run recorded before the audit existed contributes no rows, and must not throw.
    { runId: 'run-before-audit', startedAt: '2026-11-30T00:00:00.000Z' },
  ];

  it('lists every object with its status and detail, newest run first', () => {
    const rows = deletionAuditRows(runs);
    assert.deepEqual(
      rows.map((row) => [row.runId, row.name, row.status]),
      [
        ['run-newest', 'inventoryai_prod_db-20261123T000501Z.tar.gz.gpg', 'deleted'],
        ['run-newest', 'inventoryai_prod_db-20261123T000501Z.tar.gz.gpg.sha256', 'failed'],
        ['run-older', 'inventoryai_prod_db-20261122T180501Z.tar.gz.gpg', 'deleted'],
      ],
    );
    // The provider's own message travels with the failed object, not with the archive.
    assert.equal(rows[1].detail, 'AccessDenied: the token may not delete this object');
    assert.equal(rows[0].detail, null);
    // Both statuses are represented, so the reader can tell success from refusal.
    assert.deepEqual([...new Set(rows.map((row) => row.status))].sort(), ['deleted', 'failed']);
  });

  it('caps the table without changing what a run recorded', () => {
    const long = [{ runId: 'run-many', startedAt: '2026-11-30T12:00:00.000Z', deletions: Array.from({ length: 80 }, (_, index) => ({ name: 'a-' + index + '.gpg', status: 'deleted', detail: null })) }];
    assert.equal(deletionAuditRows(long, 60).length, 60);
    assert.equal(long[0].deletions.length, 80);
    assert.deepEqual(deletionAuditRows([], 60), []);
  });
});

// PER-OBJECT DELETION AUDIT. Cleanup used to report only the names it MEANT to remove, and
// a provider refusal either aborted the run before its record was written or vanished. Each
// attempt is now recorded, and a failure is recorded rather than thrown. The retention policy
// itself is unchanged: the same names are selected, only the reporting around them is finer.
describe('deletion audit on the remote', () => {
  // Real November days only: a name this module cannot parse is never selected for removal.
  const namesFor = (count) =>
    Array.from({ length: count }, (_, index) =>
      `inventoryai_prod_db-202611${String(index + 1).padStart(2, '0')}T024501Z.tar.gz.gpg`,
    );

  async function seedRemote(remoteDir, names) {
    await mkdir(remoteDir, { recursive: true });
    for (const name of names) {
      await writeFile(path.join(remoteDir, name), name);
      await writeFile(path.join(remoteDir, `${name}.sha256`), `${'a'.repeat(64)}  ${name}\n`);
    }
  }

  const archiveEntries = (result) =>
    result.deletions.filter((entry) => !entry.name.endsWith('.sha256'));

  it('records every object it deleted, archive and sidecar', async () => {
    const { run, remoteDir } = await workspace();
    await seedRemote(remoteDir, namesFor(20));

    const result = await pruneRemote(run, REMOTE, { counts: { daily: 14, weekly: 4, monthly: 3 } });

    assert.ok(result.removed.length > 0);
    assert.deepEqual(
      archiveEntries(result).map((entry) => entry.name),
      result.removed,
    );
    for (const entry of result.deletions) assert.equal(entry.status, 'deleted');
    // One archive entry plus one sidecar entry per removed archive.
    assert.equal(result.deletions.length, result.removed.length * 2);
    for (const name of result.removed) {
      assert.equal(existsSync(path.join(remoteDir, name)), false);
      assert.equal(existsSync(path.join(remoteDir, `${name}.sha256`)), false);
    }
  });

  it('records a refused archive, leaves its sidecar with it, and keeps going', async () => {
    const { run, remoteDir } = await workspace();
    const names = namesFor(20);
    await seedRemote(remoteDir, names);
    const refused = planRetention(names, { daily: 14, weekly: 4, monthly: 3 }).remove[0];

    const refusing = async (args) => {
      if (args[0] === 'deletefile' && args[1] === `${REMOTE}/${refused}`) {
        throw new Error('AccessDenied: the token may not delete this object');
      }
      return run(args);
    };
    const result = await pruneRemote(refusing, REMOTE, { counts: { daily: 14, weekly: 4, monthly: 3 } });

    // The refusal is recorded against that object, with the provider's own message.
    assert.deepEqual(
      result.deletions.find((entry) => entry.name === refused),
      { name: refused, status: 'failed', detail: 'AccessDenied: the token may not delete this object' },
    );
    // It is never reported as removed, and its sidecar is not left orphaned.
    assert.equal(result.removed.includes(refused), false);
    assert.ok(existsSync(path.join(remoteDir, refused)));
    assert.ok(existsSync(path.join(remoteDir, `${refused}.sha256`)));
    // THE REST OF THE CLEANUP STILL HAPPENED: one refusal does not abandon the plan.
    assert.equal(
      result.removed.length,
      planRetention(names, { daily: 14, weekly: 4, monthly: 3 }).remove.length - 1,
    );
    assert.equal(result.deletions.filter((entry) => entry.status === 'failed').length, 1);
  });

  it('records a sidecar that could not be removed while keeping the archive deletion', async () => {
    const { run, remoteDir } = await workspace();
    const names = namesFor(20);
    await seedRemote(remoteDir, names);
    const target = planRetention(names, { daily: 14, weekly: 4, monthly: 3 }).remove[0];

    const refusing = async (args) => {
      if (args[0] === 'deletefile' && args[1] === `${REMOTE}/${target}.sha256`) {
        throw new Error('AccessDenied: sidecar');
      }
      return run(args);
    };
    const result = await pruneRemote(refusing, REMOTE, { counts: { daily: 14, weekly: 4, monthly: 3 } });

    // An orphaned sidecar is harmless, so the archive deletion stands and is still reported.
    assert.ok(result.removed.includes(target));
    assert.deepEqual(
      result.deletions.find((entry) => entry.name === `${target}.sha256`),
      { name: `${target}.sha256`, status: 'failed', detail: 'AccessDenied: sidecar' },
    );
    assert.equal(existsSync(path.join(remoteDir, target)), false);
  });

  it('carries the deletion audit into the offsite result', async () => {
    const { run, remoteDir } = await workspace();
    const older = namesFor(3);
    await seedRemote(remoteDir, older);
    const name = 'inventoryai_prod_db-20261201T024501Z.tar.gz.gpg';
    const { archive } = await makeArchive(path.join(os.tmpdir(), `local-${Date.now()}-audit`), name);

    const result = await syncOffsite({
      run,
      remote: REMOTE,
      archive,
      counts: { daily: 1, weekly: 1, monthly: 1 },
    });

    // 1/1/1 keeps only the archive this run uploaded, so all three older copies went.
    assert.equal(result.pruned.length, older.length);
    assert.equal(result.deletions.length, result.pruned.length * 2);
    for (const entry of result.deletions) assert.equal(entry.status, 'deleted');
  });

  it('is written to the run record on the success path and the failure path', () => {
    const runner = readFileSync(path.join(REPO_ROOT, 'server/scripts/backup-daily.mjs'), 'utf8');
    const writes = runner.match(/deletions: activeDeletions \?\? undefined,/g) ?? [];
    assert.equal(
      writes.length,
      2,
      'the audit must be written when the run succeeds and when it fails',
    );
    assert.match(
      runner,
      /activeDeletions = offsite\.flatMap\(\(entry\) => entry\.deletions \?\? \[\]\);/,
    );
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

  it('marks a failed newest run, so a good older archive cannot mask it', async () => {
    const now = new Date('2026-11-27T12:00:00.000Z');
    const failed = verifiedRun({
      runId: 'r-failed',
      outcome: 'FAILED',
      archive: null,
      sha256: null,
      offsite: 'unknown',
      startedAt: '2026-11-27T11:45:00.000Z',
      finishedAt: '2026-11-27T11:50:00.000Z',
      // The alert DID go out: this test isolates the failure, not the alert channel.
      alert: { kind: 'FAILED', sentAt: '2026-11-27T11:51:00.000Z', error: null },
    });
    const read = (runs) => readBackupFreshness({ now, listRuns: async () => runs });

    const masked = await read([failed, verifiedRun()]);
    assert.equal(masked.lastRunFailed, true);
    // The archive verdict keeps its own meaning: the older good archive is still restorable.
    assert.equal(masked.fresh, true);
    assert.equal(masked.alertingHealthy, true);
    assert.equal(masked.lastOutcome, 'FAILED');

    // A run still MARKED running past the window is a failure too: its writer is gone.
    const interrupted = await read([verifiedRun({ outcome: 'INTERRUPTED' }), verifiedRun()]);
    assert.equal(interrupted.lastRunFailed, true);

    const healthy = await read([verifiedRun()]);
    assert.equal(healthy.lastRunFailed, false);

    const empty = await read([]);
    assert.equal(empty.lastRunFailed, false);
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

  it('schedules itself and needs no PAT or Worker', () => {
    // A comment sits between the key and the entry in this file, so the cron is
    // matched across the intervening lines rather than on the next one.
    // Six-hourly: four deliveries a day. The cron is matched through the comment
    // block that explains the cadence, so the value and the reason stay together.
    assert.match(workflow, /\n\s{2}schedule:[\s\S]{0,600}?- cron: '\d+ \*\/6 \* \* \*'/);
    assert.match(workflow, /workflow_dispatch:/);
    // The Worker design existed only to mint an Actions-write token; nothing here
    // may reintroduce one.
    assert.doesNotMatch(workflow, /ACTIONS_TOKEN|WORKFLOW_DISPATCH_TOKEN|api\.github\.com\/repos/);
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
    const syncAt = runner.indexOf('syncOffsite({ run: rcloneRunner(), remote, archive, counts })');
    assert.ok(syncAt > 0, 'the runner must sync through syncOffsite');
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
      module.indexOf("status: 'verified'") > module.indexOf('const synced = await sync(remote)'),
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
      () => readBackupFreshness({ now, listRuns: async () => [verifiedRun()] }),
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
            'detail',
            'fresh',
            'lastAlertError',
            'lastOutcome',
            'lastOutcomeAt',
            'lastRunFailed',
            'lastVerifiedAt',
            'maxAgeHours',
            'scheduledAttested',
            'scheduledRunId',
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

  it('answers 503 for a failed newest run even though the archive is fresh', async () => {
    // The finding this closes: a failed run used to be masked by any older good archive.
    // Status alone is not the whole story — `fresh` and `alertingHealthy` stay true, and
    // `lastRunFailed` names why the answer is an incident.
    const now = new Date('2026-11-27T12:00:00.000Z');
    const failedRun = verifiedRun({
      runId: 'r-failed',
      outcome: 'FAILED',
      archive: null,
      sha256: null,
      offsite: 'unknown',
      startedAt: '2026-11-27T11:45:00.000Z',
      finishedAt: '2026-11-27T11:50:00.000Z',
      alert: { kind: 'FAILED', sentAt: '2026-11-27T11:51:00.000Z', error: null },
    });
    await request(
      () => readBackupFreshness({ now, listRuns: async () => [failedRun, verifiedRun()] }),
      (res, body) => {
        assert.equal(res.status, 503);
        assert.equal(body.lastRunFailed, true);
        assert.equal(body.fresh, true);
        assert.equal(body.alertingHealthy, true);
        assert.equal(body.lastOutcome, 'FAILED');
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
