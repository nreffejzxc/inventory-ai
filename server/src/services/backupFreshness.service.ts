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
 * runner sets only after re-downloading the archive from the destination and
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

/**
 * The fewest scheduled deliveries in the trailing window that still means
 * "the schedule is working".
 *
 * WHY ONE AND NOT FOUR. The cron asks for four deliveries a day, but GitHub's scheduler is
 * best-effort and this repository actually receives one to two: nine days of history showed 11
 * scheduled runs (about 1.2/day) with gaps of 10-28 h. A floor of four therefore described a
 * guarantee nobody makes, and answered 503 permanently — an alarm an operator learns to ignore,
 * which is worse than no alarm. A floor of one still distinguishes "the schedule stopped" from
 * "the schedule delivered fewer than requested", and the archive's own freshness (30 h) remains
 * the check on whether a restorable copy exists. Raise it through
 * `BACKUP_SCHEDULED_RUNS_REQUIRED_24H` if the trigger becomes reliable.
 */
export const DEFAULT_SCHEDULED_RUNS_REQUIRED_24H = 1;

/**
 * The trailing window the cadence is counted over.
 *
 * SIX HOURS MORE THAN A DAY, ON PURPOSE. The cron asks for four deliveries every 24 hours, but
 * GitHub's scheduler is best-effort: measured gaps for this workflow run 10-28.3 hours. A
 * 24-hour window therefore reports "missed" during ordinary operation and the alarm becomes
 * noise. 36 hours covers the worst observed delay with margin while still detecting a schedule
 * that has actually stopped (no delivery in a day and a half).
 */
export const SCHEDULED_CADENCE_WINDOW_HOURS = 36;

export type ScheduledCadence = {
  windowHours: number;
  required: number;
  scheduledRuns: number;
  missed: boolean;
};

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
  /** SCHEDULED runs that landed in the trailing window, and the floor they are judged against. */
  scheduledRunsLast24h: number;
  scheduledRunsRequired24h: number;
  /** True when fewer than the floor landed; the route answers 503 so the alarm fires. */
  missedScheduledRuns: boolean;
  /** A sentence naming the shortfall, or null when the cadence is healthy. */
  scheduledCadenceDetail: string | null;
};

function positiveHours(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function positiveInteger(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * How many scheduled executions landed in the trailing window.
 *
 * Only `trigger: 'SCHEDULED'` rows count: a manual recovery run proves the pipeline works but
 * says nothing about the schedule, and counting it would hide a schedule that stopped landing.
 * A run is placed by its completion time (or its start when it never finished), because that
 * is when its archive became available to a restore.
 */
/** The fields the cadence needs; a console row may leave the trigger unset. */
export type CadenceRun = {
  trigger?: string | null;
  startedAt: string;
  finishedAt?: string | null;
};

export function scheduledCadence(
  runs: CadenceRun[],
  now: Date = new Date(),
  required = positiveInteger(process.env.BACKUP_SCHEDULED_RUNS_REQUIRED_24H, DEFAULT_SCHEDULED_RUNS_REQUIRED_24H),
): ScheduledCadence {
  const windowStart = now.getTime() - SCHEDULED_CADENCE_WINDOW_HOURS * 3_600_000;
  const scheduledRuns = (runs ?? []).filter((run) => {
    if (run.trigger !== 'SCHEDULED') return false;
    const at = Date.parse(run.finishedAt ?? run.startedAt);
    return Number.isFinite(at) && at >= windowStart && at <= now.getTime();
  }).length;
  return {
    windowHours: SCHEDULED_CADENCE_WINDOW_HOURS,
    required,
    scheduledRuns,
    missed: scheduledRuns < required,
  };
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
    scheduledRunsLast24h: 0,
    scheduledRunsRequired24h: DEFAULT_SCHEDULED_RUNS_REQUIRED_24H,
    missedScheduledRuns: false,
    scheduledCadenceDetail: null,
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
      // With no readable history the cadence cannot be counted; the detail says that rather
      // than claiming a healthy number that was never observed.
      scheduledRunsLast24h: 0,
      // The configured floor still applies: an unreadable history must not also misreport
      // the threshold an operator set.
      scheduledRunsRequired24h: positiveInteger(
        process.env.BACKUP_SCHEDULED_RUNS_REQUIRED_24H,
        DEFAULT_SCHEDULED_RUNS_REQUIRED_24H,
      ),
      missedScheduledRuns: true,
      scheduledCadenceDetail:
        'the backup run history could not be read, so the scheduled cadence cannot be counted',
    };
  }

  const latest = runs[0] ?? null;
  const verified = runs.find(isVerified) ?? null;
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

  const cadence = scheduledCadence(runs, now);
  const cadenceFields = {
    scheduledRunsLast24h: cadence.scheduledRuns,
    scheduledRunsRequired24h: cadence.required,
    missedScheduledRuns: cadence.missed,
    scheduledCadenceDetail: cadence.missed
      ? `${cadence.scheduledRuns} of ${cadence.required} scheduled runs landed in the last ` +
        `${cadence.windowHours} hours; the alarm requires ${cadence.required} scheduled run${cadence.required === 1 ? '' : 's'} in that window.`
      : null,
  };

  if (!verified) {
    return {
      ...empty,
      ...outcome,
      lastAlertError,
      alertingHealthy,
      ...scheduled,
      ...cadenceFields,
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
    ...cadenceFields,
  };
}

export default {
  DEFAULT_BACKUP_MAX_AGE_HOURS,
  DEFAULT_SCHEDULED_RUNS_REQUIRED_24H,
  readBackupFreshness,
  scheduledCadence,
};
