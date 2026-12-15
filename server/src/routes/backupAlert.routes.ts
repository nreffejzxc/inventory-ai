import crypto from 'node:crypto';

import { Router, type Request, type Response } from 'express';

import { createBackupAlertLimiter } from '../middlewares/rateLimit.ts';
import { deliverBackupAlert } from '../services/backupAlerts.service.ts';

/**
 * Backup alert delivery, requested by the runner that produced the run.
 *
 * WHY THIS ROUTE EXISTS. The mail provider rejects the GitHub runner's address: Brevo
 * answers every request from that network with `401 unauthorized`, "unrecognised IP
 * address". The key, the sender and the request are correct — only the origin is not on
 * the provider's authorised-IP list, and a hosted runner's address is not stable enough
 * to add. So the runner no longer holds a mail credential at all: it posts a run id here,
 * and this process — whose address the provider does accept — sends the alert.
 *
 * THE RUN ROW IS THE MESSAGE. The body carries a run id and a kind, never a subject, a
 * body or a recipient. Everything the mail says is derived from the `backup_runs` row by
 * `deliverBackupAlert`, exactly as it was when the runner called it in-process, so the
 * alert and the console still describe one execution by `runId`.
 *
 * AUTHENTICATION IS A SHARED KEY, NOT A USER. No session, no `businessId`, no tenant:
 * the only caller is the scheduled job. `BACKUP_ALERT_KEY` must be set on the host or the
 * route refuses every request (503) — an unset key must never mean "open". A wrong key is
 * 401 and reads nothing from the body.
 *
 * DELIVERY FAILURE IS NOT AN HTTP FAILURE. `deliverBackupAlert` never throws and reports
 * its outcome as `{ sent, reason }`; a rejected message is a 200 with `sent: false` and
 * the reason, because the runner's only obligation is to log it and finish the run. The
 * claim it takes is the same one the in-process path took, so this route cannot send a
 * second alert for the same run.
 */
const KEY_HEADER = 'x-backup-alert-key';
const KEY_ENV = 'BACKUP_ALERT_KEY';

function configuredKey(): string {
  return (process.env[KEY_ENV] ?? '').trim();
}

function authorised(req: Request, expected: string): boolean {
  const supplied = (req.get(KEY_HEADER) ?? '').trim();
  if (!supplied) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

type DeliverBackupAlert = (
  runId: string,
  kind: 'FAILED' | 'INTERRUPTED' | 'CADENCE',
) => Promise<{ sent: boolean; reason: string; detail?: string | null }>;

/**
 * The router, with its one outbound dependency injectable.
 *
 * The route owns the HTTP contract: 503 when the key is unconfigured (an unset key must never
 * mean "open"), 401 on a wrong key, 400 on a body that cannot describe a run, and a 200 that
 * carries the delivery outcome. `deliverBackupAlert` owns the claim and the mail; injecting it
 * lets that contract be pinned without a database, a provider or a network, while the app keeps
 * the real default.
 */
export function createBackupAlertRouter({
  deliver = deliverBackupAlert,
}: { deliver?: DeliverBackupAlert } = {}) {
  const router = Router();

  // Per address, before the key: a caller without the key never reaches the body, and a
  // caller with it cannot turn a repair loop into a mail loop.
  router.post('/', createBackupAlertLimiter(), async (req: Request, res: Response) => {
    const expected = configuredKey();
    if (!expected) {
      res.status(503).json({ error: `${KEY_ENV} is not configured; no alert can be delivered` });
      return;
    }
    if (!authorised(req, expected)) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }

    const runId = typeof req.body?.runId === 'string' ? req.body.runId.trim() : '';
    const kind = req.body?.kind;
    if (!runId || (kind !== 'FAILED' && kind !== 'INTERRUPTED' && kind !== 'CADENCE')) {
      res.status(400).json({ error: 'runId and kind (FAILED, INTERRUPTED or CADENCE) are required' });
      return;
    }

    const result = await deliver(runId, kind);
    res.status(200).json({
      sent: result.sent,
      reason: result.reason,
      detail: result.detail ?? null,
    });
  });

  return router;
}

export default createBackupAlertRouter();
