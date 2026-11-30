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
 * runner sets only after re-downloading the archive from the configured offsite
 * destination (Cloudflare R2, the only one since 2026-11-30) and matching the digest. A run that encrypted and uploaded but could not prove the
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

/**
 * THREE SIX-HOUR PERIODS, NOT "ONE MISSED DAILY RUN".
 *
 * The schedule runs every six hours (00:05, 06:05, 12:05, 18:05 UTC). GitHub delivers those
 * cron triggers 9.5–12 h late but with a stable offset, so consecutive archives stay about
 * six hours apart and a jittered gap can reach roughly nine. An 18-hour threshold therefore
 * tolerates one dropped delivery — and the lateness — while a runner that stops altogether
 * alarms after two consecutive misses, still inside a day.
 *
 * 30 was the value for a daily schedule (one missed run plus slack). At four runs a day it
 * would tolerate four consecutive missed deliveries and keep answering 200 while no new
 * backup had arrived for more than a day: exactly the "healthy while backups stopped"
 * failure this probe exists to catch. The threshold is not lowered to 12 because that would
 * page on the documented scheduler delay alone.
 */
export const DEFAULT_BACKUP_MAX_AGE_HOURS = 18;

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
  /**
   * The newest run of any kind failed. `fresh` keeps its own meaning — the newest
   * RESTORABLE archive — so the failure travels beside it: a run that failed while an
   * older good archive is still inside the threshold is an incident, not a healthy
   * verdict, and the route answers 503 on this field alone.
   */
  lastRunFailed: boolean;
  detail: string | null;
  /**
   * Why the newest failure alert never reached the operator, if it did not: the run row
   * always kept it (`alert.error`), but only whoever opened the history could see it.
   */
  lastAlertError: string | null;
  /** Nothing rejected is still owed to the operator: false makes the route answer 503. */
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
    lastRunFailed: false,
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
  // THE NEWEST RUN DECIDES WHETHER THE PIPELINE WORKED, SEPARATELY FROM THE ARCHIVE.
  // INTERRUPTED is a failure too: the row is still `RUNNING` past the window because the
  // process that would have written the result is gone.
  const lastRunFailed =
    latest !== null && (latest.outcome === 'FAILED' || latest.outcome === 'INTERRUPTED');
  const outcome = {
    lastOutcome: latest ? latest.outcome : null,
    lastOutcomeAt: latest ? (latest.finishedAt ?? latest.startedAt) : null,
    detail: latest ? latest.detail : null,
  };

  // THE NEWEST RUN THAT NEEDED AN ALERT DECIDES. Keying on any rejected row kept an old 401
  // published for days, even after a later failure's alert went out; keying on the newest run
  // would hide a lost alert behind the next success. So: the newest non-SUCCESS run, and only
  // its own alert error. A repaired channel clears the moment a later failure is reported.
  // The writer already clips the stored value to 300 characters.
  const newestFailure = runs.find((run) => run.outcome !== 'SUCCESS') ?? null;
  const lastAlertError = newestFailure?.alert.error?.slice(0, 300) ?? null;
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
      lastRunFailed,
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
    lastRunFailed,
    ...scheduled,
  };
}

export default { DEFAULT_BACKUP_MAX_AGE_HOURS, readBackupFreshness };
