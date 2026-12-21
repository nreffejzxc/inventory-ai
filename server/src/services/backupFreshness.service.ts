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
import { attestDispatchedRun, attestScheduledRun } from './backupProvenance.service.ts';

/** One missed daily run plus slack: the schedule is daily, the alarm is not. */
export const DEFAULT_BACKUP_MAX_AGE_HOURS = 30;

/** Cadence warning: a verified automated delivery has not completed for this many hours. */
export const DEFAULT_BACKUP_CADENCE_WARNING_HOURS = 12;

/** Cadence hard overdue: a verified automated delivery has not completed for this many hours. */
export const DEFAULT_BACKUP_CADENCE_OVERDUE_HOURS = 18;

/**
 * The fewest scheduled deliveries in 24 h that still means "the schedule is working".
 *
 * WHY FOUR. The workflow asks for four deliveries a day (every six hours, from the cron at :05). A
 * floor below the promise
 * cannot detect a schedule that stopped delivering what it promises: at one a day, three missed
 * deliveries still answered 200, and the console showed "1 / 1" next to "the cron asks for
 * 4/day". The floor is now the promise itself.
 *
 * CADENCE COUNTS VERIFIED AUTOMATED DELIVERIES. The floor is judged against genuine
 * `SCHEDULED + DISPATCHED` deliveries: the row must also be `SUCCESS`, record
 * `offsite: 'verified'`, carry an archive name, a valid lowercase SHA-256 and a parseable
 * completion time. The two trigger types stay separately reported so the reader can tell
 * which scheduler produced them. A manual recovery run still counts for neither.
 *
 * Override with `BACKUP_SCHEDULED_RUNS_REQUIRED_24H` when the promise changes.
 */
export const DEFAULT_SCHEDULED_RUNS_REQUIRED_24H = 4;

/** The trailing window the cadence is counted over. */
export const SCHEDULED_CADENCE_WINDOW_HOURS = 24;

export type ScheduledCadence = {
  windowHours: number;
  required: number;
  /** `SCHEDULED` runs (GitHub `schedule` event) that landed in the trailing window. */
  scheduledRuns: number;
  /** `DISPATCHED` runs (Cloudflare Worker `workflow_dispatch`) in the trailing window. */
  dispatchedRuns: number;
  /** `SCHEDULED + DISPATCHED`: the unattended deliveries judged against `required`. */
  automatedRuns: number;
  missed: boolean;
};

export type BackupCadenceState = 'ok' | 'warning' | 'overdue' | 'missing' | 'unreadable';

/**
 * The independent verified-automated-delivery cadence verdict.
 *
 * Age is measured from the newest verified automated delivery's `finishedAt`; raw milliseconds
 * decide the threshold boundaries and `ageHours` is rounded only for display.
 */
export type BackupCadenceView = {
  state: BackupCadenceState;
  warning: boolean;
  overdue: boolean;
  lastVerifiedAt: string | null;
  ageHours: number | null;
  warningAfterHours: number;
  overdueAfterHours: number;
  scheduledRunsLast24h: number;
  dispatchedRunsLast24h: number;
  automatedRunsLast24h: number;
  scheduledRunsRequired24h: number;
  detail: string | null;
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
  /**
   * Whether the newest run that CLAIMS a Worker-dispatched execution can be proved to have come
   * from the Cloudflare Worker's `workflow_dispatch` on this workflow file and main. Separate
   * from the scheduled attestation: a Worker dispatch cannot prove the GitHub schedule, and a
   * scheduled run cannot prove the Worker.
   */
  dispatchedAttested: boolean;
  dispatchedAttestationReason: string | null;
  dispatchedAttestedAt: string | null;
  dispatchedRunId: string | null;
  /**
   * Verified automated (SCHEDULED + DISPATCHED) deliveries in the trailing 24 hours, their total,
   * and the floor: the alarm is judged on the verified automated total.
   */
  scheduledRunsLast24h: number;
  dispatchedRunsLast24h: number;
  automatedRunsLast24h: number;
  scheduledRunsRequired24h: number;
  /** True when fewer than the floor of verified automated deliveries landed; informational only (it no longer controls HTTP status). */
  missedScheduledRuns: boolean;
  /** A sentence naming the shortfall, or null when the cadence is healthy. */
  scheduledCadenceDetail: string | null;
  /** The independent verified-delivery cadence verdict. Additive; freshness status does not depend on it. */
  cadence: BackupCadenceView;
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
 * How many verified automated deliveries landed in the trailing window.
 *
 * Only rows that satisfy `isVerifiedAutomatedDelivery()` count. `SCHEDULED` (GitHub `schedule`
 * event) and `DISPATCHED` (Cloudflare Worker `workflow_dispatch`) rows are reported separately
 * and summed into `automatedRuns`. Any other trigger — a manual recovery run, a console run, an
 * unknown legacy label — does not count: it proves the pipeline works but says nothing about the
 * automated schedule, and counting it would hide a schedule that stopped landing. A run is placed
 * by its completion time, because that is when its verified archive became available to a restore.
 */
/** The fields the shared delivery predicate reads; a console row may leave them unset. */
export type DeliveryCandidate = {
  runId?: string | null;
  trigger?: string | null;
  outcome?: string | null;
  offsite?: string | null;
  archive?: string | null;
  sha256?: string | null;
  finishedAt?: string | null;
  startedAt?: string | null;
};

/** The fields the cadence needs; a console row may leave optional fields unset. */
export type CadenceRun = DeliveryCandidate & {
  startedAt: string;
};

/**
 * Whether a run is a genuinely successful, verified automated offsite delivery.
 *
 * This is deliberately stricter than the freshness `isVerified()` predicate: it also requires a
 * non-empty archive name and a parseable `finishedAt`, because a delivery metric must be placed
 * in a window and traced to a named archive. The freshness verdict is left unchanged.
 */
export function isVerifiedAutomatedDelivery(run: DeliveryCandidate | null | undefined): boolean {
  if (!run || typeof run !== 'object') return false;
  if (run.trigger !== 'SCHEDULED' && run.trigger !== 'DISPATCHED') return false;
  if (run.outcome !== 'SUCCESS') return false;
  if (run.offsite !== 'verified') return false;
  if (typeof run.archive !== 'string' || run.archive.trim().length === 0) return false;
  if (typeof run.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(run.sha256)) return false;
  if (typeof run.finishedAt !== 'string' || run.finishedAt.trim().length === 0) return false;
  return Number.isFinite(Date.parse(run.finishedAt));
}

export function scheduledCadence(
  runs: CadenceRun[],
  now: Date = new Date(),
  required = positiveInteger(process.env.BACKUP_SCHEDULED_RUNS_REQUIRED_24H, DEFAULT_SCHEDULED_RUNS_REQUIRED_24H),
): ScheduledCadence {
  const windowStart = now.getTime() - SCHEDULED_CADENCE_WINDOW_HOURS * 3_600_000;
  const inWindow = (runs ?? [])
    .filter(isVerifiedAutomatedDelivery)
    .filter((run) => {
      const at = Date.parse(run.finishedAt as string);
      return at >= windowStart && at <= now.getTime();
    });
  const scheduledRuns = inWindow.filter((run) => run.trigger === 'SCHEDULED').length;
  const dispatchedRuns = inWindow.filter((run) => run.trigger === 'DISPATCHED').length;
  const automatedRuns = scheduledRuns + dispatchedRuns;
  return {
    windowHours: SCHEDULED_CADENCE_WINDOW_HOURS,
    required,
    scheduledRuns,
    dispatchedRuns,
    automatedRuns,
    missed: automatedRuns < required,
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

/**
 * Compute the independent verified-delivery cadence verdict from already-loaded rows.
 *
 * Every count uses the Phase 1 `isVerifiedAutomatedDelivery()` predicate; age is measured from
 * the newest such row's `finishedAt` in raw milliseconds and rounded only for display.
 */
export function computeBackupCadence(
  runs: DeliveryCandidate[] | null | undefined,
  now: Date = new Date(),
  opts: {
    warningAfterHours?: number;
    overdueAfterHours?: number;
    required?: number;
    /** Reuse an already-computed 24 h cadence count so the same rows are not counted twice. */
    counts?: ScheduledCadence;
  } = {},
): BackupCadenceView {
  const warningAfterHours = positiveHours(opts.warningAfterHours, DEFAULT_BACKUP_CADENCE_WARNING_HOURS);
  const overdueAfterHours = positiveHours(opts.overdueAfterHours, DEFAULT_BACKUP_CADENCE_OVERDUE_HOURS);
  const counts = opts.counts ?? scheduledCadence((runs ?? []) as CadenceRun[], now, opts.required);
  const base = {
    warning: false,
    overdue: false,
    lastVerifiedAt: null as string | null,
    ageHours: null as number | null,
    warningAfterHours,
    overdueAfterHours,
    scheduledRunsLast24h: counts.scheduledRuns,
    dispatchedRunsLast24h: counts.dispatchedRuns,
    automatedRunsLast24h: counts.automatedRuns,
    scheduledRunsRequired24h: counts.required,
  };

  let newestFinishedMs = -Infinity;
  let newestFinishedAt: string | null = null;
  for (const run of runs ?? []) {
    if (!isVerifiedAutomatedDelivery(run)) continue;
    const at = Date.parse(run.finishedAt as string);
    if (at > newestFinishedMs) {
      newestFinishedMs = at;
      newestFinishedAt = new Date(at).toISOString();
    }
  }
  if (newestFinishedAt === null) {
    return {
      ...base,
      state: 'missing',
      detail: 'no verified automated delivery has been recorded',
    };
  }
  const ageMs = Math.max(0, now.getTime() - newestFinishedMs);
  const ageHours = ageMs / 3_600_000;
  const warningMs = warningAfterHours * 3_600_000;
  const overdueMs = overdueAfterHours * 3_600_000;
  const state: BackupCadenceState =
    ageMs >= overdueMs ? 'overdue' : ageMs >= warningMs ? 'warning' : 'ok';
  const rounded = Math.round(ageHours * 10) / 10;
  const detail =
    state === 'overdue'
      ? `the newest verified automated delivery is ${rounded} h old (overdue at ${overdueAfterHours} h)`
      : state === 'warning'
        ? `the newest verified automated delivery is ${rounded} h old (warning at ${warningAfterHours} h, overdue at ${overdueAfterHours} h)`
        : null;
  return {
    ...base,
    state,
    warning: state === 'warning',
    overdue: state === 'overdue',
    lastVerifiedAt: newestFinishedAt,
    ageHours: rounded,
    detail,
  };
}

function unreadableCadence(required = DEFAULT_SCHEDULED_RUNS_REQUIRED_24H): BackupCadenceView {
  return {
    state: 'unreadable',
    warning: false,
    overdue: false,
    lastVerifiedAt: null,
    ageHours: null,
    warningAfterHours: DEFAULT_BACKUP_CADENCE_WARNING_HOURS,
    overdueAfterHours: DEFAULT_BACKUP_CADENCE_OVERDUE_HOURS,
    scheduledRunsLast24h: 0,
    dispatchedRunsLast24h: 0,
    automatedRunsLast24h: 0,
    scheduledRunsRequired24h: required,
    detail: 'the backup run history could not be read',
  };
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
    dispatchedAttested: false,
    dispatchedAttestationReason: null,
    dispatchedAttestedAt: null,
    dispatchedRunId: null,
    scheduledRunsLast24h: 0,
    dispatchedRunsLast24h: 0,
    automatedRunsLast24h: 0,
    scheduledRunsRequired24h: DEFAULT_SCHEDULED_RUNS_REQUIRED_24H,
    missedScheduledRuns: false,
    scheduledCadenceDetail: null,
    cadence: unreadableCadence(),
  };

  let runs: BackupRunRecord[];
  try {
    runs = await listRuns(20);
  } catch (error) {
    const required = positiveInteger(
      process.env.BACKUP_SCHEDULED_RUNS_REQUIRED_24H,
      DEFAULT_SCHEDULED_RUNS_REQUIRED_24H,
    );
    return {
      ...empty,
      state: 'unreadable',
      fresh: false,
      detail: `the backup run history could not be read (${(error as Error).message})`.slice(0, 300),
      // With no readable history the cadence cannot be counted; the detail says that rather
      // than claiming a healthy number that was never observed.
      scheduledRunsLast24h: 0,
      dispatchedRunsLast24h: 0,
      automatedRunsLast24h: 0,
      // The configured floor still applies: an unreadable history must not also misreport
      // the threshold an operator set.
      scheduledRunsRequired24h: required,
      missedScheduledRuns: true,
      scheduledCadenceDetail:
        'the backup run history could not be read, so the verified automated delivery cadence cannot be counted',
      cadence: unreadableCadence(required),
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

  // The same rule for the Worker-dispatched claim: judged on the newest run that makes it, so
  // an older unattested claim cannot hide behind a newer scheduled run and vice versa.
  const dispatchedClaim = runs.find((run) => run.trigger === 'DISPATCHED') ?? null;
  const dispatchedAttestation = dispatchedClaim
    ? attestDispatchedRun(dispatchedClaim)
    : { attested: false, reason: 'no run has claimed a dispatched execution' };
  const dispatched = {
    dispatchedAttested: dispatchedAttestation.attested,
    dispatchedAttestationReason: dispatchedAttestation.reason,
    dispatchedAttestedAt: dispatchedClaim ? (dispatchedClaim.finishedAt ?? dispatchedClaim.startedAt) : null,
    dispatchedRunId: dispatchedClaim ? dispatchedClaim.runId : null,
  };

  const cadence = scheduledCadence(runs, now);
  const backupCadence = computeBackupCadence(runs, now, { required: cadence.required, counts: cadence });
  const cadenceFields = {
    scheduledRunsLast24h: cadence.scheduledRuns,
    dispatchedRunsLast24h: cadence.dispatchedRuns,
    automatedRunsLast24h: cadence.automatedRuns,
    scheduledRunsRequired24h: cadence.required,
    missedScheduledRuns: cadence.missed,
    scheduledCadenceDetail: cadence.missed
      ? `${cadence.automatedRuns} of ${cadence.required} verified automated deliveries landed in the last ` +
        `${cadence.windowHours} hours (${cadence.scheduledRuns} scheduled, ${cadence.dispatchedRuns} dispatched); ` +
        `the schedule promises ${cadence.required} a day.`
      : null,
  };

  if (!verified) {
    return {
      ...empty,
      ...outcome,
      lastAlertError,
      alertingHealthy,
      ...scheduled,
      ...dispatched,
      ...cadenceFields,
      cadence: backupCadence,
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
    ...dispatched,
    ...cadenceFields,
    cadence: backupCadence,
  };
}

export default {
  DEFAULT_BACKUP_MAX_AGE_HOURS,
  DEFAULT_BACKUP_CADENCE_OVERDUE_HOURS,
  DEFAULT_BACKUP_CADENCE_WARNING_HOURS,
  DEFAULT_SCHEDULED_RUNS_REQUIRED_24H,
  computeBackupCadence,
  readBackupFreshness,
  scheduledCadence,
};
