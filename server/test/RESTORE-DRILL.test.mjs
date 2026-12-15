// Restore drill — the refusals and the comparison, without a database or a key.
//
// The drill itself needs a scratch MongoDB deployment, an encrypted production archive and
// the owner's GPG passphrase, so its end-to-end path cannot run in CI. What CAN be proved
// here is the part that must never be wrong: an archive outside the window is refused, the
// production host is refused, a URI that disagrees with the target is refused, the manifest
// comparison catches every kind of drift, and a temporary directory is deleted only when its
// marker proves the drill created it.
//
// `restore:db` keeps its own guards (allowlist, production-name refusal, live-connection
// re-check, confirmation phrase); this file covers the guards the DRILL adds and the source
// rules that keep the drill from falling back to the production connection string.
import { after, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DRILL_DIR_PREFIX,
  DRILL_DURABLE_STATE_FILE,
  DRILL_MAX_AGE_HOURS,
  DRILL_STATE_FILE,
  DRILL_TARGET_DATABASE,
  DRILL_TOOL_ID,
  PRE_RESTORE_PHASES,
  assertArchiveFresh,
  assertDrillHost,
  assertDrillTarget,
  classifyDurableState,
  classifyRemnants,
  clearDurableState,
  clearScratchDatabase,
  compareRestoredToManifest,
  durableStatePath,
  hostFromUri,
  isDrillOwnedDirectory,
  isDurableStateOwned,
  looksInterrupted,
  measureCollection,
  needsScratchCleanup,
  parseArchiveName,
  parseSidecar,
  readDurableState,
  scratchCollectionNames,
  secureRemoveFile,
  secureRemoveOwnedTree,
  selectNewestArchive,
  writeDurableState,
} from '../scripts/backup/drill.mjs';
import { BACKUP_FORMAT, LEGACY_BACKUP_FORMAT } from '../scripts/backup/lib.mjs';
import { DEFAULT_BACKUP_MAX_AGE_HOURS } from '../src/services/backupFreshness.service.ts';
import { unitSuite } from './testEnv.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const drillScript = path.resolve(here, '..', 'scripts', 'restore-drill.mjs');

const NEWEST = 'inventoryai_prod_db-20261206T010000Z.tar.gz.gpg';
const OLDER = 'inventoryai_prod_db-20261205T010000Z.tar.gz.gpg';

unitSuite('restore drill — archive selection (no database)', () => {
  it('reads the database and capture time from the archive name', () => {
    const parsed = parseArchiveName(NEWEST);
    assert.equal(parsed.database, 'inventoryai_prod_db');
    assert.equal(parsed.archive, NEWEST);
    assert.equal(parsed.sidecar, `${NEWEST}.sha256`);
    assert.equal(parsed.capturedAt.toISOString(), '2026-12-06T01:00:00.000Z');
    assert.equal(parseArchiveName('notes.txt'), null);
    assert.equal(parseArchiveName('inventoryai_prod_db.tar.gz.gpg'), null);
  });

  it('chooses the newest archive that has a sidecar and reports one that does not', () => {
    const names = [`${OLDER}.sha256`, OLDER, NEWEST];
    const chosen = selectNewestArchive(names, { now: new Date('2026-12-06T06:00:00Z') });
    assert.equal(chosen.archive, OLDER, 'the newest archive has no sidecar, so it cannot be proved');
    assert.deepEqual(chosen.skippedWithoutSidecar, [NEWEST]);

    const withBoth = selectNewestArchive(
      [`${NEWEST}.sha256`, `${OLDER}.sha256`, OLDER, NEWEST],
      { now: new Date('2026-12-06T06:00:00Z') },
    );
    assert.equal(withBoth.archive, NEWEST);
  });

  it('refuses an archive whose newest provable copy is outside the 30-hour freshness window', () => {
    assert.throws(
      () =>
        selectNewestArchive([`${NEWEST}.sha256`, `${OLDER}.sha256`, OLDER, NEWEST], {
          now: new Date('2026-12-20T00:00:00Z'),
          maxAgeHours: 30,
        }),
      /outside the 30-hour freshness window/,
    );
  });

  it('judges freshness against the six-hourly cadence, not the 7-day retention ceiling', () => {
    const now = new Date('2026-12-06T06:00:00Z');

    // 9.4 h old: what a six-hourly schedule actually produces, and what the health check calls fresh.
    const fresh = 'inventoryai_prod_db-20261205T203600Z.tar.gz.gpg';
    assert.equal(selectNewestArchive([`${fresh}.sha256`, fresh], { now }).archive, fresh);

    // 31 h: still inside the 7-day retention ceiling, but the health endpoint calls the backup dead.
    const stale = 'inventoryai_prod_db-20261204T230000Z.tar.gz.gpg';
    assert.throws(
      () => selectNewestArchive([`${stale}.sha256`, stale], { now }),
      /31\.0 hour\(s\) old, outside the 30-hour freshness window/,
    );

    // Six days: retained, and exactly what the old 7-day window accepted.
    const retained = 'inventoryai_prod_db-20261130T060000Z.tar.gz.gpg';
    assert.throws(
      () => selectNewestArchive([`${retained}.sha256`, retained], { now }),
      /144\.0 hour\(s\) old/,
    );
  });

  it('restores only a production archive, never a test or dev dump', () => {
    const testArchive = 'inventoryai_test_db-20261206T020000Z.tar.gz.gpg';
    const chosen = selectNewestArchive(
      [`${testArchive}.sha256`, testArchive, `${NEWEST}.sha256`, NEWEST],
      { now: new Date('2026-12-06T06:00:00Z') },
    );
    assert.equal(chosen.archive, NEWEST, 'a newer test-database archive must be ignored');

    assert.throws(
      () =>
        selectNewestArchive([`${testArchive}.sha256`, testArchive], {
          now: new Date('2026-12-06T06:00:00Z'),
        }),
      /no "inventoryai_prod_db" archive/,
    );
  });

  it('cross-checks the manifest finish time against the same 30-hour window', () => {
    const now = new Date('2026-12-06T06:00:00Z');
    // 29 h: inside the window.
    assert.equal(
      Math.round(assertArchiveFresh({ finishedAt: '2026-12-05T01:00:00Z' }, { now, maxAgeHours: 30 })),
      29,
      'a fresh manifest returns its age in hours',
    );
    // 31 h: the health check already calls this backup dead.
    assert.throws(
      () => assertArchiveFresh({ finishedAt: '2026-12-04T23:00:00Z' }, { now }),
      /31\.0 hour\(s\) old, outside the 30-hour freshness window/,
    );
    assert.throws(
      () => assertArchiveFresh({ finishedAt: '2026-11-01T00:00:00Z' }, { now }),
      /manifest records a finish time .*outside the 30-hour freshness window/,
    );
    assert.equal(assertArchiveFresh({}, { now }), null, 'a manifest without a time is left to the name check');
    assert.equal(assertArchiveFresh({ finishedAt: 'not a date' }, { now }), null);
  });

  it('refuses a listing with no archive, and one where nothing has a sidecar', () => {
    assert.throws(() => selectNewestArchive(['readme.txt']), /no "inventoryai_prod_db" archive/);
    assert.throws(() => selectNewestArchive([NEWEST, OLDER]), /missing its \.sha256 sidecar/);
  });

  it('accepts only a SHA-256 digest from a sidecar', () => {
    assert.equal(parseSidecar(`${'a'.repeat(64)}  ${NEWEST}\n`), 'a'.repeat(64));
    assert.throws(() => parseSidecar('not-a-digest  archive'), /does not contain a SHA-256 digest/);
    assert.throws(() => parseSidecar(''), /does not contain a SHA-256 digest/);
  });
});

unitSuite('restore drill — production isolation (no database)', () => {
  it('extracts only the host from every connection-string form', () => {
    assert.equal(hostFromUri('mongodb://user:pa%40ss@db.example.net:27017/inventoryai_test_db'), 'db.example.net'); // secret-guard:allow (fabricated host-and-user fixture for the parser; no credential)
    assert.equal(hostFromUri('mongodb+srv://user:pass@cluster0.abc.mongodb.net/?retryWrites=true'), 'cluster0.abc.mongodb.net'); // secret-guard:allow (fabricated fixture for the parser; no credential)
    assert.equal(hostFromUri('mongodb://h1:27017,h2:27017/inventoryai_test_db'), 'h1');
    assert.equal(hostFromUri('mongodb://[::1]:27017/inventoryai_test_db'), '::1');
    assert.equal(hostFromUri('mongodb://'), '');
    assert.equal(hostFromUri(''), '');
  });

  it('refuses the production host, and any host outside a configured allowlist', () => {
    assert.throws(
      () =>
        assertDrillHost({
          drillUri: 'mongodb://u:p@prod.example.net:27017/inventoryai_test_db', // secret-guard:allow (fabricated refusal fixture; no credential)
          forbiddenHosts: ['prod.example.net'],
        }),
      /is the production host/,
    );
    assert.throws(
      () =>
        assertDrillHost({
          drillUri: 'mongodb://u:p@scratch.example.net:27017/inventoryai_test_db', // secret-guard:allow (fabricated allowlist-refusal fixture; no credential)
          allowedHosts: ['127.0.0.1'],
        }),
      /not in DRILL_ALLOWED_HOSTS/,
    );
    assert.equal(
      assertDrillHost({
        drillUri: 'mongodb://u:p@127.0.0.1:27017/inventoryai_test_db', // secret-guard:allow (fabricated loopback fixture; no credential)
        forbiddenHosts: ['prod.example.net'],
        allowedHosts: ['127.0.0.1'],
      }),
      '127.0.0.1',
    );
    assert.throws(() => assertDrillHost({ drillUri: 'mongodb://' }), /names no host/);
  });

  it('accepts exactly the disposable database only, and demands the URI agree with it', () => {
    assert.equal(
      assertDrillTarget({ drillUri: 'mongodb://u:p@127.0.0.1:27017/inventoryai_test_db' }), // secret-guard:allow (fabricated accepted-target fixture; no credential)
      DRILL_TARGET_DATABASE,
    );
    assert.throws(
      () =>
        assertDrillTarget({
          drillUri: 'mongodb://u:p@127.0.0.1:27017/inventoryai_dev_db', // secret-guard:allow (fabricated wrong-database fixture; no credential)
          databaseName: 'inventoryai_dev_db',
        }),
      /must be exactly "inventoryai_test_db"/,
    );
    assert.throws(
      () =>
        assertDrillTarget({
          drillUri: 'mongodb://u:p@127.0.0.1:27017/inventoryai_prod_db', // secret-guard:allow (fabricated production-name refusal fixture; no credential)
          databaseName: 'inventoryai_prod_db',
        }),
      /must be exactly "inventoryai_test_db"/,
    );
    assert.throws(
      () => assertDrillTarget({ drillUri: 'mongodb://u:p@127.0.0.1:27017/inventoryai_prod_db', databaseName: 'inventoryai_test_db' }), // secret-guard:allow (fabricated disagreeing-URI fixture; no credential)
      /names "inventoryai_prod_db"/,
    );
    assert.throws(() => assertDrillTarget({ drillUri: '   ' }), /connection string is empty/);
  });

  it('the command never falls back to the production connection string', async () => {
    const source = await readFile(drillScript, 'utf8');
    assert.match(source, /DRILL_MONGODB_URI/, 'the scratch variable is named');
    assert.match(source, /MONGODB_URI: scratchUri/, 'the child receives the scratch URI, not the ambient one');
    assert.doesNotMatch(source, /MONGODB_URI:\s*process\.env\.MONGODB_URI/);
    assert.doesNotMatch(source, /\|\|\s*process\.env\.MONGODB_URI\b/);
    assert.doesNotMatch(source, /atlasAdmin/, 'no cluster-wide role is ever requested or granted');
  });
});

function v2Manifest() {
  return {
    format: BACKUP_FORMAT,
    database: 'inventoryai_prod_db',
    collections: [
      {
        name: 'products',
        count: 3,
        indexes: [{ name: 'sku_1', key: { sku: 1 }, unique: true }],
        options: { validator: { $jsonSchema: { bsonType: 'object' } } },
      },
      {
        name: 'inventory',
        count: 2,
        indexes: [{ name: 'product_1', key: { product: 1 } }],
        options: {},
      },
    ],
    totals: { collections: 2, documents: 5 },
  };
}

function restoredFromManifest() {
  return [
    {
      name: 'products',
      documents: 3,
      indexes: ['sku_1'],
      options: { validator: { $jsonSchema: { bsonType: 'object' } } },
    },
    { name: 'inventory', documents: 2, indexes: ['product_1'], options: {} },
  ];
}

unitSuite('restore drill — manifest comparison (no database)', () => {
  it('passes an exact restore and counts the structure it proved', () => {
    const result = compareRestoredToManifest({
      manifest: v2Manifest(),
      restored: restoredFromManifest(),
    });
    assert.equal(result.ok, true, result.problems.join('; '));
    assert.deepEqual(result.problems, []);
    assert.equal(result.structureVerified, true);
    assert.deepEqual(result.totals, { collections: 2, documents: 5, indexes: 2, options: 1 });
  });

  it('catches a count drift, a missing collection, an extra collection and a total drift', () => {
    const short = restoredFromManifest();
    short[0].documents = 2;
    const missing = compareRestoredToManifest({ manifest: v2Manifest(), restored: short });
    assert.equal(missing.ok, false);
    assert.ok(missing.problems.some((p) => /"products" holds 2 document\(s\), the manifest recorded 3/.test(p)));
    assert.ok(missing.problems.some((p) => /restored document total is 4/.test(p)));

    const absent = restoredFromManifest().filter((entry) => entry.name !== 'inventory');
    const gone = compareRestoredToManifest({ manifest: v2Manifest(), restored: absent });
    assert.ok(gone.problems.some((p) => /collection "inventory" is missing/.test(p)));

    const extra = [...restoredFromManifest(), { name: 'leftover', documents: 1, indexes: [], options: {} }];
    const stale = compareRestoredToManifest({ manifest: v2Manifest(), restored: extra });
    assert.ok(stale.problems.some((p) => /"leftover" exists in the scratch database/.test(p)));
  });

  it('catches a missing index, an unexpected index and a zero-index restore of a v2 archive', () => {
    const short = restoredFromManifest();
    short[0].indexes = [];
    const missing = compareRestoredToManifest({ manifest: v2Manifest(), restored: short });
    assert.ok(missing.problems.some((p) => /is missing index "sku_1"/.test(p)));

    const extra = restoredFromManifest();
    extra[1].indexes = ['product_1', 'surprise_1'];
    const unexpected = compareRestoredToManifest({ manifest: v2Manifest(), restored: extra });
    assert.ok(unexpected.problems.some((p) => /unexpected index "surprise_1"/.test(p)));

    const none = restoredFromManifest().map((entry) => ({ ...entry, indexes: [] }));
    const zero = compareRestoredToManifest({ manifest: v2Manifest(), restored: none });
    assert.ok(zero.problems.some((p) => /0 index\(es\) recreated for a v2 archive/.test(p)));
  });

  it('catches a collection option that did not return', () => {
    const changed = restoredFromManifest();
    changed[0].options = {};
    const result = compareRestoredToManifest({ manifest: v2Manifest(), restored: changed });
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((p) => /did not restore its option "validator"/.test(p)));
  });

  it('reports a v1 archive as unverified structure, never as a pass', () => {
    const v1 = {
      format: LEGACY_BACKUP_FORMAT,
      collections: [{ name: 'products', count: 3 }],
      totals: { collections: 1, documents: 3 },
    };
    const result = compareRestoredToManifest({
      manifest: v1,
      restored: [{ name: 'products', documents: 3, indexes: [], options: {} }],
    });
    assert.equal(result.ok, true, 'the document counts still have to match');
    assert.equal(result.structureVerified, false, 'no index or option could be proved');
    assert.deepEqual(result.problems, []);
  });
});

unitSuite('restore drill — crash remnants (no database)', () => {
  const created = [];

  after(async () => {
    for (const dir of created) await rm(dir, { recursive: true, force: true }).catch(() => {});
  });

  it('owns a directory only when the marker names this tool and this directory', () => {
    const name = `${DRILL_DIR_PREFIX}abc123`;
    const state = { tool: DRILL_TOOL_ID, runId: name, phase: 'restoring' };
    assert.equal(isDrillOwnedDirectory({ name, state }), true);
    assert.equal(isDrillOwnedDirectory({ name, state: { ...state, tool: 'something-else' } }), false);
    assert.equal(isDrillOwnedDirectory({ name, state: { ...state, runId: 'other' } }), false);
    assert.equal(isDrillOwnedDirectory({ name, state: null }), false);
    assert.equal(isDrillOwnedDirectory({ name: 'not-a-drill-dir', state }), false);

    const split = classifyRemnants([
      { name, state },
      { name: `${DRILL_DIR_PREFIX}nomarker`, state: null },
      { name: 'unrelated', state },
    ]);
    assert.deepEqual(split.owned.map((entry) => entry.name), [name]);
    assert.deepEqual(split.unrecognised.map((entry) => entry.name), [`${DRILL_DIR_PREFIX}nomarker`]);
    assert.equal(looksInterrupted(state), true);
    assert.equal(looksInterrupted({ phase: 'dry-run' }), false);
  });

  it('overwrites and removes a plaintext file, and tolerates one that is already gone', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), DRILL_DIR_PREFIX));
    created.push(dir);
    const file = path.join(dir, 'manifest.json');
    await writeFile(file, '{"secret":"plaintext"}');
    assert.equal(await secureRemoveFile(file), true);
    await assert.rejects(() => readFile(file, 'utf8'), /ENOENT/);
    assert.equal(await secureRemoveFile(file), false);
  });

  it('never overwrites a non-regular file', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), DRILL_DIR_PREFIX));
    created.push(dir);
    assert.equal(await secureRemoveFile(dir), false, 'a directory is not a plaintext file to shred');
  });

  it('refuses to remove a directory without the marker, and removes a marked one', async () => {
    const unmarked = await mkdtemp(path.join(os.tmpdir(), DRILL_DIR_PREFIX));
    created.push(unmarked);
    await writeFile(path.join(unmarked, 'manifest.json'), '{}');
    await assert.rejects(
      // No caller-supplied object is accepted: ownership comes from the marker file alone, so a
      // foreign claim cannot make an unmarked directory removable.
      () => secureRemoveOwnedTree(unmarked),
      /does not carry this drill's ownership marker/,
    );

    const marked = await mkdtemp(path.join(os.tmpdir(), DRILL_DIR_PREFIX));
    created.push(marked);
    const name = path.basename(marked);
    const state = { tool: DRILL_TOOL_ID, runId: name, phase: 'restoring' };
    await writeFile(path.join(marked, DRILL_STATE_FILE), JSON.stringify(state));
    await writeFile(path.join(marked, 'manifest.json'), '{"secret":"plaintext"}');
    await secureRemoveOwnedTree(marked);
    await assert.rejects(() => readFile(path.join(marked, 'manifest.json'), 'utf8'), /ENOENT/);
  });
});

unitSuite('restore drill — durable state marker (no database)', () => {
  const created = [];

  after(async () => {
    for (const dir of created) await rm(dir, { recursive: true, force: true }).catch(() => {});
  });

  it('resolves DRILL_STATE_DIR, and defaults to ~/.inventory-ai', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'drill-durable-'));
    created.push(dir);
    assert.equal(
      durableStatePath({ env: { DRILL_STATE_DIR: dir }, home: 'ignored' }),
      path.join(dir, DRILL_DURABLE_STATE_FILE),
    );
    assert.equal(
      durableStatePath({ env: {}, home: path.join('C:', 'Users', 'owner') }),
      path.join('C:', 'Users', 'owner', '.inventory-ai', DRILL_DURABLE_STATE_FILE),
    );
  });

  it('survives removal of the temporary work directory and still names the interrupted phase', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'drill-durable-'));
    created.push(root);
    const marker = path.join(root, DRILL_DURABLE_STATE_FILE);
    const workDir = path.join(root, `${DRILL_DIR_PREFIX}run-1`);
    await mkdir(workDir);
    await writeFile(path.join(workDir, DRILL_STATE_FILE), '{}');

    await writeDurableState(marker, {
      runId: path.basename(workDir),
      phase: 'restoring',
      workDir,
      archive: 'inventoryai_prod_db-20261206T010000Z.tar.gz.gpg',
    });

    // The failure the durable marker exists for: temp cleanup removes the directory, not the evidence.
    await rm(workDir, { recursive: true, force: true });

    const read = await readDurableState(marker);
    assert.equal(read.exists, true);
    assert.equal(read.error, null);
    assert.equal(isDurableStateOwned(read.state), true);
    assert.equal(read.state.phase, 'restoring');
    assert.equal(looksInterrupted(read.state), true);
    assert.equal(read.state.workDir, workDir);
    assert.equal((await readFile(marker, 'utf8')).includes('mongodb://'), false, 'no URI is stored');
  });

  it('is removed after a completed run, and tolerates a marker that is already gone', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'drill-durable-'));
    created.push(root);
    const marker = path.join(root, DRILL_DURABLE_STATE_FILE);
    await writeDurableState(marker, { runId: 'run-2', phase: 'verifying' });
    assert.equal(await clearDurableState(marker), true);
    assert.equal((await readDurableState(marker)).exists, false);
    assert.equal(await clearDurableState(marker), false);
  });

  it('never overwrites or removes a marker this drill did not write', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'drill-durable-'));
    created.push(root);
    const foreign = path.join(root, 'foreign-state.json');
    const other = { tool: 'some-other-tool', runId: 'run-3', phase: 'restoring' };
    await writeFile(foreign, JSON.stringify(other));

    await assert.rejects(
      () => writeDurableState(foreign, { runId: 'run-4', phase: 'selected' }),
      /not this drill's durable state file/,
    );
    await assert.rejects(() => clearDurableState(foreign), /not this drill's durable state file/);
    assert.deepEqual((await readDurableState(foreign)).state, other);

    const corrupt = path.join(root, 'corrupt-state.json');
    await writeFile(corrupt, 'not json');
    await assert.rejects(() => writeDurableState(corrupt, { runId: 'run-5', phase: 'selected' }));
    await assert.rejects(() => clearDurableState(corrupt), /not this drill's durable state file/);
    assert.equal((await readDurableState(corrupt)).error, 'the file is not valid JSON');
  });
});

unitSuite('restore drill — durable state recovery (no database)', () => {
  const created = [];

  after(async () => {
    for (const dir of created) await rm(dir, { recursive: true, force: true }).catch(() => {});
  });

  async function markerFile() {
    const root = await mkdtemp(path.join(os.tmpdir(), 'drill-recovery-'));
    created.push(root);
    return path.join(root, DRILL_DURABLE_STATE_FILE);
  }

  it('separates a marker this drill owns from one it can only report', async () => {
    const marker = await markerFile();
    assert.deepEqual(classifyDurableState(await readDurableState(marker)), {
      kind: 'absent',
      recoverable: false,
      reason: '',
    });

    await writeDurableState(marker, { runId: 'run-1', phase: 'selected' });
    const owned = classifyDurableState(await readDurableState(marker));
    assert.equal(owned.kind, 'owned');
    assert.equal(owned.recoverable, true);

    await writeFile(marker, JSON.stringify({ tool: 'some-other-tool', runId: 'run-2', phase: 'restoring' }));
    const other = classifyDurableState(await readDurableState(marker));
    assert.equal(other.kind, 'unowned');
    assert.equal(other.recoverable, false);
    assert.match(other.reason, /names tool "some-other-tool"/);

    await writeFile(marker, '{ not json');
    assert.match(classifyDurableState(await readDurableState(marker)).reason, /not valid JSON/);

    await writeFile(marker, '"just a string"');
    assert.match(classifyDurableState(await readDurableState(marker)).reason, /not a JSON object/);

    await writeFile(marker, JSON.stringify({ tool: DRILL_TOOL_ID, runId: 'run-3' }));
    assert.match(classifyDurableState(await readDurableState(marker)).reason, /records no phase/);

    await writeFile(marker, JSON.stringify({ tool: DRILL_TOOL_ID, phase: 'selected' }));
    assert.match(classifyDurableState(await readDurableState(marker)).reason, /records no run id/);
  });

  it('never lets a caller claim another tool wrote the marker', async () => {
    const marker = await markerFile();
    await writeDurableState(marker, { tool: 'some-other-tool', runId: 'run-4', phase: 'selected' });
    const read = await readDurableState(marker);
    assert.equal(read.state.tool, DRILL_TOOL_ID, 'the identity is this module\'s, not the caller\'s');
    assert.equal(classifyDurableState(read).kind, 'owned');
  });

  it('clears only pre-restore markers; a partial-restore phase needs the scratch database emptied first', () => {
    for (const phase of PRE_RESTORE_PHASES) {
      assert.equal(needsScratchCleanup({ phase }), false, `${phase} writes nothing to a database`);
      assert.equal(looksInterrupted({ phase }), false);
    }
    for (const phase of ['restoring', 'verifying', 'cleaning']) {
      assert.equal(needsScratchCleanup({ phase }), true, `${phase} may follow a restore`);
    }
    assert.equal(needsScratchCleanup({}), true, 'a marker with no phase cannot be called pre-restore');
  });

  it('keeps an interrupted restore visible after temp cleanup, and refuses the quick recovery', async () => {
    const marker = await markerFile();
    const workDir = path.join(path.dirname(marker), `${DRILL_DIR_PREFIX}run-7`);
    await mkdir(workDir);
    await writeDurableState(marker, { runId: path.basename(workDir), phase: 'restoring', workDir });

    // The failure this marker exists for: temp cleanup (or a reboot) removes the directory only.
    await rm(workDir, { recursive: true, force: true });

    const read = await readDurableState(marker);
    assert.equal(classifyDurableState(read).kind, 'owned');
    assert.equal(needsScratchCleanup(read.state), true, 'the CLI must send this to --abandon-previous');
    assert.equal(read.state.workDir, workDir);
  });

  it('writes atomically: no temporary file is left, and an abandoned one is replaced', async () => {
    const marker = await markerFile();
    const dir = path.dirname(marker);
    await writeDurableState(marker, { runId: 'run-5', phase: 'selected' });
    assert.deepEqual((await readdir(dir)).sort(), [DRILL_DURABLE_STATE_FILE]);

    // A killed run leaves the half-written temporary behind. It is not the marker, so it is never
    // read as evidence, and it does not block the next run: the atomic write reuses its name.
    await writeFile(`${marker}.tmp`, '{"half":');
    assert.equal((await readDurableState(marker)).state.runId, 'run-5');
    await writeDurableState(marker, { runId: 'run-6', phase: 'decrypted' });
    assert.deepEqual((await readdir(dir)).sort(), [DRILL_DURABLE_STATE_FILE]);
    assert.equal((await readDurableState(marker)).state.runId, 'run-6');
  });

  it('a refused recovery changes nothing on disk', async () => {
    const marker = await markerFile();
    const foreign = '{ "tool": "other", "runId": "r", "phase": "restoring" }';
    await writeFile(marker, foreign);

    await assert.rejects(() => clearDurableState(marker), /not this drill's durable state file/);
    await assert.rejects(
      () => writeDurableState(marker, { runId: 'r2', phase: 'selected' }),
      /not this drill's durable state file/,
    );
    assert.equal(await readFile(marker, 'utf8'), foreign, 'the foreign marker is byte-for-byte untouched');
    assert.equal(classifyDurableState(await readDurableState(marker)).kind, 'unowned');
  });
});

unitSuite('restore drill — collection measurement (no database)', () => {
  function fakeDb({ documents = 0, indexes = [], options = {}, error = null } = {}) {
    return {
      // `Db.listCollections` returns a cursor, not a promise; `.toArray()` is the awaited part.
      listCollections: () => ({ toArray: async () => [{ name: 'products', options }] }),
      collection: () => ({
        indexes: async () => {
          if (error) throw error;
          return indexes.map((name) => ({ name }));
        },
        countDocuments: async () => documents,
      }),
    };
  }

  it('measures documents, indexes and options of a collection that exists', async () => {
    const entry = await measureCollection(
      fakeDb({ documents: 3, indexes: ['_id_', 'sku_1'], options: { validator: { bsonType: 'object' } } }),
      'products',
    );
    assert.deepEqual(entry, {
      name: 'products',
      documents: 3,
      indexes: ['sku_1'],
      options: { validator: { bsonType: 'object' } },
      emptyNamespace: false,
    });
  });

  it('treats a namespace MongoDB never created as an empty collection', async () => {
    const error = new Error('ns does not exist: inventoryai_test_db.platform_admin_guards');
    error.code = 26;
    const entry = await measureCollection(fakeDb({ error }), 'platform_admin_guards');
    assert.deepEqual(entry, {
      name: 'platform_admin_guards',
      documents: 0,
      indexes: [],
      options: {},
      emptyNamespace: true,
    });
  });

  it('never turns a permission or connection failure into an empty collection', async () => {
    const denied = new Error('not authorized on inventoryai_test_db to execute command');
    denied.code = 13;
    await assert.rejects(() => measureCollection(fakeDb({ error: denied }), 'products'), /not authorized/);
  });
});

unitSuite('restore drill — scratch cleanup (no database)', () => {
  /** A stand-in for `mongoose.connection.db` with the two methods the cleanup uses. */
  function fakeDb(names) {
    const state = {
      names: [...names],
      stubborn: false,
      onDrop: null,
      remaining: () => [...state.names].sort(),
      listCollections: async () => ({ toArray: async () => state.names.map((name) => ({ name })) }),
      dropCollection: async (name) => {
        if (state.onDrop) state.onDrop(name);
        if (!state.stubborn) state.names = state.names.filter((entry) => entry !== name);
      },
    };
    return state;
  }

  const clear = (db) =>
    clearScratchDatabase({ db, connectionName: DRILL_TARGET_DATABASE, databaseName: DRILL_TARGET_DATABASE });

  it('drops each collection instead of the database, so readWrite is enough', async () => {
    const source = await readFile(drillScript, 'utf8');
    assert.doesNotMatch(source, /\.dropDatabase\(/, 'the readWrite user is not granted dropDatabase');
    assert.match(source, /clearScratchDatabase\(\{/, 'cleanup uses the collection-by-collection path');
  });

  it('clears every non-system collection and proves the database is empty', async () => {
    const db = fakeDb(['orders', 'system.views', 'products']);
    const result = await clear(db);
    assert.deepEqual(result.dropped, ['orders', 'products']);
    assert.equal(result.collections, 2);
    assert.deepEqual(db.remaining(), ['system.views'], 'system bookkeeping is not restored data');
  });

  it('refuses a connection or a target other than the disposable database', async () => {
    const db = fakeDb(['products']);
    await assert.rejects(
      () =>
        clearScratchDatabase({
          db,
          connectionName: 'inventoryai_dev_db',
          databaseName: DRILL_TARGET_DATABASE,
        }),
      /live connection is "inventoryai_dev_db"/,
    );
    await assert.rejects(
      () =>
        clearScratchDatabase({
          db,
          connectionName: 'inventoryai_prod_db',
          databaseName: 'inventoryai_prod_db',
        }),
      /must be exactly "inventoryai_test_db"/,
    );
    await assert.rejects(() => clearScratchDatabase({ db }), /live connection is "undefined"/);
    assert.deepEqual(db.remaining(), ['products'], 'a refused clear drops nothing');
  });

  it('treats a collection another client already removed as done', async () => {
    const db = fakeDb(['orders', 'products']);
    db.onDrop = (name) => {
      db.names = db.names.filter((entry) => entry !== name);
      if (name === 'products') {
        const error = new Error('ns not found');
        error.code = 26;
        throw error;
      }
    };
    const result = await clear(db);
    assert.deepEqual(result.dropped, ['orders']);
    assert.deepEqual(db.remaining(), []);
  });

  it('fails loudly when a collection survives, and names it', async () => {
    const db = fakeDb(['products']);
    db.stubborn = true;
    await assert.rejects(
      () => clear(db),
      /1 collection\(s\) remain in "inventoryai_test_db" after the cleanup \(products\)/,
    );
  });

  it('reports a drop the restricted user may not perform instead of claiming success', async () => {
    const db = fakeDb(['products']);
    db.onDrop = () => {
      const error = new Error('not authorized on inventoryai_test_db to execute command');
      error.code = 13;
      throw error;
    };
    await assert.rejects(() => clear(db), /could not be dropped \(not authorized/);
  });

  it('lists the collections a cleanup would remove, sorted, without system bookkeeping', () => {
    assert.deepEqual(
      scratchCollectionNames([{ name: 'products' }, { name: 'system.views' }, { name: 'orders' }]),
      ['orders', 'products'],
    );
    assert.deepEqual(scratchCollectionNames([{ name: 'b' }, { name: 'a' }]), ['a', 'b']);
    assert.deepEqual(scratchCollectionNames([]), []);
    assert.deepEqual(scratchCollectionNames(undefined), []);
  });
});

unitSuite('restore drill — freshness window follows the backup health check', () => {
  it('uses the same stale threshold as the health endpoint', () => {
    // A drill that accepted an older archive would certify a schedule the health check already calls
    // dead. Changing either number must fail here until the other one follows.
    assert.equal(
      DRILL_MAX_AGE_HOURS,
      DEFAULT_BACKUP_MAX_AGE_HOURS,
      'the drill window must equal the threshold /api/health/backup reports as stale',
    );
  });
});
