// Runner-side operational alerts.
//
// The runner is the only process that knows a backup failed, that notices a
// previous execution never finished, that can notice a schedule delivering too
// few runs, and that knows whether the run left a verified offsite archive. It
// calls these functions *after* the archive work is done and after the run row
// is written, so an alert can never change the outcome of a backup.
//
// EVERY CALL HERE IS OPTIONAL. No recipient, no mail provider, no database and no
// network all mean "log it and carry on". Each delivery is also bounded in time:
// a mail server that accepts the connection and then stalls must not hold the
// scheduled task open past its own runtime limit.
import 'dotenv/config';

import { deliverBackupAlert } from '../../src/services/backupAlerts.service.ts';
import { listInterruptedBackupRuns, recordUndeliveredBackupAlert } from '../../src/services/backupRuns.service.ts';
import { ensureRunStore } from './runStore.mjs';

/**
 * Upper bound for one alert attempt, including the SMTP/API round trip.
 *
 * SIXTY SECONDS, NOT FIFTEEN. When the alert is delivered by the API host, this budget
 * has to cover that host waking up: a free instance that has been idle since the last
 * scheduled run takes tens of seconds to answer, and a bound shorter than the cold start
 * would lose the alert it is trying to deliver. The job is not held open by this: the
 * alert runs after the archive work and the run row are recorded.
 */
const ALERT_BUDGET_MS = 60_000;

function warn(message) {
  console.warn(`[backup:alert] ${message}`);
}

async function bounded(work) {
  let timer = null;
  try {
    return await Promise.race([
      work,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve({ sent: false, reason: 'timeout' }), ALERT_BUDGET_MS);
        if (typeof timer.unref === 'function') timer.unref();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Ask for one alert to be delivered.
 *
 * On the scheduled runner, `BACKUP_ALERT_API_URL` points at the API host: the mail
 * provider rejects the runner's own address, so the credential and the delivery live
 * there. With no URL (a laptop) this keeps delivering in-process, which is the path the
 * local scripts use. A URL without a key refuses instead of falling back — silently
 * returning to a route known to be rejected is worse than a warning.
 */
export async function requestAlert(runId, kind, {
  fetchImpl = fetch,
  markUndelivered = recordUndeliveredBackupAlert,
} = {}) {
  let base = (process.env.BACKUP_ALERT_API_URL || '').trim();
  while (base.endsWith('/')) base = base.slice(0, -1);
  if (!base) return deliverBackupAlert(runId, kind);
  const key = (process.env.BACKUP_ALERT_KEY || '').trim();
  if (!key) {
    const detail = 'BACKUP_ALERT_API_URL is set but BACKUP_ALERT_KEY is not; no alert was requested.';
    warn(`${kind} run ${runId}: ${detail}`);
    await recordUnattempted(markUndelivered, runId, detail);
    return { sent: false, reason: 'not-configured', detail };
  }
  let response;
  try {
    response = await fetchImpl(`${base}/api/backup-alerts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-backup-alert-key': key },
      body: JSON.stringify({ runId, kind }),
    });
  } catch (error) {
    return { sent: false, reason: 'delivery-failed', detail: error instanceof Error ? error.message : String(error) };
  }
  // A non-JSON body is reported by the status check below.
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    // ANY refusal means no mail left this host: a 401 is a key that does not match the one
    // the relay expects, a 404 is a relay that was never deployed, a 503 is the relay saying
    // ITS key is unset, a 429 is the limiter, a 500 is the delivery crashing. All of them are
    // the operator not being told, so all of them are recorded — the write is filtered on
    // `alert.sentAt`, so a message that did go out cannot be turned red by a lost response.
    const detail = payload?.error ?? `HTTP ${response.status}`;
    await recordUnattempted(markUndelivered, runId, detail);
    return { sent: false, reason: 'delivery-failed', detail };
  }
  return { sent: payload?.sent === true, reason: payload?.reason ?? 'unknown', detail: payload?.detail ?? null };
}
/**
 * Record a configuration gap on the run itself, so the monitor answers 503 instead of 200.
 *
 * `not-configured` used to be a warning on stderr and nothing else: the run row kept no
 * reason, the health endpoint stayed green, and the operator learned about it only by
 * reading a job log. Best effort — a store that cannot be written must not become the
 * reason the runner fails.
 */
async function recordUnattempted(markUndelivered, runId, detail) {
  try {
    await markUndelivered(runId, detail);
  } catch (error) {
    warn(`run ${runId}: could not record the unconfigured alert path: ${error instanceof Error ? error.message : String(error)}`);
  }
}


/**
 * Report one failed run. Never throws, never rejects, never returns a value the
 * caller has to act on.
 */
export async function notifyRunFailure(runId) {
  if (!runId) return;
  try {
    if (!(await ensureRunStore())) return;
    const result = await bounded(requestAlert(runId, 'FAILED'));
    if (result && result.sent === false && result.reason !== 'duplicate') {
      warn(`failed run ${runId}: no alert delivered (${result.reason})`);
    }
  } catch (error) {
    warn(`failed run ${runId}: alert path errored: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Report a successful run that needs an email.
 *
 * Two causes are invisible to the failure path: the schedule can deliver fewer
 * runs than it intends, and a successful run can leave no verified offsite
 * archive. The service reads both from the run history and the run row, and stays
 * silent (`cadence-ok`) only when they are healthy, so calling this after every
 * successful run cannot produce routine mail.
 */
export async function notifySuccessfulRun(runId) {
  if (!runId) return;
  try {
    if (!(await ensureRunStore())) return;
    const result = await bounded(requestAlert(runId, 'CADENCE'));
    if (result && result.sent === false && !['duplicate', 'cadence-ok'].includes(result.reason)) {
      warn(`successful run ${runId}: no alert delivered (${result.reason})`);
    }
  } catch (error) {
    warn(`successful run ${runId}: alert path errored: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Report runs that are still marked RUNNING long after they started.
 *
 * This is where INTERRUPTED becomes actionable: the process that would have
 * written the result is gone, so the next execution is the first thing that can
 * notice. Runs that already received an alert are skipped by the service's own
 * claim, so a repeated daily check cannot mail the same run twice.
 */
export async function notifyInterruptedRuns() {
  try {
    if (!(await ensureRunStore())) return;
    const runs = await listInterruptedBackupRuns(5);
    for (const run of runs) {
      if (run.alert && run.alert.sentAt) continue;
      const result = await bounded(requestAlert(run.runId, 'INTERRUPTED'));
      if (result && result.sent === false && result.reason !== 'duplicate') {
        warn(`interrupted run ${run.runId}: no alert delivered (${result.reason})`);
      }
    }
  } catch (error) {
    warn(`interrupted-run check failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}
