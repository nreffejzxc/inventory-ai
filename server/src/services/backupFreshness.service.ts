/**
 * Is there a verified offsite backup recent enough to restore from?
 *
 * WHY THIS IS A SERVER-SIDE READ. The scheduled backup now runs on GitHub's
 * runners, not on the owner's laptop and not on this API host. Nothing local can
 * answer "did last night's backup land", so the only durable evidence is the
 * `backup_runs` collection the runner writes. This module turns that history
 * into one fresh/stale verdict an uptime monitor can poll.
 *
 * WHAT COUNTS AS A BACKUP. A SUCCESS row is not enough. The row must also carry
 * the archive name and its SHA-256 and record `offsite: 'verified'`, which the
 * runner sets only after re-downloading the archive from Google Drive and
 * matching the digest. A run that encrypted and uploaded but could not prove the
 * bytes therefore never satisfies the monitor.
 *
 * WHAT IT PUBLISHES. The verdict, when the newest verified archive was made, its
 * age, the threshold and its name. Nothing else: no tenant, no connection
 * string, no credentials, no passphrase — the same exposure class as
 * `/api/health/integrity`.
 *
 * FAIL-CLOSED. A database that cannot be read, or no matching run at all, is
 * `fresh: false`, because a monitor must be able to treat this as an incident
 * without parsing a reason.
 */
import { listBackupRunRecords, type BackupRunRecord } from './backupRuns.service.ts';
import { attestScheduledRun } from './backupProvenance.service.ts';

/** One missed daily run plus slack: the schedule is daily, the alarm is not. */
export const DEFAULT_BACKUP_MAX_AGE_HOURS = 30;

export type BackupFreshnessView = {
  state: 'fresh' | 'stale' | 'missing' | 'unreadable';
  fresh: boolean;
  lastVerifiedAt: string | null;
  ageHours: number | null;
  maxAgeHours: number;
  archive: string | null;
  sha256: string | null;
  lastOutcome: string | null;
  lastOutcomeAt: string | null;
  detail: string | null;
  /**
   * Why the newest failure alert never reached the operator, if it did not: the run row
   * always kept it (`alert.error`), but only whoever opened the history could see it.
   */
  lastAlertError: string | null;
  /**
   * Whether the alert channel can be believed: false while the most recent rejected alert is
   * still the newest word on delivery. A broken channel is an incident, not a detail — the
   * route stops answering 200 while this is false, so a monitor sees it without parsing.
   */
  alertingHealthy: boolean;
  /**
   * Whether the newest run that CLAIMS a scheduled execution can be proved to have come
   * from the GitHub schedule. Separate from `fresh` on purpose: `fresh` answers "is there a
   * restorable recent archive", which a legitimate manual recovery run satisfies, while this
   * answers "did the automated pipeline do it".
   */
  scheduledAttested: boolean;
  attestationReason: string | null;
  attestedAt: string | null;
  scheduledRunId: string | null;
};

function positiveHours(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function isVerified(record: BackupRunRecord): boolean {
  return (
    record.outcome === 'SUCCESS' &&
    record.offsite === 'verified' &&
    typeof record.archive === 'string' &&
    /^[0-9a-f]{64}$/.test(record.sha256 ?? '') &&
    typeof record.finishedAt === 'string'
  );
}

export type ReadBackupFreshnessOptions = {
  maxAgeHours?: number;
  now?: Date;
  listRuns?: (limit: number) => Promise<BackupRunRecord[]>;
};

export async function readBackupFreshness({
  maxAgeHours = positiveHours(process.env.BACKUP_MAX_AGE_HOURS, DEFAULT_BACKUP_MAX_AGE_HOURS),
  now = new Date(),
  listRuns = listBackupRunRecords,
}: ReadBackupFreshnessOptions = {}): Promise<BackupFreshnessView> {
  const threshold = positiveHours(maxAgeHours, DEFAULT_BACKUP_MAX_AGE_HOURS);
  const empty = {
    lastVerifiedAt: null,
    ageHours: null,
    maxAgeHours: threshold,
    archive: null,
    sha256: null,
    lastOutcome: null,
    lastOutcomeAt: null,
    detail: null,
    lastAlertError: null,
    alertingHealthy: true,
    scheduledAttested: false,
    attestationReason: null,
    attestedAt: null,
    scheduledRunId: null,
  };

  let runs: BackupRunRecord[];
  try {
    runs = await listRuns(20);
  } catch (error) {
    return {
      ...empty,
      state: 'unreadable',
      fresh: false,
      detail: `the backup run history could not be read (${(error as Error).message})`.slice(0, 300),
    };
  }

  const latest = runs[0] ?? null;
  const verified = runs.find(isVerified) ?? null;
  const outcome = {
    lastOutcome: latest ? latest.outcome : null,
    lastOutcomeAt: latest ? (latest.finishedAt ?? latest.startedAt) : null,
    detail: latest ? latest.detail : null,
  };

  // The newest delivery failure, not the newest run's: a later run that reported fine does
  // not mean the earlier one was. The writer already clips `alert.error` to 300 characters.
  const lastAlertError = runs.find((run) => run.alert.error)?.alert.error?.slice(0, 300) ?? null;
  // THE ALERT CHANNEL IS PART OF THE BACKUP'S HONESTY. While a rejected alert is the newest
  // word on delivery, "fresh" only says the archive exists — not that anyone would be told
  // when the next one does not. The route turns this into a 503 so the monitor escalates.
  const alertingHealthy = lastAlertError === null;

  // The scheduled claim is judged on the NEWEST run that makes it, not on the newest run
  // overall: a manual recovery backup must not silence the question of whether the schedule
  // is working, and a fresh manual run must not make an unattested claim look proved.
  const scheduledClaim = runs.find((run) => run.trigger === 'SCHEDULED') ?? null;
  const attestation = scheduledClaim
    ? attestScheduledRun(scheduledClaim)
    : { attested: false, reason: 'no run has claimed a scheduled execution' };
  const scheduled = {
    scheduledAttested: attestation.attested,
    attestationReason: attestation.reason,
    attestedAt: scheduledClaim ? (scheduledClaim.finishedAt ?? scheduledClaim.startedAt) : null,
    scheduledRunId: scheduledClaim ? scheduledClaim.runId : null,
  };

  if (!verified) {
    return {
      ...empty,
      ...outcome,
      lastAlertError,
      alertingHealthy,
      ...scheduled,
      state: 'missing',
      fresh: false,
      detail: latest
        ? `no run has recorded a verified offsite archive yet; the newest run is ${latest.outcome}.`
        : 'no backup run has been recorded yet.',
    };
  }

  const verifiedAt = Date.parse(verified.finishedAt as string);
  const ageHours = Number.isFinite(verifiedAt)
    ? Math.max(0, (now.getTime() - verifiedAt) / 3_600_000)
    : null;
  const fresh = ageHours !== null && ageHours <= threshold;

  return {
    state: fresh ? 'fresh' : 'stale',
    fresh,
    // A stored timestamp that does not parse is not a date this can publish; the
    // verdict above already failed closed, so the field is null rather than a
    // thrown RangeError from `toISOString()`.
    lastVerifiedAt: ageHours === null ? null : new Date(verifiedAt).toISOString(),
    ageHours: ageHours === null ? null : Math.round(ageHours * 10) / 10,
    maxAgeHours: threshold,
    archive: verified.archive,
    sha256: verified.sha256,
    ...outcome,
    lastAlertError,
    alertingHealthy,
    ...scheduled,
  };
}

export default { DEFAULT_BACKUP_MAX_AGE_HOURS, readBackupFreshness };
