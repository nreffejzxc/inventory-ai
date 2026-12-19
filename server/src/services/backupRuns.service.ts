/**
 * Durable backup-run history.
 *
 * The runner (`server/scripts/backup-daily.mjs`) writes here at the start and at
 * the end of every execution; the platform console reads here. The writes are
 * deliberately idempotent on `runId`, so a retry, a second write or a crash
 * followed by a restore of the same execution cannot create a duplicate row.
 *
 * NOTHING HERE MAY BREAK A BACKUP. Both writers are called from a process whose
 * job is to produce an archive; if MongoDB is unreachable the archive still
 * gets made and the caller logs the gap. The console then falls back to the
 * scheduler log, and says so.
 */

import BackupRun from '../models/backupRun.model.ts';
import { normaliseProvenance, type BackupRunProvenance } from './backupProvenance.service.ts';

/** A `RUNNING` row older than this is treated as interrupted, not in progress. */
export const BACKUP_RUN_INTERRUPTED_AFTER_MS = 2 * 60 * 60 * 1000;

/**
 * How long a failure-alert claim is honoured before another delivery may retry.
 * A process that dies between claiming and sending must not silence the alert
 * for that run forever.
 */
export const BACKUP_ALERT_CLAIM_TTL_MS = 10 * 60 * 1000;

export type BackupAlertKind = 'FAILED' | 'INTERRUPTED' | 'CADENCE';

export type BackupRunAlert = {
  kind: BackupAlertKind | null;
  sentAt: string | null;
  error: string | null;
};

export type BackupRunTrigger = 'SCHEDULED' | 'DISPATCHED' | 'MANUAL' | 'CONSOLE' | 'UNKNOWN';
export type BackupRunOffsite = 'verified' | 'copied' | 'present' | 'missing' | 'unknown';

/**
 * One offsite destination's outcome in a run.
 *
 * `offsite` on the run is the aggregate; this is the per-provider answer that the
 * aggregate cannot carry. `name` is the rclone remote's name, `remote` the remote
 * path, and `detail` the failure text — never a credential.
 */
export type BackupRunDestination = {
  name: string;
  remote: string | null;
  status: 'verified' | 'failed';
  detail: string | null;
};

export type BackupRunDeletion = {
  name: string;
  status: 'deleted' | 'failed';
  detail: string | null;
};

/**
 * The age-based cleanup's recorded result.
 *
 * `expired` is what the policy identified for removal; `deleted` is what the object store
 * confirmed; `failed` carries the provider's own message for everything it refused. A
 * console must never present the first as the third.
 */
export type BackupRetentionSummary = {
  maxAgeDays: number;
  remote: string | null;
  archivesBefore: number | null;
  archivesAfter: number | null;
  expired: string[];
  deleted: string[];
  failed: { name: string; detail: string | null }[];
  executedAt: string | null;
};

export type BackupRunRecord = {
  runId: string;
  trigger: BackupRunTrigger;
  startedAt: string;
  finishedAt: string | null;
  outcome: 'SUCCESS' | 'FAILED' | 'RUNNING' | 'INTERRUPTED' | 'UNKNOWN';
  archive: string | null;
  sha256: string | null;
  sizeBytes: number | null;
  offsite: BackupRunOffsite;
  destinations: BackupRunDestination[];
  pruned: string[];
  deletions: BackupRunDeletion[];
  retention: BackupRetentionSummary | null;
  detail: string | null;
  /** What the runtime said about who started this run; `null` when it said nothing. */
  provenance: BackupRunProvenance | null;
  alert: BackupRunAlert;
};

export type StartRunInput = {
  runId: string;
  trigger: BackupRunTrigger;
  startedAt?: Date;
  archiveDir?: string | null;
  copyDir?: string | null;
  host?: string | null;
  provenance?: BackupRunProvenance | null;
};

export type FinishRunInput = {
  runId: string;
  outcome: 'SUCCESS' | 'FAILED';
  finishedAt?: Date;
  archive?: string | null;
  sha256?: string | null;
  sizeBytes?: number | null;
  offsite?: BackupRunOffsite;
  destinations?: BackupRunDestination[];
  pruned?: string[];
  deletions?: BackupRunDeletion[];
  retention?: BackupRetentionSummary | null;
  detail?: string | null;
};

/**
 * Stored destination entries, filtered to what the schema accepts.
 *
 * A row written by an older runner has no `destinations`, and a hand-edited one
 * could hold anything; both must read as an empty list rather than throwing in the
 * console or the health probe. An unrecognised status is recorded as 'failed',
 * because calling it verified is the one error that matters here.
 */
function normaliseDestinations(value: unknown): BackupRunDestination[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, 8)
    .map((entry): BackupRunDestination | null => {
      if (!entry || typeof entry !== 'object') return null;
      const raw = entry as { name?: unknown; remote?: unknown; status?: unknown; detail?: unknown };
      const name = clip(raw.name, 40);
      if (!name) return null;
      return {
        name,
        remote: clip(raw.remote, 200),
        status: raw.status === 'verified' ? 'verified' : 'failed',
        detail: clip(raw.detail, 300),
      };
    })
    .filter((entry): entry is BackupRunDestination => entry !== null);
}

function normaliseDeletions(value: unknown): BackupRunDeletion[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, 100)
    .map((entry): BackupRunDeletion | null => {
      if (!entry || typeof entry !== 'object') return null;
      const raw = entry as { name?: unknown; status?: unknown; detail?: unknown };
      const name = clip(raw.name, 200);
      if (!name) return null;
      // Anything that is not an explicit confirmation is reported as failed, because
      // claiming a deletion the provider did not confirm is the one error that matters.
      return {
        name,
        status: raw.status === 'deleted' ? 'deleted' : 'failed',
        detail: clip(raw.detail, 300),
      };
    })
    .filter((entry): entry is BackupRunDeletion => entry !== null);
}

function stringList(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((name): name is string => typeof name === 'string').map((name) => name.slice(0, 200)).slice(0, max);
}

/** The age policy's recorded result, filtered to what the schema accepts. Exported for the
 * DB-free regression test: a stored cleanup time must survive both shapes the callers send. */
export function normaliseRetention(value: unknown): BackupRetentionSummary | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const maxAgeDays = Number(raw.maxAgeDays);
  if (!Number.isFinite(maxAgeDays) || maxAgeDays <= 0) return null;
  const before = Number(raw.archivesBefore);
  const after = Number(raw.archivesAfter);
  return {
    maxAgeDays,
    remote: clip(raw.remote, 200),
    archivesBefore: Number.isFinite(before) && before >= 0 ? Math.trunc(before) : null,
    archivesAfter: Number.isFinite(after) && after >= 0 ? Math.trunc(after) : null,
    expired: stringList(raw.expired, 100),
    deleted: stringList(raw.deleted, 100),
    failed: Array.isArray(raw.failed)
      ? raw.failed
          .slice(0, 100)
          .map((entry) => {
            if (!entry || typeof entry !== 'object') return null;
            const item = entry as { name?: unknown; detail?: unknown };
            const name = clip(item.name, 200);
            return name ? { name, detail: clip(item.detail, 300) } : null;
          })
          .filter((entry): entry is { name: string; detail: string | null } => entry !== null)
      : [],
    executedAt: iso(raw.executedAt),
  };
}

function clip(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

/**
 * One timestamp as an ISO string, or null.
 *
 * BOTH SHAPES ARE REAL HERE. A row read back from Mongoose carries `Date` objects, while the backup
 * runner hands `finishBackupRunRecord` the object `summarizeRetention` returns, whose `executedAt`
 * is already an ISO string (`scripts/backup/cloudSync.mjs`). Accepting only the first silently
 * dropped a valid cleanup time to null, so the console printed "Executed: —" beside correct counts.
 */
function iso(value: unknown): string | null {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    // ONLY AN ISO-8601 DATE-TIME IS A TIMESTAMP. The engine happily parses `'2026'`, `'0'` and
    // `'12/14/2026'` into instants, which would turn a stray year or a digit into a fabricated
    // cleanup time; the one producer here is `toISOString()`, so nothing legitimate is lost.
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(trimmed)) return null;
    const at = new Date(trimmed);
    return Number.isFinite(at.getTime()) ? at.toISOString() : null;
  }
  return null;
}

/** Open the row for one execution. Upsert: a repeated call cannot duplicate it. */
export async function startBackupRunRecord(input: StartRunInput): Promise<void> {
  const runId = String(input.runId ?? '').trim();
  if (!runId) throw new Error('a backup run id is required');
  const startedAt = input.startedAt instanceof Date ? input.startedAt : new Date();
  await BackupRun.updateOne(
    { runId },
    {
      $setOnInsert: {
        runId,
        trigger: input.trigger,
        startedAt,
        finishedAt: null,
        outcome: 'RUNNING',
        archive: null,
        sha256: null,
        sizeBytes: null,
        offsite: 'unknown',
        pruned: [],
        deletions: [],
        retention: null,
        archiveDir: clip(input.archiveDir, 500),
        copyDir: clip(input.copyDir, 500),
        host: clip(input.host, 120),
        provenance: normaliseProvenance(input.provenance),
        detail: null,
      },
    },
    { upsert: true },
  ).exec();
}

/** Close the row. Only the fields actually known are written. */
export async function finishBackupRunRecord(input: FinishRunInput): Promise<void> {
  const runId = String(input.runId ?? '').trim();
  if (!runId) throw new Error('a backup run id is required');
  const finishedAt = input.finishedAt instanceof Date ? input.finishedAt : new Date();
  const set: Record<string, unknown> = {
    outcome: input.outcome,
    finishedAt,
    detail: clip(input.detail, 1_000),
  };
  if (input.archive !== undefined) set.archive = clip(input.archive, 200);
  if (input.sha256 !== undefined) {
    const digest = typeof input.sha256 === 'string' ? input.sha256.trim().toLowerCase() : '';
    set.sha256 = /^[0-9a-f]{64}$/.test(digest) ? digest : null;
  }
  if (input.sizeBytes !== undefined) {
    set.sizeBytes =
      typeof input.sizeBytes === 'number' && Number.isFinite(input.sizeBytes) && input.sizeBytes >= 0
        ? Math.trunc(input.sizeBytes)
        : null;
  }
  if (input.offsite !== undefined) set.offsite = input.offsite;
  if (input.destinations !== undefined) set.destinations = normaliseDestinations(input.destinations);
  if (input.pruned !== undefined) {
    set.pruned = Array.isArray(input.pruned)
      ? input.pruned.filter((name) => typeof name === 'string').map((name) => name.slice(0, 200)).slice(0, 50)
      : [];
  }
  if (input.deletions !== undefined) set.deletions = normaliseDeletions(input.deletions);
  if (input.retention !== undefined) set.retention = normaliseRetention(input.retention);
  await BackupRun.updateOne({ runId }, { $set: set }, { upsert: false }).exec();
}

/** The stored fields this module reads, before they are normalised. */
type BackupRunRow = {
  runId?: unknown;
  trigger?: unknown;
  startedAt?: unknown;
  finishedAt?: unknown;
  outcome?: unknown;
  archive?: unknown;
  sha256?: unknown;
  sizeBytes?: unknown;
  offsite?: unknown;
  destinations?: unknown;
  pruned?: unknown;
  deletions?: unknown;
  retention?: unknown;
  detail?: unknown;
  provenance?: unknown;
  alert?: { kind?: unknown; sentAt?: unknown; error?: unknown } | null;
};

/** One stored row, in the shape the console and the alerts both read. */
function toRecord(row: BackupRunRow, now: number): BackupRunRecord {
  const startedAt = iso(row.startedAt) ?? new Date(0).toISOString();
  const finishedAt = iso(row.finishedAt);
  let outcome = row.outcome as BackupRunRecord['outcome'];
  if (outcome === 'RUNNING' && now - Date.parse(startedAt) > BACKUP_RUN_INTERRUPTED_AFTER_MS) {
    outcome = 'INTERRUPTED';
  }
  const rawAlert = row.alert && typeof row.alert === 'object' ? row.alert : {};
  const alertKind =
    rawAlert.kind === 'FAILED' || rawAlert.kind === 'INTERRUPTED' || rawAlert.kind === 'CADENCE'
      ? rawAlert.kind
      : null;
  return {
    runId: String(row.runId ?? ''),
    trigger: (row.trigger as BackupRunTrigger) ?? 'UNKNOWN',
    startedAt,
    finishedAt,
    outcome,
    archive: typeof row.archive === 'string' ? row.archive : null,
    sha256: typeof row.sha256 === 'string' ? row.sha256 : null,
    sizeBytes: typeof row.sizeBytes === 'number' ? row.sizeBytes : null,
    offsite: (row.offsite as BackupRunOffsite) ?? 'unknown',
    destinations: normaliseDestinations(row.destinations),
    pruned: Array.isArray(row.pruned) ? row.pruned.filter((n): n is string => typeof n === 'string') : [],
    deletions: normaliseDeletions(row.deletions),
    retention: normaliseRetention(row.retention),
    detail: typeof row.detail === 'string' ? row.detail : null,
    provenance: normaliseProvenance(row.provenance),
    alert: {
      kind: alertKind,
      sentAt: iso(rawAlert.sentAt),
      error: typeof rawAlert.error === 'string' ? rawAlert.error : null,
    },
  };
}

/**
 * The newest executions, durable, newest first.
 *
 * A `RUNNING` row older than the interruption window is reported as
 * `INTERRUPTED`: the archive process is gone, so "still running" would be a lie.
 */
export async function listBackupRunRecords(limit = 25): Promise<BackupRunRecord[]> {
  const bounded = Math.min(200, Math.max(1, Math.trunc(limit)));
  const rows = await BackupRun.find({})
    .sort({ startedAt: -1, _id: -1 })
    .limit(bounded)
    .lean()
    .exec();

  const now = Date.now();
  return rows.map((row) => toRecord(row as BackupRunRow, now));
}

/** One run by id, for the alert body. Null when the row does not exist. */
export async function getBackupRunRecord(
  runId: string,
  now: Date = new Date(),
): Promise<BackupRunRecord | null> {
  const id = String(runId ?? '').trim();
  if (!id) return null;
  const row = await BackupRun.findOne({ runId: id }).lean().exec();
  return row ? toRecord(row as BackupRunRow, now.getTime()) : null;
}

/**
 * Runs that are still `RUNNING` after the interruption window — the executions
 * that will never write their own result, and whose failure nobody has seen.
 */
export async function listInterruptedBackupRuns(
  limit = 5,
  now: Date = new Date(),
): Promise<BackupRunRecord[]> {
  const bounded = Math.min(25, Math.max(1, Math.trunc(limit)));
  const rows = await BackupRun.find({
    outcome: 'RUNNING',
    startedAt: { $lt: new Date(now.getTime() - BACKUP_RUN_INTERRUPTED_AFTER_MS) },
  })
    .sort({ startedAt: 1, _id: 1 })
    .limit(bounded)
    .lean()
    .exec();
  return rows.map((row) => toRecord(row as BackupRunRow, now.getTime()));
}

/**
 * Take the one claim that allows an alert for this run.
 *
 * The filter is the deduplication: a run whose `sentAt` is set can never be
 * claimed again, and a live claim held by another delivery blocks this one until
 * it either succeeds or expires.
 */
export async function claimBackupAlert(
  runId: string,
  kind: BackupAlertKind,
  now: Date = new Date(),
): Promise<boolean> {
  const id = String(runId ?? '').trim();
  if (!id) return false;
  const expired = new Date(now.getTime() - BACKUP_ALERT_CLAIM_TTL_MS);
  const row = await BackupRun.findOneAndUpdate(
    {
      runId: id,
      $and: [
        { $or: [{ 'alert.sentAt': { $exists: false } }, { 'alert.sentAt': null }] },
        {
          $or: [
            { 'alert.claimedAt': { $exists: false } },
            { 'alert.claimedAt': null },
            { 'alert.claimedAt': { $lt: expired } },
          ],
        },
      ],
    },
    { $set: { 'alert.kind': kind, 'alert.claimedAt': now }, $unset: { 'alert.error': '' } },
    { returnDocument: 'before' },
  )
    .lean()
    .exec();
  return Boolean(row);
}

/**
 * Close the claim: `error === null` marks the alert as sent (and final), any
 * other value records the delivery failure and releases the claim so a later run
 * can retry it.
 */
export async function finishBackupAlert(
  runId: string,
  error: string | null,
  now: Date = new Date(),
): Promise<void> {
  const id = String(runId ?? '').trim();
  if (!id) return;
  if (error === null) {
    await BackupRun.updateOne(
      { runId: id },
      { $set: { 'alert.sentAt': now, 'alert.error': null } },
    ).exec();
    return;
  }
  await BackupRun.updateOne(
    { runId: id },
    { $set: { 'alert.error': clip(error, 300) }, $unset: { 'alert.claimedAt': '' } },
  ).exec();
}

/**
 * Record that an alert could not even be ATTEMPTED, because the host is not configured.
 *
 * WHY. `not-configured` used to return before the row was read or touched, so a host with no
 * recipient, no mail provider or no relay key answered 200 from `/api/health/backup` while
 * nothing could ever be mailed. A provider rejection was visible; a missing configuration was
 * not, which is the worse of the two — it never clears by itself and nobody is told.
 *
 * The reason goes into the same `alert.error` a rejected delivery uses, so the monitor sees
 * both the same way. A run whose alert already went out is never marked: the `sentAt` filter
 * keeps a later misconfiguration from un-delivering an alert that did reach the operator.
 */
export async function recordUndeliveredBackupAlert(runId: string, detail: string): Promise<boolean> {
  const id = String(runId ?? '').trim();
  if (!id) return false;
  const row = await BackupRun.findOneAndUpdate(
    {
      runId: id,
      $or: [{ 'alert.sentAt': { $exists: false } }, { 'alert.sentAt': null }],
    },
    { $set: { 'alert.error': clip(String(detail), 300) } },
    { returnDocument: 'after' },
  )
    .lean()
    .exec();
  return Boolean(row);
}

export default {
  BACKUP_ALERT_CLAIM_TTL_MS,
  BACKUP_RUN_INTERRUPTED_AFTER_MS,
  claimBackupAlert,
  finishBackupAlert,
  finishBackupRunRecord,
  getBackupRunRecord,
  listBackupRunRecords,
  listInterruptedBackupRuns,
  startBackupRunRecord,
};
