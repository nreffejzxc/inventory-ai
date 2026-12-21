/**
 * Failure notifications for the durable backup-run history.
 *
 * WHY THIS EXISTS. The run records answer "did the backup work", but nobody is
 * looking at the console at 03:00. A `FAILED` row, a `RUNNING` row that never
 * finished, a schedule that delivers too few runs and a successful run with no
 * verified offsite archive all need a human, and all four were silent.
 *
 * THE RECORD IS THE SOURCE OF TRUTH. A notification is derived from one
 * `backup_runs` row — never from the scheduler log — so the alert, the console
 * and any later investigation all describe the same execution, by `runId`.
 *
 * NOTHING HERE MAY BREAK A BACKUP. `deliverBackupAlert` never throws and never
 * rejects: a missing recipient, a mail outage and a database that cannot record
 * the claim are all reported and swallowed. The runner calls it *after* the
 * archive exists and after the run row is written.
 *
 * ONE ALERT PER RUN. The claim in `claimBackupAlert` is atomic, so a retried
 * delivery, a second runner and a repeated call cannot send the same failure
 * twice. A claim that never completed expires, so a genuine retry can still get
 * through.
 */
import {
  BACKUP_RUN_INTERRUPTED_AFTER_MS,
  claimBackupAlert,
  recordUndeliveredBackupAlert,
  finishBackupAlert,
  getBackupRunRecord,
  listBackupRunRecords,
  type BackupAlertKind,
  type BackupRunRecord,
} from './backupRuns.service.ts';
import {
  DEFAULT_BACKUP_CADENCE_OVERDUE_HOURS,
  DEFAULT_BACKUP_CADENCE_WARNING_HOURS,
  isVerifiedAutomatedDelivery,
  scheduledCadence,
  type CadenceRun,
  type DeliveryCandidate,
  type ScheduledCadence,
} from './backupFreshness.service.ts';
import { isMailConfigured, sendOperationalAlertEmail } from './mail/index.ts';

export type BackupAlertMessage = { subject: string; text: string };

/** A completed verified automated delivery that arrived after a long gap from the previous one. */
export type DeliveryGap = {
  gapHours: number;
  rawGapHours: number;
  overdue: boolean;
  warningAfterHours: number;
  overdueAfterHours: number;
  previousFinishedAt: string;
  currentFinishedAt: string;
};

export type DeliverBackupAlertResult = {
  sent: boolean;
  reason:
    | 'sent'
    | 'not-configured'
    | 'duplicate'
    | 'missing-run'
    | 'claim-failed'
    | 'delivery-failed'
    | 'cadence-ok'
    | 'cadence-unreadable';
  detail?: string;
};

export type DeliverBackupAlertDeps = {
  recipient: () => string;
  mailConfigured: () => boolean;
  send: (input: { to: string; subject: string; text: string }) => Promise<unknown>;
  claim: (runId: string, kind: BackupAlertKind) => Promise<boolean>;
  finish: (runId: string, error: string | null) => Promise<void>;
  /** Records a configuration gap in the same `alert.error` a rejection uses. */
  markUndelivered: (runId: string, detail: string) => Promise<boolean>;
  loadRun: (runId: string) => Promise<BackupRunRecord | null>;
  loadCadenceRuns: (limit: number) => Promise<CadenceRun[]>;
  log: (line: string) => void;
};

function label(kind: BackupAlertKind): string {
  return kind === 'INTERRUPTED' ? 'did not finish' : 'FAILED';
}

function unverifiedSuccess(run: Pick<BackupRunRecord, 'outcome' | 'offsite'>): boolean {
  return run.outcome === 'SUCCESS' && run.offsite !== 'verified';
}

type GapRun = DeliveryCandidate & { runId?: string | null; startedAt: string };

/**
 * The completed gap for a just-completed verified automated delivery.
 *
 * The runner calls the cadence alert after writing the newest run, so the current age is ~0 and
 * a live age check could never fire. Instead this compares the just-finished delivery with the
 * previous verified automated delivery (an earlier `finishedAt`), using the same Phase 1
 * predicate. Returns null when the current run is not a verified automated delivery, when there
 * is no earlier verified automated delivery, or when the gap is below the warning threshold.
 */
export function completedDeliveryGap(
  runs: GapRun[] | null | undefined,
  run: Pick<BackupRunRecord, 'runId' | 'trigger' | 'outcome' | 'offsite' | 'archive' | 'sha256' | 'finishedAt' | 'startedAt'>,
  warningAfterHours = DEFAULT_BACKUP_CADENCE_WARNING_HOURS,
  overdueAfterHours = DEFAULT_BACKUP_CADENCE_OVERDUE_HOURS,
): DeliveryGap | null {
  if (!isVerifiedAutomatedDelivery(run)) return null;
  const currentAt = Date.parse(run.finishedAt as string);
  if (!Number.isFinite(currentAt)) return null;
  const candidates = (runs ?? [])
    .filter(isVerifiedAutomatedDelivery)
    .map((candidate) => ({ candidate, at: Date.parse(candidate.finishedAt as string) }))
    .filter((entry) => Number.isFinite(entry.at) && entry.at < currentAt)
    .filter((entry) => {
      const id = entry.candidate.runId;
      if (run.runId && typeof id === 'string' && id) return id !== run.runId;
      return true;
    });
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.at - a.at);
  const previous = candidates[0]!;
  const gapMs = currentAt - previous.at;
  const rawGapHours = gapMs / 3_600_000;
  if (gapMs < warningAfterHours * 3_600_000) return null;
  return {
    gapHours: Math.round(rawGapHours * 10) / 10,
    rawGapHours,
    overdue: gapMs >= overdueAfterHours * 3_600_000,
    warningAfterHours,
    overdueAfterHours,
    previousFinishedAt: new Date(previous.at).toISOString(),
    currentFinishedAt: new Date(currentAt).toISOString(),
  };
}

/**
 * The alert body. Deliberately plain text with the identifiers a person needs to
 * find the run again — the console row, the archive and the failure text.
 */
export function backupAlertMessage(
  run: Pick<
    BackupRunRecord,
    'runId' | 'trigger' | 'startedAt' | 'finishedAt' | 'outcome' | 'archive' | 'sizeBytes' | 'offsite' | 'detail'
  >,
  kind: BackupAlertKind,
  interruptedAfterMinutes: number,
  cadence: ScheduledCadence | null = null,
  gap: DeliveryGap | null = null,
): BackupAlertMessage {
  const unverified = kind === 'CADENCE' && unverifiedSuccess(run);
  const late = kind === 'CADENCE' && gap !== null;
  const overdue = late && gap!.overdue;
  const headline = kind === 'CADENCE'
    ? unverified && late
      ? `A backup run completed, but its offsite archive is not verified and the delivery gap was ${overdue ? 'overdue' : 'late'}.`
      : unverified
        ? 'A backup run completed, but its offsite archive is not verified.'
        : overdue
          ? 'A backup run completed after an overdue delivery gap.'
          : late
            ? 'A backup run completed after a late delivery gap.'
            : 'A backup run completed.'
    : `A backup run ${label(kind)}.`;
  const lines = [
    headline,
    '',
    `Run id     : ${run.runId}`,
    `Outcome    : ${kind === 'CADENCE' ? run.outcome : kind}`,
    `Trigger    : ${run.trigger}`,
    `Started    : ${run.startedAt}`,
    `Finished   : ${run.finishedAt ?? 'no completion was recorded'}`,
    `Archive    : ${run.archive ?? 'none'}`,
    `Size       : ${run.sizeBytes === null ? 'unknown' : `${run.sizeBytes} bytes`}`,
    `Off-site   : ${run.offsite}`,
  ];
  if (kind === 'INTERRUPTED') {
    lines.push(
      '',
      `The run was still marked RUNNING more than ${interruptedAfterMinutes} minutes after it started, so the process that writes the archive is gone. No success can be assumed for this execution.`,
    );
  }
  if (unverified) {
    lines.push(
      '',
      `OFFSITE ARCHIVE NOT VERIFIED: this successful run left the offsite copy as "${run.offsite}". It cannot satisfy the /api/health/backup check, which requires a verified offsite archive.`,
      'A freshness 503 can follow while no verified archive is fresh.',
    );
  }
  if (gap) {
    lines.push(
      '',
      `Previous verified  : ${gap.previousFinishedAt}`,
      `This verified run  : ${gap.currentFinishedAt}`,
      `Completed gap      : ${gap.gapHours} h (warning ${gap.warningAfterHours} h, overdue ${gap.overdueAfterHours} h)`,
      `Status             : ${gap.overdue ? 'OVERDUE' : 'WARNING'}`,
    );
  }
  if (cadence) {
    const automated = cadence.automatedRuns ?? cadence.scheduledRuns;
    const dispatched = cadence.dispatchedRuns ?? 0;
    lines.push(
      '',
      `Verified automated cadence: ${automated} of ${cadence.required} deliveries in the last ${cadence.windowHours} hours (${cadence.scheduledRuns} scheduled, ${dispatched} dispatched).`,
    );
    if (cadence.missed) {
      lines.push(
        `Delivery count is below the ${cadence.required}/day target. Live overdue monitoring is /api/health/backup-cadence (warning ${DEFAULT_BACKUP_CADENCE_WARNING_HOURS} h, overdue ${DEFAULT_BACKUP_CADENCE_OVERDUE_HOURS} h).`,
      );
    }
  }
  if (kind !== 'CADENCE') {
    lines.push('', 'Reason', run.detail ? run.detail : 'the runner recorded no failure text');
  }
  lines.push(
    '',
    'The run history is the durable record: open the Backups & Restore console and look up this run id in Recent runs (run id, source, alert state).',
    'This alert contains no passphrase and no key material; the archive is encrypted and the private key is offline.',
  );
  const subject =
    kind === 'CADENCE'
      ? unverified
        ? `Backup archive not verified${late ? `; delivery ${overdue ? 'overdue' : 'late'}` : ''} — ${run.runId}`
        : late
          ? `Backup delivery ${overdue ? 'overdue' : 'late'} — ${run.runId}`
          : `Backup run completed — ${run.runId}`
      : cadence?.missed
        ? `Backup run ${kind} — ${run.runId} (delivery count below target)`
        : `Backup run ${kind} — ${run.runId}`;
  return { subject, text: lines.join('\n') };
}

const REAL_DEPS: DeliverBackupAlertDeps = {
  recipient: () => (process.env.BACKUP_ALERT_EMAIL || '').trim(),
  mailConfigured: () => {
    try {
      return isMailConfigured();
    } catch {
      return false;
    }
  },
  send: (input) => sendOperationalAlertEmail(input),
  claim: (runId, kind) => claimBackupAlert(runId, kind),
  finish: (runId, error) => finishBackupAlert(runId, error),
  markUndelivered: (runId, detail) => recordUndeliveredBackupAlert(runId, detail),
  loadRun: (runId) => getBackupRunRecord(runId),
  loadCadenceRuns: (limit) => listBackupRunRecords(limit),
  log: (line) => console.error(line),
};

/**
 * Deliver one alert for one run. Never throws.
 *
 * `kind` is passed in because INTERRUPTED is derived, not stored: only the
 * caller knows it is looking at a stale `RUNNING` row.
 */
/**
 * Best effort, never fatal: a missing configuration must not also lose the reason it was
 * missing, but a store that cannot be written must not turn into an exception either.
 */
async function recordUndelivered(
  deps: DeliverBackupAlertDeps,
  runId: string,
  detail: string,
): Promise<void> {
  try {
    await deps.markUndelivered(runId, detail);
  } catch (error) {
    deps.log(
      `[backup:alert] ${runId}: could not record the missing configuration: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

export async function deliverBackupAlert(
  runId: string,
  kind: BackupAlertKind,
  overrides: Partial<DeliverBackupAlertDeps> = {},
): Promise<DeliverBackupAlertResult> {
  const deps: DeliverBackupAlertDeps = { ...REAL_DEPS, ...overrides };
  try {
    const to = deps.recipient();
    if (!to) {
      const detail = 'BACKUP_ALERT_EMAIL is not set; no alert could be sent.';
      deps.log(`[backup:alert] ${kind} run ${runId}: ${detail}`);
      await recordUndelivered(deps, runId, detail);
      return { sent: false, reason: 'not-configured', detail };
    }
    if (!deps.mailConfigured()) {
      const detail = 'the mail provider is not configured; no alert could be sent.';
      deps.log(`[backup:alert] ${kind} run ${runId}: ${detail}`);
      await recordUndelivered(deps, runId, detail);
      return { sent: false, reason: 'not-configured', detail };
    }

    // A SUCCESSFUL RUN CAN NEED AN EMAIL FOR TWO REASONS: the backup delivery arrived after a
    // completed gap of at least the warning threshold, or the run did not leave a verified
    // offsite archive. The runner asks after every successful run; neither a healthy gap nor a
    // verified run may consume the run's one alert claim or send mail.
    let cadence: ScheduledCadence | null = null;
    let cadenceRuns: GapRun[] | null = null;
    if (kind === 'CADENCE') {
      try {
        cadenceRuns = await deps.loadCadenceRuns(20);
        cadence = scheduledCadence(cadenceRuns);
      } catch {
        cadenceRuns = null;
        deps.log(
          `[backup:alert] ${kind} run ${runId}: the scheduled cadence could not be read; the alert is decided without it.`,
        );
      }
    }

    const run = await deps.loadRun(runId);
    if (!run) {
      deps.log(`[backup:alert] ${kind} run ${runId}: no run record to describe; no alert was sent.`);
      return { sent: false, reason: 'missing-run' };
    }

    let gap: DeliveryGap | null = null;
    if (kind === 'CADENCE') {
      const unverified = unverifiedSuccess(run);
      if (!unverified && cadenceRuns === null) {
        return { sent: false, reason: 'cadence-unreadable' };
      }
      gap = cadenceRuns === null ? null : completedDeliveryGap(cadenceRuns, run);
      if (!unverified && gap === null) {
        return { sent: false, reason: 'cadence-ok' };
      }
    }

    const claimed = await deps.claim(runId, kind);
    if (!claimed) {
      // Either an alert was already sent for this run, or another delivery holds
      // the claim. Both mean this call must stay silent.
      return { sent: false, reason: 'duplicate' };
    }

    if (kind !== 'CADENCE') {
      try {
        cadence = scheduledCadence(await deps.loadCadenceRuns(20));
      } catch {
        deps.log(
          `[backup:alert] ${kind} run ${runId}: the scheduled cadence could not be read; the alert is sent without it.`,
        );
      }
    }

    const { subject, text } = backupAlertMessage(
      run,
      kind,
      Math.round(BACKUP_RUN_INTERRUPTED_AFTER_MS / 60_000),
      cadence,
      gap,
    );
    try {
      await deps.send({ to, subject, text });
      await deps.finish(runId, null);
      return { sent: true, reason: 'sent' };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      await deps.finish(runId, detail).catch(() => {});
      deps.log(`[backup:alert] ${kind} run ${runId}: delivery failed: ${detail}`);
      return { sent: false, reason: 'delivery-failed', detail };
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    deps.log(`[backup:alert] ${kind} run ${runId}: alert path failed: ${detail}`);
    return { sent: false, reason: 'claim-failed', detail };
  }
}

export default { backupAlertMessage, completedDeliveryGap, deliverBackupAlert };
