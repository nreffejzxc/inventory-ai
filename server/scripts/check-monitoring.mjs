#!/usr/bin/env node

/**
 * Read-only monitoring status.
 *
 * WHY THIS EXISTS. The project has several monitors, but no single command answers "is the
 * monitoring itself working, and would any documented alert fire right now?". The public health
 * probes, the audit-alert routing, the durable outbox/alert state, durable 5xx rows, AI turn
 * metrics, platform security events and the required indexes were each readable only through a
 * different command or screen. This gathers the same facts without changing any of them.
 *
 * WHAT IT NEVER DOES.
 *   - no email, no GitHub issue and no provider POST;
 *   - no database write, index creation, retry or repair;
 *   - no address, key, token, tenant id, user id or request body is printed.
 *
 * WHAT IT CANNOT SEE. UptimeRobot's monitor configuration, its contact list and its delivery
 * history live outside this repository; GitHub's schedule history and Render's environment are
 * likewise external. Those are named as unverified rather than inferred from a healthy endpoint.
 *
 * USAGE
 *   npm run check:monitoring
 *   npm run check:monitoring -- --with-db --with-production
 *   npm run check:monitoring -- --brevo --format=json
 *
 * EXIT CODES
 *   0  every requested check passed
 *   1  a requested check found something that needs attention
 *   2  at least one requested check could not run, or the arguments were unusable
 */

import './lib/load-server-env.mjs';

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import mongoose from 'mongoose';

import env, { DATABASE_NAMES } from '../src/config/env.ts';
import { checkRequiredIndexes } from '../src/config/indexReadiness.ts';
import { PLATFORM_AUDIT_ACTIONS } from '../src/constants/platformAudit.ts';
import AiTurnMetric from '../src/models/aiTurnMetric.model.ts';
import AuditAlertDelivery from '../src/models/auditAlertDelivery.model.ts';
import AuditAlertState, {
  AUDIT_ALERT_STATE_ID,
} from '../src/models/auditAlertState.model.ts';
import OpsErrorEvent from '../src/models/opsErrorEvent.model.ts';
import PlatformAuditLog from '../src/models/platformAuditLog.model.ts';
import { monitorAuditHealth } from '../src/services/auditHealth.service.ts';
import {
  auditAlertConfig,
  auditAlertConfigurationLine,
  evaluateAuditAlert,
} from '../src/services/auditAlert.service.ts';
import { isMailConfigured, mailProviderName } from '../src/services/mail/index.ts';
import { runBrevoCheck } from './check-brevo.mjs';
import { databasesToCheck } from './seed/lib.mjs';

const DEFAULT_BASE_URL = 'https://ai-inventory-l1mi.onrender.com';
const DEFAULT_TIMEOUT_MS = 15_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const HIGH_RISK_ACTIONS = Object.freeze([
  PLATFORM_AUDIT_ACTIONS.ADMIN_CREATED,
  PLATFORM_AUDIT_ACTIONS.ADMIN_DELETED,
  PLATFORM_AUDIT_ACTIONS.ADMIN_STATUS_CHANGED,
  PLATFORM_AUDIT_ACTIONS.ADMIN_BREAK_GLASS_RESET,
  PLATFORM_AUDIT_ACTIONS.WEBAUTHN_REGISTERED,
  PLATFORM_AUDIT_ACTIONS.WEBAUTHN_KEY_REMOVED,
  PLATFORM_AUDIT_ACTIONS.RECOVERY_CODE_SUCCEEDED,
  PLATFORM_AUDIT_ACTIONS.PASSWORD_CHANGED,
]);

const MFA_FAILURE_ACTIONS = Object.freeze([
  PLATFORM_AUDIT_ACTIONS.MFA_FAILED,
  PLATFORM_AUDIT_ACTIONS.RECOVERY_CODE_FAILED,
  PLATFORM_AUDIT_ACTIONS.WEBAUTHN_LOGIN_FAILED,
]);

export const MONITORING_THRESHOLDS = Object.freeze({
  serverErrors5m: 2,
  aiFailedRatio: 0.1,
  aiMinimumTurns: 5,
  aiLatencyFactor: 2,
  platformLoginFailures15m: 5,
  platformMfaFailures15m: 5,
  platformDenied15m: 20,
});

const USAGE = `Read-only monitoring status.

Usage:
  npm run check:monitoring [options]

Options:
  --base-url=<url>         public origin to probe (default ${DEFAULT_BASE_URL})
  --expected-sha=<sha>     require /api/health commit to equal this merged SHA
  --with-db                inspect durable monitoring state (read-only)
  --with-production        with --with-db, read the production database
  --brevo                  run the read-only Brevo auth/sender/credit preflight
  --timeout-ms=<n>         per public request timeout (default ${DEFAULT_TIMEOUT_MS})
  --format=<text|json>     output shape (default text)
  --help                   this text

The command never writes, sends mail, retries an alert or creates an index. It does
not print an address, key, token, tenant id or user id.
`;

function safeErrorName(err) {
  const name = err && typeof err.name === 'string' ? err.name.trim() : '';
  return /^[A-Za-z0-9_.-]{1,80}$/.test(name) ? name : 'Error';
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function integer(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.trunc(number) : 0;
}

function iso(value) {
  return value instanceof Date && !Number.isNaN(value.getTime())
    ? value.toISOString()
    : null;
}

function countOf(rows) {
  return integer(Array.isArray(rows) ? rows[0]?.count : 0);
}

/**
 * Parse the command line. Pure, so every refusal is testable without a process.
 */
export function parseMonitoringArgs(argv = process.argv.slice(2)) {
  const args = {
    baseUrl: DEFAULT_BASE_URL,
    expectedSha: null,
    withDb: false,
    withProduction: false,
    brevo: false,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    format: 'text',
    help: false,
    problems: [],
  };

  for (const raw of argv) {
    if (raw === '--with-db') args.withDb = true;
    else if (raw === '--with-production') args.withProduction = true;
    else if (raw === '--brevo') args.brevo = true;
    else if (raw === '--help' || raw === '-h') args.help = true;
    else if (raw.startsWith('--base-url=')) {
      const value = raw.slice('--base-url='.length).trim().replace(/\/+$/, '');
      try {
        const parsed = new URL(value);
        if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.host) {
          throw new Error('unsupported');
        }
        args.baseUrl = parsed.origin;
      } catch {
        args.problems.push('--base-url must be an http(s) origin');
      }
    } else if (raw.startsWith('--expected-sha=')) {
      const value = raw.slice('--expected-sha='.length).trim().toLowerCase();
      if (!/^[0-9a-f]{7,40}$/.test(value)) {
        args.problems.push('--expected-sha must be 7 to 40 hexadecimal characters');
      } else {
        args.expectedSha = value;
      }
    } else if (raw.startsWith('--timeout-ms=')) {
      const value = Number(raw.slice('--timeout-ms='.length));
      if (!Number.isInteger(value) || value < 1_000 || value > 120_000) {
        args.problems.push('--timeout-ms must be an integer from 1000 to 120000');
      } else {
        args.timeoutMs = value;
      }
    } else if (raw.startsWith('--format=')) {
      const value = raw.slice('--format='.length).trim();
      if (!['text', 'json'].includes(value)) args.problems.push('--format must be text or json');
      else args.format = value;
    } else {
      args.problems.push(`unknown argument: ${raw}`);
    }
  }

  if (args.withProduction && !args.withDb) {
    args.problems.push('--with-production requires --with-db');
  }
  return args;
}

async function fetchJson(url, timeoutMs, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    let body = null;
    try {
      body = await response.json();
    } catch {
      // A non-JSON answer is reported by status only; the body is never printed.
    }
    return { status: response.status, ok: response.ok, body };
  } catch (err) {
    return { error: safeErrorName(err) };
  }
}

/**
 * Evaluate the four public probes. A reachable endpoint with the wrong posture, database state
 * or integrity heartbeat is a finding, not a pass: this is exactly what the external watch must
 * be able to distinguish.
 */
export function assessPublicEndpoints(
  { health, ready, live, integrity },
  { expectedSha = null, requireProduction = true } = {},
) {
  const findings = [];
  const failures = [];

  if (!health || health.error) {
    failures.push(`health could not be reached${health?.error ? ` (${health.error})` : ''}`);
  } else {
    if (health.status !== 200) findings.push(`/api/health answered ${health.status}`);
    if (health.body?.status !== 'ok') findings.push('/api/health did not report status=ok');
    if (health.body?.db !== 'connected') {
      findings.push(`/api/health reported db=${text(health.body?.db) || 'missing'}`);
    }
    if (requireProduction && health.body?.environment !== 'production') {
      findings.push(
        `/api/health reported environment=${text(health.body?.environment) || 'missing'}`,
      );
    }
    if (expectedSha && text(health.body?.commit).toLowerCase() !== expectedSha.toLowerCase()) {
      findings.push('the serving commit does not match the expected SHA');
    }
  }

  for (const [name, result] of [
    ['ready', ready],
    ['live', live],
    ['integrity', integrity],
  ]) {
    if (!result || result.error) {
      failures.push(`${name} could not be reached${result?.error ? ` (${result.error})` : ''}`);
    } else if (result.status !== 200) {
      findings.push(`/api/health/${name} answered ${result.status}`);
    }
  }

  if (integrity && !integrity.error && integrity.body?.fresh !== true) {
    findings.push(
      `/api/health/integrity is not fresh (state=${text(integrity.body?.state) || 'missing'})`,
    );
  }

  const counters = health?.body?.counters ?? {};
  return {
    findings,
    failures,
    details: {
      health: health?.error
        ? { reachable: false, error: health.error }
        : {
            reachable: true,
            status: health?.status ?? null,
            statusField: text(health?.body?.status) || null,
            db: text(health?.body?.db) || null,
            environment: text(health?.body?.environment) || null,
            commit: text(health?.body?.commit) || null,
            uptimeSeconds: integer(health?.body?.uptimeSeconds),
            responses: integer(counters.responses),
            serverErrorsSinceBoot: integer(counters.serverErrors),
            lastServerErrorAt: text(counters.lastServerErrorAt) || null,
          },
      ready: ready?.error ? { reachable: false, error: ready.error } : { status: ready?.status ?? null },
      live: live?.error ? { reachable: false, error: live.error } : { status: live?.status ?? null },
      integrity: integrity?.error
        ? { reachable: false, error: integrity.error }
        : {
            status: integrity?.status ?? null,
            state: text(integrity?.body?.state) || null,
            fresh: integrity?.body?.fresh === true,
            ageSeconds: integrity?.body?.ageSeconds ?? null,
            lastCheckedAt: text(integrity?.body?.lastCheckedAt) || null,
          },
      expectedSha,
    },
  };
}

/**
 * Evaluate the audit-alert routing configuration. The configuration object contains addresses,
 * so only role names and counts leave this function.
 */
export function assessAlertRouting(config, { mailConfigured, provider }) {
  const findings = [];
  const roles = [...new Set(config.recipients.flatMap((recipient) => recipient.roles))];

  if (!config.enabled) {
    findings.push('audit alerts are disabled; the log is the only channel');
  }
  if (config.recipients.length === 0) {
    findings.push('no audit-alert recipient is configured; the log is the only channel');
  }
  for (const problem of config.problems) findings.push(problem.message);
  if (config.recipients.length > 0 && !mailConfigured) {
    findings.push('recipients are configured but the mail provider is not usable');
  }

  return {
    findings,
    failures: [],
    details: {
      enabled: config.enabled,
      recipientCount: config.recipients.length,
      roles,
      minSeverity: config.minSeverity,
      repeatHours: Number((config.repeatMs / HOUR).toFixed(1)),
      mailConfigured: Boolean(mailConfigured),
      provider: provider || null,
      line: auditAlertConfigurationLine(config),
    },
  };
}

function highRiskTotal(rows) {
  return (Array.isArray(rows) ? rows : []).reduce(
    (total, row) => total + integer(row?.count),
    0,
  );
}

/**
 * Evaluate durable signals. Pure: every input is a value the database reader assembled, so the
 * thresholds and wording are testable without a connection.
 */
export function assessDatabaseSignals({
  auditHealth,
  alertState = null,
  deliveryCounts = {},
  errors = {},
  ai = {},
  platform = {},
  indexReadiness = null,
  dailyBudgetUsd = null,
}) {
  const findings = [];
  const failures = [];

  const auditEvaluation = auditHealth ? evaluateAuditAlert(auditHealth) : null;
  if (!auditHealth) {
    failures.push('the audit-outbox health snapshot was not collected');
  } else if (auditEvaluation?.severity) {
    findings.push(
      `audit outbox ${auditEvaluation.severity}: ${
        auditEvaluation.reasons.join(' ') || 'a threshold was crossed'
      }`,
    );
  }

  if (alertState?.lastErrorCode) {
    findings.push(
      `the audit alert channel last failed with ${text(alertState.lastErrorCode)} ` +
        `(retry attempts: ${integer(alertState.retryAttempts)})`,
    );
  } else if (integer(alertState?.retryAttempts) > 0) {
    findings.push(
      `the audit alert channel has ${integer(alertState.retryAttempts)} pending retry attempt(s)`,
    );
  }

  const failedDeliveries = integer(deliveryCounts.FAILED);
  if (failedDeliveries > 0) {
    findings.push(
      `${failedDeliveries} audit alert delivery row(s) failed in the last 7 days`,
    );
  }

  if (integer(errors.last5m) >= MONITORING_THRESHOLDS.serverErrors5m) {
    findings.push(
      `${integer(errors.last5m)} server errors in the last 5 minutes ` +
        `(threshold ${MONITORING_THRESHOLDS.serverErrors5m})`,
    );
  }

  const turns = integer(ai.turns15m);
  const failedTurns = integer(ai.failed15m);
  if (turns >= MONITORING_THRESHOLDS.aiMinimumTurns) {
    const ratio = failedTurns / turns;
    if (ratio > MONITORING_THRESHOLDS.aiFailedRatio) {
      findings.push(
        `AI failure rate ${(ratio * 100).toFixed(1)}% over ${turns} turn(s) in 15 minutes`,
      );
    }
  }
  if (
    Number.isFinite(ai.p95Ms15m) &&
    Number.isFinite(ai.p95Ms7d) &&
    ai.p95Ms7d > 0 &&
    ai.p95Ms15m > ai.p95Ms7d * MONITORING_THRESHOLDS.aiLatencyFactor
  ) {
    findings.push(
      `AI p95 latency ${Math.round(ai.p95Ms15m)}ms is more than ` +
        `${MONITORING_THRESHOLDS.aiLatencyFactor}x the 7-day p95`,
    );
  }

  const cost = Number(ai.costTodayUsd);
  if (dailyBudgetUsd != null && Number.isFinite(cost) && cost >= dailyBudgetUsd) {
    findings.push(
      `provider-reported AI cost today $${cost.toFixed(4)} reached the ` +
        `$${dailyBudgetUsd.toFixed(2)} daily budget`,
    );
  }

  const risky = highRiskTotal(platform.highRisk);
  if (risky > 0) {
    findings.push(
      `${risky} high-risk platform audit event(s) in the last 24 hours`,
    );
  }
  if (integer(platform.loginFailed15m) >= MONITORING_THRESHOLDS.platformLoginFailures15m) {
    findings.push(
      `${integer(platform.loginFailed15m)} platform login failures in 15 minutes`,
    );
  }
  if (integer(platform.mfaFailed15m) >= MONITORING_THRESHOLDS.platformMfaFailures15m) {
    findings.push(`${integer(platform.mfaFailed15m)} platform MFA failures in 15 minutes`);
  }
  if (integer(platform.denied15m) >= MONITORING_THRESHOLDS.platformDenied15m) {
    findings.push(`${integer(platform.denied15m)} platform access denials in 15 minutes`);
  }

  if (indexReadiness && indexReadiness.ready !== true) {
    const reasons = Array.isArray(indexReadiness.failures)
      ? indexReadiness.failures.map((failure) => failure.reason).filter(Boolean)
      : [];
    findings.push(
      `required indexes are not ready${reasons.length ? `: ${reasons.join('; ')}` : ''}`,
    );
  }

  return {
    findings,
    failures,
    details: {
      audit: auditHealth && auditEvaluation
        ? {
            severity: auditEvaluation.severity,
            failed: integer(auditHealth.outbox?.counts?.FAILED),
            failedOverdue: integer(auditHealth.failedOverdue?.count),
            failedAtLeast3: integer(auditHealth.failedAttempts?.atLeast3),
            failedAtLeast6: integer(auditHealth.failedAttempts?.atLeast6),
            unmarkedOverdue: integer(auditHealth.unmarked?.overdue),
          }
        : null,
      alertState: alertState
        ? {
            severity: text(alertState.severity) || null,
            eventType: text(alertState.eventType) || null,
            lastNotifiedAt: iso(alertState.lastNotifiedAt),
            lastAttemptAt: iso(alertState.lastAttemptAt),
            retryAttempts: integer(alertState.retryAttempts),
            nextAttemptAt: iso(alertState.nextAttemptAt),
            lastErrorCode: text(alertState.lastErrorCode) || null,
          }
        : null,
      deliveries: {
        pending: integer(deliveryCounts.PENDING),
        sending: integer(deliveryCounts.SENDING),
        accepted: integer(deliveryCounts.ACCEPTED),
        confirmed: integer(deliveryCounts.CONFIRMED),
        failed: failedDeliveries,
      },
      serverErrors: {
        last5m: integer(errors.last5m),
        last15m: integer(errors.last15m),
        last24h: integer(errors.last24h),
        latestAt: text(errors.latestAt) || null,
        latestStatus: integer(errors.latestStatus) || null,
      },
      ai: {
        turns15m: turns,
        failed15m: failedTurns,
        degraded15m: integer(ai.degraded15m),
        p95Ms15m: Number.isFinite(ai.p95Ms15m) ? Math.round(ai.p95Ms15m) : null,
        p95Ms7d: Number.isFinite(ai.p95Ms7d) ? Math.round(ai.p95Ms7d) : null,
        costTodayUsd: Number.isFinite(cost) ? Number(cost.toFixed(6)) : null,
        unknownCostTurnsToday: integer(ai.unknownCostTurnsToday),
        dailyBudgetUsd,
      },
      platform: {
        highRisk: Array.isArray(platform.highRisk)
          ? platform.highRisk
              .map((row) => ({
                action: text(row?.action),
                count: integer(row?.count),
              }))
              .filter((row) => row.action && row.count > 0)
          : [],
        loginFailed15m: integer(platform.loginFailed15m),
        mfaFailed15m: integer(platform.mfaFailed15m),
        denied15m: integer(platform.denied15m),
        latestAt: text(platform.latestAt) || null,
        latestAction: text(platform.latestAction) || null,
      },
      indexes: indexReadiness
        ? {
            ready: indexReadiness.ready === true,
            failures: Array.isArray(indexReadiness.failures)
              ? indexReadiness.failures.map((failure) => ({
                  name: text(failure?.name) || 'unknown',
                  reason: text(failure?.reason) || 'not ready',
                }))
              : [],
          }
        : null,
    },
  };
}

export function exitCodeFor({ findings = [], failures = [] } = {}) {
  if (failures.length > 0) return 2;
  if (findings.length > 0) return 1;
  return 0;
}

async function collectDatabaseSignals({ withProduction, now }) {
  if (!env.mongodbUri) {
    return { failure: 'MONGODB_URI is not set; no database signal was checked' };
  }

  const [database] = databasesToCheck({
    withProduction,
    databaseNames: DATABASE_NAMES,
  });
  if (database === DATABASE_NAMES.test) {
    return {
      failure:
        'this shell resolves the TEST database; point MONGODB_DB_NAME away from test ' +
        'or use --with-production',
    };
  }

  const since5m = new Date(now.getTime() - 5 * MINUTE);
  const since15m = new Date(now.getTime() - 15 * MINUTE);
  const since24h = new Date(now.getTime() - DAY);
  const since7d = new Date(now.getTime() - 7 * DAY);
  const startOfDay = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );

  try {
    await mongoose.connect(env.mongodbUri, {
      dbName: database,
      autoIndex: false,
      autoCreate: false,
      serverSelectionTimeoutMS: 8_000,
    });

    const [auditHealth, rawAlertState, deliveryRows, errorRows, aiRows, platformRows, indexes] =
      await Promise.all([
        monitorAuditHealth({ now }),
        AuditAlertState.findById(AUDIT_ALERT_STATE_ID).lean(),
        AuditAlertDelivery.aggregate([
          { $match: { createdAt: { $gte: since7d } } },
          { $group: { _id: '$status', count: { $sum: 1 } } },
        ]),
        OpsErrorEvent.aggregate([
          { $match: { occurredAt: { $gte: since24h } } },
          {
            $facet: {
              last5m: [{ $match: { occurredAt: { $gte: since5m } } }, { $count: 'count' }],
              last15m: [{ $match: { occurredAt: { $gte: since15m } } }, { $count: 'count' }],
              last24h: [{ $count: 'count' }],
              latest: [
                { $sort: { occurredAt: -1 } },
                { $limit: 1 },
                { $project: { _id: 0, occurredAt: 1, status: 1 } },
              ],
            },
          },
        ]),
        AiTurnMetric.aggregate([
          { $match: { completedAt: { $gte: since7d } } },
          {
            $facet: {
              window15m: [
                { $match: { completedAt: { $gte: since15m } } },
                {
                  $group: {
                    _id: null,
                    turns: { $sum: 1 },
                    failed: { $sum: { $cond: [{ $eq: ['$status', 'failed'] }, 1, 0] } },
                    degraded: { $sum: { $cond: [{ $eq: ['$status', 'degraded'] }, 1, 0] } },
                    p95: {
                      $percentile: {
                        input: '$durationMs',
                        p: [0.95],
                        method: 'approximate',
                      },
                    },
                  },
                },
              ],
              baseline7d: [
                {
                  $group: {
                    _id: null,
                    p95: {
                      $percentile: {
                        input: '$durationMs',
                        p: [0.95],
                        method: 'approximate',
                      },
                    },
                  },
                },
              ],
              todayCost: [
                { $match: { completedAt: { $gte: startOfDay } } },
                {
                  $group: {
                    _id: null,
                    cost: { $sum: { $ifNull: ['$providerCostUsd', 0] } },
                    turns: { $sum: 1 },
                    unknown: {
                      $sum: { $cond: [{ $eq: ['$costStatus', 'unknown'] }, 1, 0] },
                    },
                  },
                },
              ],
            },
          },
        ]),
        PlatformAuditLog.aggregate([
          { $match: { createdAt: { $gte: since24h } } },
          {
            $facet: {
              highRisk: [
                { $match: { action: { $in: HIGH_RISK_ACTIONS } } },
                { $group: { _id: '$action', count: { $sum: 1 } } },
                { $sort: { _id: 1 } },
              ],
              loginFailed15m: [
                {
                  $match: {
                    action: PLATFORM_AUDIT_ACTIONS.LOGIN_FAILED,
                    createdAt: { $gte: since15m },
                  },
                },
                { $count: 'count' },
              ],
              mfaFailed15m: [
                {
                  $match: {
                    action: { $in: MFA_FAILURE_ACTIONS },
                    createdAt: { $gte: since15m },
                  },
                },
                { $count: 'count' },
              ],
              denied15m: [
                { $match: { outcome: 'DENIED', createdAt: { $gte: since15m } } },
                { $count: 'count' },
              ],
              latest: [
                { $sort: { createdAt: -1 } },
                { $limit: 1 },
                { $project: { _id: 0, action: 1, createdAt: 1 } },
              ],
            },
          },
        ]),
        checkRequiredIndexes(),
      ]);

    const deliveryCounts = {};
    for (const row of deliveryRows) {
      if (typeof row?._id === 'string') deliveryCounts[row._id] = integer(row.count);
    }
    const errors = errorRows[0] ?? {};
    const latestError = errors.latest?.[0] ?? null;
    const ai = aiRows[0] ?? {};
    const window15m = ai.window15m?.[0] ?? null;
    const baseline7d = ai.baseline7d?.[0] ?? null;
    const todayCost = ai.todayCost?.[0] ?? null;
    const platform = platformRows[0] ?? {};
    const latestPlatform = platform.latest?.[0] ?? null;

    return {
      database,
      auditHealth,
      alertState: rawAlertState ?? null,
      deliveryCounts,
      errors: {
        last5m: countOf(errors.last5m),
        last15m: countOf(errors.last15m),
        last24h: countOf(errors.last24h),
        latestAt: iso(latestError?.occurredAt) ?? '',
        latestStatus: integer(latestError?.status),
      },
      ai: {
        turns15m: integer(window15m?.turns),
        failed15m: integer(window15m?.failed),
        degraded15m: integer(window15m?.degraded),
        p95Ms15m: Array.isArray(window15m?.p95) ? Number(window15m.p95[0]) : null,
        p95Ms7d: Array.isArray(baseline7d?.p95) ? Number(baseline7d.p95[0]) : null,
        costTodayUsd: Number(todayCost?.cost ?? 0),
        unknownCostTurnsToday: integer(todayCost?.unknown),
      },
      platform: {
        highRisk: Array.isArray(platform.highRisk)
          ? platform.highRisk.map((row) => ({ action: row._id, count: row.count }))
          : [],
        loginFailed15m: countOf(platform.loginFailed15m),
        mfaFailed15m: countOf(platform.mfaFailed15m),
        denied15m: countOf(platform.denied15m),
        latestAt: iso(latestPlatform?.createdAt) ?? '',
        latestAction: text(latestPlatform?.action),
      },
      indexReadiness: indexes,
    };
  } catch (err) {
    return {
      failure: `database signals could not be read (${safeErrorName(err)}); nothing was changed`,
    };
  } finally {
    try {
      await mongoose.disconnect();
    } catch {
      // The report is already decided; a failed disconnect changes nothing.
    }
  }
}

function budgetFromEnvironment() {
  const raw = text(process.env.AI_ALERT_DAILY_BUDGET_USD);
  if (!raw) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function formatText(report) {
  const lines = [];
  lines.push(
    `[monitoring] ${report.database?.database ? `database=${report.database.database} ` : ''}` +
      `base=${report.baseUrl}`,
  );

  const health = report.public.details.health;
  lines.push(
    `[monitoring] health  : ${
      health.reachable
        ? `OK — HTTP ${health.status} db=${health.db} environment=${health.environment} ` +
          `commit=${health.commit}`
        : `NOT CHECKED — ${health.error}`
    }`,
  );
  lines.push(
    `[monitoring] probes  : ready=${report.public.details.ready.status ?? 'n/a'} ` +
      `live=${report.public.details.live.status ?? 'n/a'} ` +
      `integrity=${report.public.details.integrity.status ?? 'n/a'} ` +
      `fresh=${report.public.details.integrity.fresh === true}`,
  );
  lines.push(
    `[monitoring] errors  : 5xx since boot=${health.serverErrorsSinceBoot ?? 'n/a'} ` +
      `last=${health.lastServerErrorAt ?? 'none'}`,
  );
  lines.push(`[monitoring] routing : ${report.routing.details.line}`);
  lines.push(
    `[monitoring] mail    : provider=${report.routing.details.provider || 'none'} ` +
      `configured=${report.routing.details.mailConfigured}`,
  );

  if (report.database?.details) {
    const details = report.database.details;
    lines.push(
      `[monitoring] outbox  : failed=${details.audit?.failed ?? 'n/a'} ` +
        `overdue=${details.audit?.failedOverdue ?? 'n/a'} ` +
        `attempts3=${details.audit?.failedAtLeast3 ?? 'n/a'} ` +
        `attempts6=${details.audit?.failedAtLeast6 ?? 'n/a'} ` +
        `severity=${details.audit?.severity ?? 'none'}`,
    );
    lines.push(
      `[monitoring] alerts  : failedRows=${details.deliveries.failed} ` +
        `accepted=${details.deliveries.accepted} retryAttempts=${details.alertState?.retryAttempts ?? 0}`,
    );
    lines.push(
      `[monitoring] 5xx     : 5m=${details.serverErrors.last5m} ` +
        `15m=${details.serverErrors.last15m} 24h=${details.serverErrors.last24h}`,
    );
    lines.push(
      `[monitoring] ai      : turns15m=${details.ai.turns15m} ` +
        `failed15m=${details.ai.failed15m} p95_15m=${details.ai.p95Ms15m ?? 'n/a'} ` +
        `p95_7d=${details.ai.p95Ms7d ?? 'n/a'} costToday=$${details.ai.costTodayUsd ?? 'n/a'}`,
    );
    lines.push(
      `[monitoring] security: highRisk24h=${details.platform.highRisk.reduce(
        (total, row) => total + row.count,
        0,
      )} loginFailed15m=${details.platform.loginFailed15m} ` +
        `mfaFailed15m=${details.platform.mfaFailed15m} denied15m=${details.platform.denied15m}`,
    );
    lines.push(
      `[monitoring] indexes : ${details.indexes.ready ? 'READY' : 'NOT READY'}` +
        (details.indexes.ready
          ? ''
          : ` — ${details.indexes.failures.map((failure) => failure.reason).join('; ')}`),
    );
  } else if (report.database?.failure) {
    lines.push(`[monitoring] database: NOT CHECKED — ${report.database.failure}`);
  }

  if (report.brevo) {
    lines.push('[monitoring] brevo   :');
    for (const line of report.brevo.lines) lines.push(`  ${line}`);
  }

  if (report.findings.length > 0) {
    lines.push('', 'Attention:');
    for (const finding of report.findings) lines.push(`  - ${finding}`);
  }
  if (report.failures.length > 0) {
    lines.push('', 'Not checked:');
    for (const failure of report.failures) lines.push(`  - ${failure}`);
  }

  const status =
    report.failures.length > 0
      ? 'NOT CHECKED'
      : report.findings.length > 0
        ? 'ATTENTION'
        : 'OK';
  lines.push(
    '',
    `result: ${status} — ${report.findings.length} finding(s), ` +
      `${report.failures.length} not-checked`,
  );
  return lines.join('\n');
}

export async function runMonitoringCheck(args, { fetchImpl = fetch } = {}) {
  const now = new Date();
  const requireProduction = args.baseUrl === DEFAULT_BASE_URL;

  const [health, ready, live, integrity] = await Promise.all(
    ['/api/health', '/api/health/ready', '/api/health/live', '/api/health/integrity'].map(
      (path) => fetchJson(`${args.baseUrl}${path}`, args.timeoutMs, fetchImpl),
    ),
  );

  const publicResult = assessPublicEndpoints(
    { health, ready, live, integrity },
    { expectedSha: args.expectedSha, requireProduction },
  );

  const config = auditAlertConfig();
  const routingResult = assessAlertRouting(config, {
    mailConfigured: isMailConfigured(),
    provider: mailProviderName(),
  });

  let database = null;
  let findings = [...publicResult.findings, ...routingResult.findings];
  let failures = [...publicResult.failures, ...routingResult.failures];

  if (args.withDb) {
    const dbSignals = await collectDatabaseSignals({
      withProduction: args.withProduction,
      now,
    });
    if (dbSignals.failure) {
      database = { failure: dbSignals.failure };
      failures.push(dbSignals.failure);
    } else {
      const dbResult = assessDatabaseSignals({
        ...dbSignals,
        dailyBudgetUsd: budgetFromEnvironment(),
      });
      findings = findings.concat(dbResult.findings);
      failures = failures.concat(dbResult.failures);
      // Only the sanitized details leave this command; raw Mongo documents do not.
      database = { database: dbSignals.database, details: dbResult.details };
    }
  }

  let brevo = null;
  if (args.brevo) {
    brevo = await runBrevoCheck();
    if (brevo.exitCode !== 0) {
      failures.push('the Brevo preflight did not verify every check');
    }
  }

  return {
    generatedAt: now.toISOString(),
    mode: 'read-only',
    baseUrl: args.baseUrl,
    public: publicResult,
    routing: routingResult,
    database,
    brevo,
    findings,
    failures,
  };
}

async function main() {
  const args = parseMonitoringArgs();
  if (args.help) {
    console.log(USAGE);
    return 0;
  }
  if (args.problems.length > 0) {
    console.error(`[monitoring] invalid arguments:\n  ${args.problems.join('\n  ')}`);
    return 2;
  }

  const report = await runMonitoringCheck(args);
  if (args.format === 'json') {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    console.log(formatText(report));
  }
  return exitCodeFor(report);
}

const invokedDirectly =
  process.argv[1] != null &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  main()
    .then((code) => {
      if (code !== 0) process.exitCode = code;
    })
    .catch((err) => {
      console.error(
        `[monitoring] NOT CHECKED — ${safeErrorName(err)}; no secret or address is printed.`,
      );
      process.exitCode = 2;
    });
}

export default {
  MONITORING_THRESHOLDS,
  assessAlertRouting,
  assessDatabaseSignals,
  assessPublicEndpoints,
  exitCodeFor,
  parseMonitoringArgs,
  runMonitoringCheck,
};
