/**
 * Scheduled audit-alert evaluation and delivery.
 *
 * Alerts deliberately do not run inside `runIntegrityRecoveryPass()`. A slow or
 * stuck recovery job must not delay a P1 notification, and the alert dispatcher
 * already has its own durable cross-instance lease. This scheduler is therefore
 * a separate five-minute timer with a single-flight guard in the serving process.
 *
 * The pass is best-effort: a health read or delivery failure is logged and
 * returned, never allowed to stop the API. The durable alert state is written by
 * `dispatchAuditAlert`; this module writes nothing itself.
 */

import mongoose from 'mongoose';

import { monitorAuditHealth } from './auditHealth.service.ts';
import {
  dispatchAuditAlert,
  type AuditAlertDispatchResult,
} from './auditAlert.service.ts';

const DEFAULT_INTERVAL_MS = 5 * 60_000;
const DEFAULT_INITIAL_DELAY_MS = 30_000;

export type AuditAlertSchedulerHandle = {
  stop: () => void;
  runNow: () => Promise<AuditAlertPassResult | null>;
};

export type AuditAlertPassResult =
  | { action: 'not-connected' | 'health-unavailable' | 'error' }
  | { action: 'dispatched'; result: AuditAlertDispatchResult };

export async function runAuditAlertPass({
  now = new Date(),
  logger = console,
  readHealth = monitorAuditHealth,
  dispatch = dispatchAuditAlert,
  isConnected = () => mongoose.connection.readyState === 1,
}: {
  now?: Date;
  logger?: { log: (message: string) => void; error: (message: string) => void };
  readHealth?: typeof monitorAuditHealth;
  dispatch?: typeof dispatchAuditAlert;
  isConnected?: () => boolean;
} = {}): Promise<AuditAlertPassResult> {
  if (!isConnected()) return { action: 'not-connected' };

  try {
    const snapshot = await readHealth({ now, logger });
    if (!snapshot) return { action: 'health-unavailable' };

    const result = await dispatch(snapshot, { now, logger });
    logger.log(
      `[audit-alert] scheduled pass action=${result.action} severity=${result.severity ?? 'none'} ` +
        `accepted=${result.accepted} failed=${result.failed}`,
    );
    return { action: 'dispatched', result };
  } catch (err) {
    logger.error(
      '[audit-alert] scheduled pass failed (' +
        `${err instanceof Error ? err.name : 'Error'}); the pass ended without a recorded delivery outcome.`,
    );
    return { action: 'error' };
  }
}

export function startAuditAlertScheduler({
  intervalMs = DEFAULT_INTERVAL_MS,
  initialDelayMs = DEFAULT_INITIAL_DELAY_MS,
  logger = console,
  runPass = runAuditAlertPass,
}: {
  intervalMs?: number;
  initialDelayMs?: number;
  logger?: { log: (message: string) => void; error: (message: string) => void };
  runPass?: typeof runAuditAlertPass;
} = {}): AuditAlertSchedulerHandle {
  let running = false;
  let stopped = false;

  const runNow = async (): Promise<AuditAlertPassResult | null> => {
    if (running || stopped) return null;
    running = true;
    try {
      return await runPass({ logger });
    } catch (err) {
      logger.error(
        `[audit-alert] unexpected scheduler failure: ${err instanceof Error ? err.message : 'unknown error'}`,
      );
      return null;
    } finally {
      running = false;
    }
  };

  const initial = setTimeout(() => {
    void runNow();
  }, Math.max(0, initialDelayMs));
  initial.unref?.();

  const interval = setInterval(() => {
    void runNow();
  }, Math.max(1000, intervalMs));
  interval.unref?.();

  logger.log(
    `Audit alerts scheduled every ${Math.max(1, Math.round(intervalMs / 60_000))}m; ` +
      `first pass in ${Math.max(0, Math.round(initialDelayMs / 1000))}s.`,
  );

  return {
    stop: () => {
      stopped = true;
      clearTimeout(initial);
      clearInterval(interval);
    },
    runNow,
  };
}

export default { runAuditAlertPass, startAuditAlertScheduler };
