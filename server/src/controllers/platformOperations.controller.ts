import type { Response } from 'express';

import env from '../config/env.ts';
import { buildInfo } from '../config/deploymentReadiness.ts';
import { getDatabaseState } from '../config/db.ts';
import { operationalCounters } from '../config/operationalCounters.ts';
import { parseOperationsDays } from '../services/operations.service.ts';
import { getPlatformOperationsSummary } from '../services/platformOperations.service.ts';
import { getPlatformMonitoringExtras } from '../services/platformMonitoring.service.ts';
import { getPlatformInfrastructure } from '../services/platformInfrastructure.service.ts';
import { readBackupFreshness } from '../services/backupFreshness.service.ts';
import { throwValidation } from '../utils/errors.ts';
import { recordPlatformAudit } from '../services/platformAudit.service.ts';
import { PLATFORM_AUDIT_ACTIONS, PLATFORM_AUDIT_OUTCOMES } from '../constants/platformAudit.ts';
import type { PlatformRequest } from '../middlewares/platformAuthenticate.ts';

/**
 * GET /api/platform/operations -> the platform-wide operations report.
 *
 * The route is mounted at `/api/platform`, requires `requirePlatformAdmin` and
 * `platform.metrics.read`, and accepts NO tenant selector. `?days=` is the only
 * input, bounded to 1–30. The business scope is not read from the request at all
 * — the report is the whole platform by construction.
 *
 * `service` is process/build context already public on `/api/health`; it is
 * repeated so the console can show which build and database produced the report.
 * The response is no-store because it describes internal reliability and usage.
 */

/**
 * A COMPACT BACKUP SUMMARY FOR THE LANDING VIEWS. It reads only `readBackupFreshness()` — the
 * 20 newest `backup_runs` rows the health endpoint already reads — never `getBackupReport()`,
 * which reads the local filesystem and runs a GnuPG subprocess for the key expiry and must not
 * run on every status poll. Fail-closed: an unreadable history is reported as unavailable.
 */
async function readBackupSummary(): Promise<
  | {
      available: true;
      state: string;
      fresh: boolean;
      ageHours: number | null;
      maxAgeHours: number;
      missedScheduledRuns: boolean;
      automatedRunsLast24h: number;
      dispatchedRunsLast24h: number;
      scheduledRunsLast24h: number;
      required: number;
      scheduledAttested: boolean;
      dispatchedAttested: boolean;
      dispatchedRunId: string | null;
      cadence: {
        state: string;
        warning: boolean;
        overdue: boolean;
        lastVerifiedAt: string | null;
        ageHours: number | null;
        warningAfterHours: number;
        overdueAfterHours: number;
      };
    }
  | { available: false; reason: string }
> {
  try {
    const view = await readBackupFreshness();
    return {
      available: true,
      state: view.state,
      fresh: view.fresh,
      ageHours: view.ageHours,
      maxAgeHours: view.maxAgeHours,
      missedScheduledRuns: view.missedScheduledRuns,
      automatedRunsLast24h: view.automatedRunsLast24h,
      dispatchedRunsLast24h: view.dispatchedRunsLast24h,
      scheduledRunsLast24h: view.scheduledRunsLast24h,
      required: view.scheduledRunsRequired24h,
      scheduledAttested: view.scheduledAttested,
      dispatchedAttested: view.dispatchedAttested,
      dispatchedRunId: view.dispatchedRunId,
      cadence: {
        state: view.cadence.state,
        warning: view.cadence.warning,
        overdue: view.cadence.overdue,
        lastVerifiedAt: view.cadence.lastVerifiedAt,
        ageHours: view.cadence.ageHours,
        warningAfterHours: view.cadence.warningAfterHours,
        overdueAfterHours: view.cadence.overdueAfterHours,
      },
    };
  } catch {
    return { available: false, reason: 'The backup freshness check could not run.' };
  }
}

const platformOperationsController = {
  /** Health-only read for READ_ONLY auditors; contains no cross-tenant metrics. */
  async status(_req: PlatformRequest, res: Response) {
    const build = buildInfo();
    const counters = operationalCounters();
    const infrastructure = await getPlatformInfrastructure();
    const backup = await readBackupSummary();
    res.setHeader('Cache-Control', 'no-store');
    return res.json({
      metricsAvailable: false,
      backup,
      service: {
        status: 'ok',
        database: getDatabaseState(),
        environment: env.nodeEnv,
        commit: build.commit,
        uptimeSeconds: build.uptimeSeconds,
        counters: {
          responsesSinceBoot: counters.responses,
          serverErrorsSinceBoot: counters.serverErrors,
          lastServerErrorAt: counters.lastServerErrorAt,
        },
      },
      infrastructure,
    });
  },

  async summary(req: PlatformRequest, res: Response) {
    const parsed = parseOperationsDays(req.query.days);
    if (parsed.problem) throwValidation([{ field: 'days', message: parsed.problem }]);

    const [report, extras, infrastructure] = await Promise.all([
      getPlatformOperationsSummary({ days: parsed.days }),
      getPlatformMonitoringExtras({ days: parsed.days }),
      getPlatformInfrastructure(),
    ]);
    const build = buildInfo();
    const counters = operationalCounters();

    await recordPlatformAudit({
      action: PLATFORM_AUDIT_ACTIONS.OPERATIONS_READ,
      outcome: PLATFORM_AUDIT_OUTCOMES.SUCCESS,
      actor: {
        adminId: req.platformAdmin!.id,
        email: req.platformAdmin!.email,
        role: req.platformAdmin!.role,
      },
      capability: 'platform.metrics.read',
      metadata: { days: parsed.days },
      req,
    });

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ...report,
      metricsAvailable: true,
      platform: {
        ...report.platform,
        businesses: {
          ...report.platform.businesses,
          newInWindow: extras.businesses.newInWindow,
        },
      },
      support: extras.support,
      inventory: extras.inventory,
      security: extras.security,
      infrastructure,
      backup: await readBackupSummary(),
      service: {
        status: 'ok',
        database: getDatabaseState(),
        environment: env.nodeEnv,
        commit: build.commit,
        uptimeSeconds: build.uptimeSeconds,
        counters: {
          responsesSinceBoot: counters.responses,
          serverErrorsSinceBoot: counters.serverErrors,
          lastServerErrorAt: counters.lastServerErrorAt,
        },
      },
    });
  },
};

export default platformOperationsController;
