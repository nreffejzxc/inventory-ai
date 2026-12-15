// Restore-drill core — the pure decisions the drill command makes before it touches an
// archive or a database.
//
// WHY THIS IS SEPARATE FROM THE CLI. The drill's interesting properties are refusals: it
// must never run against the production host, never target a database other than the
// disposable one, never accept an archive the backup health check would call stale, and never
// delete a temporary directory it cannot prove it created. Those are functions of values (a listing,
// a URI, a state file), so they live here and are tested without a database, a key, or a
// network call. `restore-drill.mjs` does the I/O and holds no decision of its own.
//
// The plaintext the drill decrypts is a copy of production data. Two rules follow:
//
//   1. Every temporary file lives inside ONE directory this drill created, named with the
//      `inventory-ai-drill-` prefix and carrying a `drill-state.json` that names the tool and
//      the run. A directory without that marker is never deleted, even if its name matches.
//   2. Removal overwrites the bytes before unlinking. That is best-effort (SSD wear
//      levelling and copy-on-write filesystems can keep an old copy) and is stated as such,
//      not sold as a guarantee.
import { mkdir, open, readFile, readdir, rename, unlink, writeFile, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { BackupSafetyError, BACKUP_FORMAT, isSystemCollection } from './lib.mjs';
import { uriDatabaseMismatch } from '../lib/mongo-uri.mjs';

/** Names the tool in every state file. A file without it is not a drill's. */
export const DRILL_TOOL_ID = 'inventory-ai-restore-drill';

/** The ownership marker written first in every drill temporary directory. */
export const DRILL_STATE_FILE = 'drill-state.json';

/** Prefix for the drill's own temporary directories under the OS temp directory. */
export const DRILL_DIR_PREFIX = 'inventory-ai-drill-';

/**
 * The durable run marker, kept OUTSIDE the OS temp directory.
 *
 * The per-directory `drill-state.json` disappears with the directory it describes, so a crash
 * followed by temp cleanup or a reboot would leave no evidence. This file names the last run,
 * its phase and its working directory, and is removed only when the run completes, by
 * `--recover-state` for a pre-restore phase, or by `--abandon-previous`. It holds no connection
 * string, credential or archive content.
 *
 * RECOVERY. A marker this drill can prove it wrote is `owned`; anything else (another tool's file,
 * invalid JSON, unreadable) is `unowned` and is never overwritten or deleted. `--recover-state`
 * clears the first kind only, and refuses it while its phase says the scratch database may hold a
 * partial restore — that case is `--abandon-previous`, which empties the database first.
 */
export const DRILL_DURABLE_STATE_FILE = 'restore-drill-state.json';

/** The one database a drill may write to. Deliberately narrower than `restore:db`. */
export const DRILL_TARGET_DATABASE = 'inventoryai_test_db';

/** One hour in milliseconds: the drill measures archive age in hours, not days. */
const HOUR_MS = 3_600_000;

/**
 * The oldest archive a drill will accept when no threshold is configured: the 30 hours the backup
 * health check calls stale.
 *
 * WHY NOT THE 7-DAY RETENTION CEILING. Retention answers "what may still exist"; freshness answers
 * "is the six-hourly schedule still producing restorable copies". A six-day-old archive is inside
 * retention and would restore, but `backupFreshness` reports the backup dead at
 * `DEFAULT_BACKUP_MAX_AGE_HOURS` (30) — so a drill that passed on it would certify a schedule that
 * had already stopped. The two numbers are pinned together by a test, so changing one fails the
 * suite until the other follows.
 */
export const DRILL_MAX_AGE_HOURS = 30;

/**
 * The freshness window this run should use: `BACKUP_MAX_AGE_HOURS` when it is a positive number,
 * otherwise the 30 hours above.
 *
 * The health endpoint reads that variable through the same rule, so raising or lowering it moves
 * both decisions together and a drill can never accept an archive the health check calls dead. The
 * pure helpers below keep the constant as their own default, so a test is never at the mercy of the
 * machine's environment; the CLI resolves this once and passes the result down.
 */
export function configuredMaxAgeHours(env = process.env) {
  const parsed = Number(env?.BACKUP_MAX_AGE_HOURS);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DRILL_MAX_AGE_HOURS;
}

/** The archive a drill must restore. A test/dev dump in the bucket proves nothing about production. */
export const DRILL_ARCHIVE_DATABASE = 'inventoryai_prod_db';

/** `inventoryai_prod_db-20261206T010000Z.tar.gz.gpg` — the shape the wrapper writes. */
const ARCHIVE_PATTERN = /^([A-Za-z0-9_]+)-(\d{8}T\d{6}Z)\.tar\.gz\.gpg$/;

/** Phases after which the scratch database may hold a partial restore. */
export const INTERRUPTED_RESTORE_PHASES = Object.freeze(['restoring', 'verifying']);

/**
 * Phases in which nothing has been written to the scratch database.
 *
 * A durable marker recording one of these can be cleared on its own; any other phase (including
 * `cleaning`, which can follow a failed verification) means the scratch database has to be emptied
 * before the evidence is removed.
 */
export const PRE_RESTORE_PHASES = Object.freeze([
  'selected',
  'downloading',
  'decrypted',
  'verified-manifest',
  'dry-run',
]);

/** True when a marker's phase means the scratch database may already have been written to. */
export function needsScratchCleanup(state) {
  return !PRE_RESTORE_PHASES.includes(String(state?.phase ?? ''));
}

/**
 * The database name and capture time encoded in an archive filename, or null.
 *
 * The name is the only age evidence available before the archive is decrypted, so an
 * unparseable name is refused rather than assumed fresh.
 */
export function parseArchiveName(name) {
  const base = path.basename(String(name ?? ''));
  const match = ARCHIVE_PATTERN.exec(base);
  if (!match) return null;
  const stamp = match[2];
  const iso = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T` +
    `${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}Z`;
  const capturedAt = new Date(iso);
  if (Number.isNaN(capturedAt.getTime())) return null;
  return { database: match[1], stamp, capturedAt, archive: base, sidecar: `${base}.sha256` };
}

/**
 * Pick the newest archive that has a sidecar, and refuse one outside the window.
 *
 * The newest WITHOUT a sidecar is recorded instead of silently skipped: "the newest backup
 * is unproven" is a finding the operator needs, not a reason to quietly restore yesterday's.
 */
export function selectNewestArchive(
  names,
  { now = new Date(), maxAgeHours = DRILL_MAX_AGE_HOURS, database = DRILL_ARCHIVE_DATABASE } = {},
) {
  const listing = new Set((names ?? []).map((name) => path.basename(String(name ?? ''))));
  const parsed = [...listing].map(parseArchiveName).filter(Boolean);
  const archives = parsed
    .filter((entry) => entry.database === database)
    .sort((a, b) => b.capturedAt - a.capturedAt);

  if (archives.length === 0) {
    const other = parsed.filter((entry) => entry.database !== database).map((entry) => entry.archive);
    throw new BackupSafetyError(
      `Refusing to drill: no "${database}" archive was found in the listing` +
        `${other.length ? ` (other database archives: ${other.slice(0, 5).join(', ')})` : ''}.`,
    );
  }

  const skippedWithoutSidecar = archives.filter((entry) => !listing.has(entry.sidecar)).map((entry) => entry.archive);
  const chosen = archives.find((entry) => listing.has(entry.sidecar));
  if (!chosen) {
    throw new BackupSafetyError(
      'Refusing to drill: every archive in the listing is missing its .sha256 sidecar, so none can be proved. ' +
        `Missing sidecars: ${skippedWithoutSidecar.join(', ')}.`,
    );
  }

  const ageHours = assertArchiveAge({
    archive: chosen.archive,
    capturedAt: chosen.capturedAt,
    now,
    maxAgeHours,
  });

  return { ...chosen, ageHours, skippedWithoutSidecar };
}

/**
 * Refuse an archive whose capture time is outside the freshness window, and return its age in hours.
 *
 * One rule for both entry points — the newest archive picked from a listing, and a copy named with
 * `--archive=`. The window is the six-hourly cadence rather than the retention ceiling: an archive
 * the backup health check already calls stale would certify a schedule that has stopped producing
 * restorable copies, which is the opposite of what a drill is for. A day of clock skew is tolerated
 * before a capture time is called impossible, because an unreadable age is a different failure from
 * an old one.
 */
export function assertArchiveAge({
  archive,
  capturedAt,
  now = new Date(),
  maxAgeHours = DRILL_MAX_AGE_HOURS,
} = {}) {
  const ageHours = (new Date(now).getTime() - new Date(capturedAt).getTime()) / HOUR_MS;
  if (!Number.isFinite(ageHours) || ageHours < -24) {
    throw new BackupSafetyError(
      `Refusing to drill: "${archive}" has a capture time in the future, so its age cannot be trusted.`,
    );
  }
  if (ageHours > maxAgeHours) {
    throw new BackupSafetyError(
      `Refusing to drill: "${archive}" is ${ageHours.toFixed(1)} hour(s) old, outside the ` +
        `${maxAgeHours}-hour freshness window. A drill of an archive the backup health check would ` +
        'already call stale proves nothing about a schedule that has stopped producing restorable copies.',
    );
  }
  return ageHours;
}

/**
 * The age recorded INSIDE the decrypted manifest, checked after the sidecar proves the bytes.
 *
 * The filename is the only age evidence available before decryption, and a renamed archive with a
 * recomputed sidecar could look fresh. The manifest travels inside the verified archive, so a
 * disagreement means the file is not what its name says. A manifest that records no usable time is
 * left to the filename check rather than refused, so a legacy archive is not blocked by a missing field.
 */
export function assertArchiveFresh(
  manifest,
  { now = new Date(), maxAgeHours = DRILL_MAX_AGE_HOURS } = {},
) {
  const stamp = manifest?.finishedAt ?? manifest?.startedAt;
  if (!stamp) return null;
  const finishedAt = new Date(stamp);
  if (Number.isNaN(finishedAt.getTime())) return null;
  const ageHours = (new Date(now).getTime() - finishedAt.getTime()) / HOUR_MS;
  if (ageHours > maxAgeHours) {
    throw new BackupSafetyError(
      `Refusing to restore: the manifest records a finish time ${ageHours.toFixed(1)} hour(s) old, ` +
        `outside the ${maxAgeHours}-hour freshness window. The filename and the archive contents ` +
        'disagree about the archive age.',
    );
  }
  return ageHours;
}

/** Read a `.sha256` sidecar (`<digest>  <name>`); refuse anything that is not a SHA-256. */
export function parseSidecar(text) {
  const digest = String(text ?? '').trim().split(/\s+/)[0]?.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(digest ?? '')) {
    throw new BackupSafetyError(
      'Refusing to drill: the checksum sidecar does not contain a SHA-256 digest.',
    );
  }
  return digest;
}

/**
 * The host a connection string points at, or `''`.
 *
 * Only the host is returned — never credentials, the path or the query, all of which the
 * drill must keep out of logs. Handles `mongodb://`, `mongodb+srv://`, several hosts,
 * `host:port`, bracketed IPv6 and credentials containing `@`.
 */
export function hostFromUri(uri) {
  const raw = String(uri ?? '').trim();
  if (!raw) return '';
  const withoutScheme = raw.replace(/^mongodb(\+srv)?:\/\//i, '');
  const at = withoutScheme.lastIndexOf('@');
  const afterCredentials = at === -1 ? withoutScheme : withoutScheme.slice(at + 1);
  const hostSection = afterCredentials.split('/')[0].split('?')[0].trim();
  if (!hostSection) return '';
  const first = hostSection.split(',')[0].trim();
  if (first.startsWith('[')) {
    const end = first.indexOf(']');
    return (end === -1 ? first : first.slice(1, end)).toLowerCase();
  }
  return first.split(':')[0].trim().toLowerCase();
}

/** `a,b , c` → `['a','b','c']`, lowercased. Used for the host lists. */
export function parseHostList(value) {
  return String(value ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Guard — the drill's own host must be provable and must not be the production host.
 *
 * `forbiddenHosts` is a configured list (the production host from `MONGODB_URI` plus
 * `DRILL_FORBIDDEN_HOSTS`). It is never inferred from "the drill URI that works".
 * `allowedHosts`, when non-empty, is an allowlist: membership is required as well.
 */
export function assertDrillHost({ drillUri, forbiddenHosts = [], allowedHosts = [] } = {}) {
  const host = hostFromUri(drillUri);
  if (!host) {
    throw new BackupSafetyError(
      'Refusing to drill: the scratch connection string names no host, so it cannot be proved isolated.',
    );
  }
  const forbidden = new Set(parseHostList([...forbiddenHosts].join(',')));
  if (forbidden.has(host)) {
    throw new BackupSafetyError(
      `Refusing to drill: the scratch host "${host}" is the production host. ` +
        'The drill must run against its own deployment, never the production cluster.',
    );
  }
  const allowed = parseHostList([...allowedHosts].join(','));
  if (allowed.length > 0 && !allowed.includes(host)) {
    throw new BackupSafetyError(
      `Refusing to drill: the scratch host "${host}" is not in DRILL_ALLOWED_HOSTS.`,
    );
  }
  return host;
}

/**
 * Guard — the scratch target is exactly `inventoryai_test_db` and the URI agrees with it.
 *
 * This is the drill's own, narrower version of `assertRestoreTarget`: `restore:db` also
 * permits `inventoryai_dev_db`, but a drill must not use a database a developer is working
 * in. It also refuses a production-looking name before any connection is opened.
 */
export function assertDrillTarget({ drillUri, databaseName = DRILL_TARGET_DATABASE } = {}) {
  const value = String(databaseName ?? '').trim();
  if (value !== DRILL_TARGET_DATABASE) {
    throw new BackupSafetyError(
      `Refusing to drill: the target must be exactly "${DRILL_TARGET_DATABASE}", got "${value}".`,
    );
  }
  if (!String(drillUri ?? '').trim()) {
    throw new BackupSafetyError(
      'Refusing to drill: the scratch connection string is empty, so the target cannot be proved.',
    );
  }
  const uriDatabase = uriDatabaseMismatch(drillUri, value);
  if (uriDatabase) {
    throw new BackupSafetyError(
      `Refusing to drill: the scratch connection string names "${uriDatabase}" but the drill ` +
        `targets "${value}". Nothing was restored.`,
    );
  }
  return value;
}

/** Canonical form for comparing BSON/JSON option documents regardless of key order. */
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = canonical(value[key]);
    return out;
  }
  return value;
}

/** True when two option values are the same document, key order ignored. */
export function sameOptionValue(left, right) {
  return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
}

/**
 * Compare a restored scratch database with the manifest that was restored.
 *
 * `restored` is one entry per collection measured from the live database:
 * `{ name, documents, indexes: [names], options: {…} }`. Checks are exact:
 *
 *   * every manifest collection exists with the recorded document count;
 *   * no collection exists that the manifest did not record (a leftover from an earlier,
 *     interrupted drill would otherwise pass a count-only check);
 *   * the total equals `manifest.totals.documents`;
 *   * for a v2 archive the index NAME SETS match and at least one index was recreated —
 *     a zero is a defect, not a nuance;
 *   * every collection option the manifest recorded is present and equal.
 *
 * A v1 archive recorded neither indexes nor options. It is reported as
 * `structureVerified: false` — a finding, never a pass.
 */
export function compareRestoredToManifest({ manifest, restored } = {}) {
  const entries = Array.isArray(manifest?.collections) ? manifest.collections : [];
  const live = new Map((restored ?? []).map((entry) => [entry.name, entry]));
  const problems = [];
  const structureRequired = manifest?.format === BACKUP_FORMAT;

  let documents = 0;
  let indexes = 0;
  let options = 0;

  for (const entry of entries) {
    const found = live.get(entry.name);
    if (!found) {
      problems.push(`collection "${entry.name}" is missing after the restore`);
      continue;
    }
    documents += Number(found.documents) || 0;
    if ((Number(found.documents) || 0) !== entry.count) {
      problems.push(
        `collection "${entry.name}" holds ${found.documents} document(s), the manifest recorded ${entry.count}`,
      );
    }

    const recordedOptions = entry.options && typeof entry.options === 'object' ? entry.options : {};
    for (const key of Object.keys(recordedOptions)) {
      const liveOptions = found.options && typeof found.options === 'object' ? found.options : {};
      if (!sameOptionValue(liveOptions[key], recordedOptions[key])) {
        problems.push(`collection "${entry.name}" did not restore its option "${key}"`);
      } else {
        options += 1;
      }
    }

    if (structureRequired) {
      const expected = new Set((entry.indexes ?? []).map((spec) => spec?.name).filter(Boolean));
      const actual = new Set((found.indexes ?? []).filter(Boolean));
      for (const name of expected) {
        if (!actual.has(name)) problems.push(`collection "${entry.name}" is missing index "${name}"`);
      }
      for (const name of actual) {
        if (!expected.has(name)) problems.push(`collection "${entry.name}" has an unexpected index "${name}"`);
      }
      indexes += actual.size;
    }
  }

  for (const name of live.keys()) {
    if (!entries.some((entry) => entry.name === name)) {
      problems.push(`collection "${name}" exists in the scratch database but is not in the manifest`);
    }
  }

  if (Number.isFinite(manifest?.totals?.documents) && documents !== manifest.totals.documents) {
    problems.push(
      `the restored document total is ${documents}, the manifest recorded ${manifest.totals.documents}`,
    );
  }
  if (structureRequired && indexes === 0) {
    problems.push(
      'structure: 0 index(es) recreated for a v2 archive — the restore did not rebuild indexes',
    );
  }

  return {
    ok: problems.length === 0,
    problems,
    structureVerified: structureRequired,
    totals: { collections: entries.length, documents, indexes, options },
  };
}

/**
 * Measure one restored collection, treating a namespace MongoDB never created as empty.
 *
 * A collection with no documents, no indexes and no collection options has nothing for MongoDB to
 * store, so neither the dump nor the restore creates the namespace and `indexes()` answers
 * `NamespaceNotFound` (code 26). That is not a failed read: the manifest's own numbers decide whether
 * the collection is accounted for, so the collection is measured as empty and `emptyNamespace` lets
 * the caller report it rather than abort the drill. Every other error still propagates — a
 * permission or connection failure must never be mistaken for an empty collection.
 *
 * Only the index read needs that check. `countDocuments` and `listCollections` answer 0 and an empty
 * cursor for a namespace that does not exist, so they run after it and cannot throw this code.
 */
export async function measureCollection(db, name) {
  const collection = db.collection(name);
  let specs;
  try {
    specs = await collection.indexes();
  } catch (error) {
    if (error?.code !== 26) throw error;
    return { name, documents: 0, indexes: [], options: {}, emptyNamespace: true };
  }
  const [listed] = await db.listCollections({ name }).toArray();
  return {
    name,
    documents: await collection.countDocuments({}),
    indexes: specs.map((spec) => spec?.name).filter((indexName) => indexName && indexName !== '_id_'),
    options: listed?.options ?? {},
    emptyNamespace: false,
  };
}

/** True when `state` is this tool's marker for exactly the directory it sits in. */
export function isDrillOwnedDirectory({ name, state } = {}) {
  if (!String(name ?? '').startsWith(DRILL_DIR_PREFIX)) return false;
  if (!state || typeof state !== 'object') return false;
  if (state.tool !== DRILL_TOOL_ID) return false;
  if (state.runId !== name) return false;
  return typeof state.phase === 'string' && state.phase.length > 0;
}

/**
 * Split candidate temporary directories into the drill's own and everything else.
 *
 * `entries` is `[{ name, state }]`, where `state` is the parsed marker or null. A directory
 * whose name matches the prefix but whose marker is missing, unreadable or foreign is
 * `unrecognised` and is NEVER deleted — the name alone is not proof of ownership.
 */
export function classifyRemnants(entries) {
  const owned = [];
  const unrecognised = [];
  for (const entry of entries ?? []) {
    if (!String(entry?.name ?? '').startsWith(DRILL_DIR_PREFIX)) continue;
    if (isDrillOwnedDirectory(entry)) owned.push(entry);
    else unrecognised.push(entry);
  }
  return { owned, unrecognised };
}

/** True when a state's phase means a restore may have stopped part-way through. */
export function looksInterrupted(state) {
  return INTERRUPTED_RESTORE_PHASES.includes(String(state?.phase ?? ''));
}

/**
 * Write JSON so the target is either the previous file or the complete new one, never a half-write.
 *
 * The temporary name is fixed rather than random: a `.tmp` left by a killed run is reused by the next
 * write instead of accumulating, and a rename over the target is atomic on one filesystem.
 */
async function writeJsonAtomic(file, payload) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  await writeFile(temporary, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  await rename(temporary, file);
  return file;
}

/** Write the ownership marker before any plaintext is created in `dir`. */
export async function writeDrillState(dir, state) {
  // `tool` is written last so a caller-supplied value can never shadow this drill's identity.
  return writeJsonAtomic(path.join(dir, DRILL_STATE_FILE), { ...state, tool: DRILL_TOOL_ID });
}

/** Where the durable marker lives: `DRILL_STATE_DIR` or `~/.inventory-ai/`. */
export function durableStatePath({ env = process.env, home = os.homedir() } = {}) {
  const dir = String(env.DRILL_STATE_DIR ?? '').trim();
  return dir
    ? path.join(dir, DRILL_DURABLE_STATE_FILE)
    : path.join(home, '.inventory-ai', DRILL_DURABLE_STATE_FILE);
}

/** Where a run's report is kept: `DRILL_REPORT_DIR` or `~/.inventory-ai/drill-reports/`. */
export function durableReportDir({ env = process.env, home = os.homedir() } = {}) {
  const dir = String(env.DRILL_REPORT_DIR ?? '').trim();
  return dir ? dir : path.join(home, '.inventory-ai', 'drill-reports');
}

/**
 * Write one run's report where it survives the session, then prove it is there.
 *
 * WHY THIS EXISTS. The report used to be a stdout line and nothing else, so a passing drill proved
 * nothing once the terminal closed — the audit could find no artifact at all. The file is written
 * atomically and read back and compared field by field, because "a file exists" is not evidence that
 * the artifact is this run's. A mismatch throws; the caller fails the run on it.
 *
 * WHERE IT GOES. `file` is an exact target chosen by the caller (`--report=<path>`), so a run can
 * leave its full report in the evidence directory that run belongs to. Without it the report keeps
 * its dated name under `dir`, which is what every earlier run did.
 */
export async function persistReport(report, { file, dir = durableReportDir(), read = readFile, now = new Date() } = {}) {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const target = file ? path.resolve(file) : path.join(dir, `${stamp}-${report.runId}.json`);
  await writeJsonAtomic(target, report);
  let stored;
  try {
    stored = JSON.parse(await read(target, 'utf8'));
  } catch (error) {
    throw new Error(
      `the report was written to "${target}" but could not be read back (${error?.message ?? error})`,
      { cause: error },
    );
  }
  if (JSON.stringify(stored) !== JSON.stringify(report)) {
    throw new Error(`the report at "${target}" does not match this run`);
  }
  return target;
}

/** True when a durable marker was written by this tool. */
export function isDurableStateOwned(state) {
  return Boolean(
    state &&
      typeof state === 'object' &&
      state.tool === DRILL_TOOL_ID &&
      typeof state.runId === 'string' &&
      state.runId.length > 0 &&
      typeof state.phase === 'string' &&
      state.phase.length > 0,
  );
}

/**
 * Read the durable marker without deciding anything.
 *
 * `exists` is separate from `state` so an unreadable or foreign file is REPORTED and left alone,
 * rather than treated as absent (which would silently overwrite it) or as a fatal error.
 */
export async function readDurableState(file) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return { exists: false, state: null, error: null };
    return { exists: true, state: null, error: error?.message ?? String(error) };
  }
  try {
    return { exists: true, state: JSON.parse(text), error: null };
  } catch {
    return { exists: true, state: null, error: 'the file is not valid JSON' };
  }
}

/** Why a marker cannot be proved to be this drill's, in the operator's terms. */
function durableStateReason({ state, error } = {}) {
  if (error) return error;
  if (!state || typeof state !== 'object' || Array.isArray(state)) return 'it is not a JSON object';
  if (state.tool !== DRILL_TOOL_ID) {
    return typeof state.tool === 'string' && state.tool
      ? `it names tool "${state.tool.slice(0, 60)}"`
      : 'it names no tool';
  }
  if (typeof state.runId !== 'string' || state.runId.length === 0) return 'it records no run id';
  return 'it records no phase';
}

/**
 * Sort a durable marker into the three states the CLI reacts to.
 *
 * `owned` is the only kind the drill may rewrite or remove. `unowned` — another tool's file, invalid
 * JSON, or a file it could not read — is recoverable ONLY by the operator moving it aside: rewriting
 * it would destroy someone else's evidence, treating it as absent would silently do the same.
 * Keeping that decision here, rather than in each caller, is what stops a future flag from deleting
 * a marker it merely found.
 */
export function classifyDurableState(read) {
  if (!read?.exists) return { kind: 'absent', recoverable: false, reason: '' };
  if (isDurableStateOwned(read.state)) return { kind: 'owned', recoverable: true, reason: '' };
  return { kind: 'unowned', recoverable: false, reason: durableStateReason(read) };
}

/** Write the durable marker, refusing to overwrite a file this tool did not create. */
export async function writeDurableState(file, state) {
  const current = await readDurableState(file);
  if (current.exists && !isDurableStateOwned(current.state)) {
    throw new BackupSafetyError(
      `Refusing to overwrite "${file}": it is not this drill's durable state file ` +
        `(${durableStateReason(current)}). Move it aside yourself, or point DRILL_STATE_DIR elsewhere.`,
    );
  }
  // `tool` last: the marker's identity comes from this module, never from the caller.
  return writeJsonAtomic(file, { ...state, tool: DRILL_TOOL_ID, updatedAt: new Date().toISOString() });
}

/** Remove the durable marker, only when it is provably this tool's. */
export async function clearDurableState(file) {
  const current = await readDurableState(file);
  if (!current.exists) return false;
  if (!isDurableStateOwned(current.state)) {
    throw new BackupSafetyError(
      `Refusing to remove "${file}": it is not this drill's durable state file ` +
        `(${durableStateReason(current)}).`,
    );
  }
  await unlink(file);
  return true;
}

/**
 * The collections a scratch cleanup must remove: every non-system collection, sorted.
 *
 * `entries` is what `listCollections()` returns (`{ name }` documents). MongoDB's own `system.*`
 * bookkeeping holds no restored data and is left alone.
 */
export function scratchCollectionNames(entries) {
  return (entries ?? [])
    .map((entry) => entry?.name)
    .filter((name) => typeof name === 'string' && name.length > 0 && !isSystemCollection(name))
    .sort();
}

/**
 * Empty the scratch database by dropping each collection — never by dropping the database.
 *
 * WHY COLLECTIONS. The approved scratch user holds `readWrite` on `inventoryai_test_db` and nothing
 * else. `readWrite` permits `dropCollection` but not `dropDatabase`, and granting `dbAdmin` so that
 * one command works would hand the drill a role it does not need. Dropping every collection leaves
 * the database empty but present, which is the state a drill must start from: a leftover collection
 * the manifest does not list would otherwise fail the verification for the wrong reason.
 *
 * The caller keeps its host, URI and target guards; this function re-checks the two facts that decide
 * WHAT is dropped — the live connection must be the resolved target, and the target must be the one
 * disposable name. It lists the database again afterwards, so "nothing is left" is observed.
 */
export async function clearScratchDatabase({
  db,
  connectionName,
  databaseName = DRILL_TARGET_DATABASE,
} = {}) {
  if (String(databaseName ?? '').trim() !== DRILL_TARGET_DATABASE) {
    throw new BackupSafetyError(
      `Refusing to clear: the target must be exactly "${DRILL_TARGET_DATABASE}", got "${databaseName}".`,
    );
  }
  if (connectionName !== databaseName) {
    throw new BackupSafetyError(
      `Refusing to clear: the live connection is "${connectionName}" but "${databaseName}" was resolved.`,
    );
  }
  if (!db || typeof db.listCollections !== 'function' || typeof db.dropCollection !== 'function') {
    throw new BackupSafetyError('Refusing to clear: no database handle was supplied.');
  }

  const before = scratchCollectionNames(await (await db.listCollections({}, { nameOnly: true })).toArray());
  const dropped = [];
  for (const name of before) {
    try {
      await db.dropCollection(name);
      dropped.push(name);
    } catch (error) {
      // Another client may have removed it since the listing; that is the goal, not a failure.
      if (error?.code === 26 || error?.codeName === 'NamespaceNotFound') continue;
      throw new BackupSafetyError(
        `Refusing to continue: the scratch collection "${name}" could not be dropped ` +
          `(${error?.message ?? error}). The scratch database is not clean.`,
      );
    }
  }

  const remaining = scratchCollectionNames(await (await db.listCollections({}, { nameOnly: true })).toArray());
  if (remaining.length > 0) {
    throw new BackupSafetyError(
      `Refusing to continue: ${remaining.length} collection(s) remain in "${databaseName}" after the ` +
        `cleanup (${remaining.slice(0, 5).join(', ')}${remaining.length > 5 ? ', …' : ''}).`,
    );
  }
  return { dropped, collections: dropped.length };
}

/**
 * Overwrite a file's bytes, then unlink it.
 *
 * Best-effort only: a journaling filesystem, an SSD's wear levelling or copy-on-write can
 * retain an earlier block. It is still the strongest step available without whole-disk
 * encryption. A missing file is not an error (an interrupted run may have removed it).
 */
export async function secureRemoveFile(filePath, { chunkSize = 1024 * 1024 } = {}) {
  let handle;
  try {
    // OPEN FIRST, THEN ASK THE HANDLE WHAT IT IS. Checking the path and opening it afterwards
    // leaves a window in which the path is replaced — the overwrite would then land on the
    // replacement, not on the file that was checked. `O_NOFOLLOW` keeps a symlink from being
    // followed at open time and `fstat` describes the object actually opened, so the check and
    // the write are about one object. A directory or a link answers false rather than throwing:
    // the directory walk removes links with the tree, and a non-file is nothing to shred.
    handle = await open(filePath, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0));
    const info = await handle.stat();
    if (!info.isFile()) return false;
    const zeros = Buffer.alloc(Math.min(chunkSize, Math.max(info.size, 1)));
    let position = 0;
    while (position < info.size) {
      const length = Math.min(zeros.length, info.size - position);
      await handle.write(zeros, 0, length, position);
      position += length;
    }
    await handle.sync();
  } catch (error) {
    // ENOENT: an interrupted run already removed it. ELOOP: the path is a link. EISDIR/EPERM:
    // the path is a directory, which this function never shreds. Anything else is a real fault.
    if (['ENOENT', 'ELOOP', 'EISDIR', 'EPERM'].includes(error?.code)) return false;
    throw error;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
  await unlink(filePath);
  return true;
}

/**
 * Remove one drill-owned directory: overwrite every regular file, then remove the tree.
 *
 * Ownership is read from the marker FILE, not from a caller-supplied object: that is the
 * only evidence that survives a crash and the only thing a mistaken path cannot fabricate.
 * A directory whose marker is missing, unreadable or foreign is refused.
 */
export async function secureRemoveOwnedTree(dir) {
  const name = path.basename(path.resolve(dir));
  let state = null;
  try {
    state = JSON.parse(await readFile(path.join(dir, DRILL_STATE_FILE), 'utf8'));
  } catch {
    // No readable marker: `state` stays null and ownership cannot be proved.
  }
  if (!isDrillOwnedDirectory({ name, state })) {
    throw new BackupSafetyError(
      `Refusing to remove "${dir}": it does not carry this drill's ownership marker.`,
    );
  }
  const walk = async (current) => {
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const target = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(target);
      else if (entry.isFile()) await secureRemoveFile(target);
    }
  };
  await walk(dir);
  await rm(dir, { recursive: true, force: true });
}

export default {
  DRILL_TOOL_ID,
  DRILL_STATE_FILE,
  DRILL_DURABLE_STATE_FILE,
  DRILL_DIR_PREFIX,
  DRILL_TARGET_DATABASE,
  DRILL_ARCHIVE_DATABASE,
  DRILL_MAX_AGE_HOURS,
  INTERRUPTED_RESTORE_PHASES,
  PRE_RESTORE_PHASES,
  needsScratchCleanup,
  parseArchiveName,
  selectNewestArchive,
  configuredMaxAgeHours,
  assertArchiveAge,
  assertArchiveFresh,
  parseSidecar,
  hostFromUri,
  parseHostList,
  assertDrillHost,
  assertDrillTarget,
  sameOptionValue,
  compareRestoredToManifest,
  measureCollection,
  isDrillOwnedDirectory,
  classifyRemnants,
  looksInterrupted,
  writeDrillState,
  durableStatePath,
  durableReportDir,
  persistReport,
  isDurableStateOwned,
  classifyDurableState,
  readDurableState,
  writeDurableState,
  clearDurableState,
  scratchCollectionNames,
  clearScratchDatabase,
  secureRemoveFile,
  secureRemoveOwnedTree,
};
