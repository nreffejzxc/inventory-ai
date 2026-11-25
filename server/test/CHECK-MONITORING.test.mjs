import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  assessAlertRouting,
  assessDatabaseSignals,
  assessPublicEndpoints,
  exitCodeFor,
  parseMonitoringArgs,
} from '../scripts/check-monitoring.mjs';

const HOUR = 60 * 60_000;

function healthyProbes(overrides = {}) {
  return {
    health: {
      status: 200,
      body: {
        status: 'ok',
        db: 'connected',
        environment: 'production',
        commit: 'abc1234',
        uptimeSeconds: 60,
        counters: {
          responses: 10,
          serverErrors: 0,
          lastServerErrorAt: null,
        },
      },
    },
    ready: { status: 200, body: { ready: true } },
    live: { status: 200, body: { status: 'ok' } },
    integrity: {
      status: 200,
      body: { fresh: true, state: 'UNCHANGED', ageSeconds: 60 },
    },
    ...overrides,
  };
}

function routing(overrides = {}) {
  return {
    enabled: true,
    minSeverity: 'P3',
    repeatMs: 6 * HOUR,
    recipients: [{ address: 'owner@example.test', roles: ['owner'] }],
    problems: [],
    ...overrides,
  };
}

function emptyAudit() {
  return {
    outbox: { counts: { FAILED: 0 } },
    failedOverdue: { count: 0 },
    failedAttempts: { atLeast3: 0, atLeast6: 0 },
    unmarked: { overdue: 0 },
  };
}

test('★ argument parsing is explicit and refuses an unsafe combination', () => {
  const defaults = parseMonitoringArgs([]);
  assert.equal(defaults.baseUrl, 'https://ai-inventory-l1mi.onrender.com');
  assert.equal(defaults.format, 'text');
  assert.equal(defaults.withDb, false);
  assert.deepEqual(defaults.problems, []);

  const full = parseMonitoringArgs([
    '--with-db',
    '--with-production',
    '--brevo',
    '--expected-sha=abc1234',
    '--base-url=https://example.test/',
    '--timeout-ms=5000',
    '--format=json',
  ]);
  assert.equal(full.baseUrl, 'https://example.test');
  assert.equal(full.expectedSha, 'abc1234');
  assert.equal(full.withProduction, true);
  assert.equal(full.brevo, true);
  assert.equal(full.format, 'json');
  assert.equal(full.timeoutMs, 5000);
  assert.deepEqual(full.problems, []);

  assert.equal(
    parseMonitoringArgs(['--with-production']).problems.some((problem) =>
      problem.includes('requires --with-db'),
    ),
    true,
  );
  assert.equal(parseMonitoringArgs(['--format=xml']).problems.length, 1);
  assert.equal(parseMonitoringArgs(['--expected-sha=nope']).problems.length, 1);
  assert.equal(parseMonitoringArgs(['--timeout-ms=10']).problems.length, 1);
  assert.equal(parseMonitoringArgs(['--unknown']).problems.length, 1);
  assert.equal(parseMonitoringArgs(['--base-url=file:///etc/passwd']).problems.length, 1);
});

test('a healthy public surface has no finding and names only safe fields', () => {
  const result = assessPublicEndpoints(healthyProbes());
  assert.deepEqual(result.findings, []);
  assert.deepEqual(result.failures, []);
  assert.equal(result.details.health.status, 200);
  assert.equal(result.details.health.db, 'connected');
  assert.equal(result.details.integrity.fresh, true);
  assert.equal(JSON.stringify(result.details).includes('@'), false);
});

test('a reachable but wrong public posture is a finding, not a pass', () => {
  const result = assessPublicEndpoints(
    healthyProbes({
      health: {
        status: 200,
        body: {
          status: 'ok',
          db: 'disconnected',
          environment: 'development',
          commit: 'deadbee',
          counters: { responses: 1, serverErrors: 0 },
        },
      },
      ready: { status: 503, body: { ready: false } },
      integrity: { status: 200, body: { fresh: false, state: 'STALE' } },
    }),
    { expectedSha: 'abc1234', requireProduction: true },
  );
  assert.equal(result.failures.length, 0);
  assert.equal(
    result.findings.some((finding) => finding.includes('db=disconnected')),
    true,
  );
  assert.equal(
    result.findings.some((finding) => finding.includes('environment=development')),
    true,
  );
  assert.equal(
    result.findings.some((finding) => finding.includes('serving commit')),
    true,
  );
  assert.equal(
    result.findings.some((finding) => finding.includes('/api/health/ready answered 503')),
    true,
  );
  assert.equal(
    result.findings.some((finding) => finding.includes('not fresh')),
    true,
  );
});

test('an unreachable probe is not checked, never a silent pass', () => {
  const result = assessPublicEndpoints(
    healthyProbes({ health: { error: 'TimeoutError' } }),
  );
  assert.equal(result.failures.length, 1);
  assert.match(result.failures[0], /health could not be reached/);
  assert.equal(result.details.health.reachable, false);
});

test('routing reports a missing channel, invalid configuration and missing mail', () => {
  const healthy = assessAlertRouting(routing(), {
    mailConfigured: true,
    provider: 'brevo',
  });
  assert.deepEqual(healthy.findings, []);
  assert.equal(healthy.details.recipientCount, 1);
  assert.deepEqual(healthy.details.roles, ['owner']);
  assert.equal(JSON.stringify(healthy.details).includes('owner@example.test'), false);

  const absent = assessAlertRouting(
    routing({ enabled: false, recipients: [] }),
    { mailConfigured: false, provider: null },
  );
  assert.equal(absent.findings.some((finding) => finding.includes('disabled')), true);
  assert.equal(
    absent.findings.some((finding) => finding.includes('no audit-alert recipient')),
    true,
  );

  const invalid = assessAlertRouting(
    routing({
      problems: [
        {
          variable: 'AUDIT_ALERT_OWNER_EMAIL',
          message: 'AUDIT_ALERT_OWNER_EMAIL is not a valid email address; that recipient will not receive audit alerts.',
        },
      ],
    }),
    { mailConfigured: false, provider: null },
  );
  assert.equal(
    invalid.findings.some((finding) => finding.includes('not a valid email address')),
    true,
  );
  assert.equal(
    invalid.findings.some((finding) => finding.includes('mail provider is not usable')),
    true,
  );
});

test('a quiet durable state has no finding', () => {
  const result = assessDatabaseSignals({
    auditHealth: emptyAudit(),
    alertState: null,
    deliveryCounts: {},
    errors: { last5m: 0 },
    ai: { turns15m: 0 },
    platform: {},
    indexReadiness: { ready: true, failures: [] },
  });
  assert.deepEqual(result.findings, []);
  assert.deepEqual(result.failures, []);
  assert.equal(result.details.deliveries.failed, 0);
});

test('each documented durable signal produces one bounded finding', () => {
  const result = assessDatabaseSignals({
    auditHealth: {
      outbox: { counts: { FAILED: 3 } },
      failedOverdue: { count: 1, oldestAgeMs: 61 * 60_000 },
      failedAttempts: { atLeast3: 1, atLeast6: 0 },
      unmarked: { overdue: 0 },
    },
    alertState: { retryAttempts: 2, lastErrorCode: 'MAIL_UNAVAILABLE' },
    deliveryCounts: { FAILED: 1 },
    errors: { last5m: 2, last15m: 2, last24h: 4 },
    ai: {
      turns15m: 10,
      failed15m: 3,
      p95Ms15m: 4000,
      p95Ms7d: 1000,
      costTodayUsd: 2.5,
      unknownCostTurnsToday: 0,
    },
    platform: {
      highRisk: [{ action: 'platform.admin.created', count: 2 }],
      loginFailed15m: 5,
      mfaFailed15m: 5,
      denied15m: 20,
    },
    indexReadiness: {
      ready: false,
      failures: [{ name: 'audit_alert_delivery_event_recipient', reason: 'missing' }],
    },
    dailyBudgetUsd: 2,
  });

  for (const expected of [
    'audit outbox P2',
    'last failed with MAIL_UNAVAILABLE',
    '1 audit alert delivery row(s) failed',
    '2 server errors in the last 5 minutes',
    'AI failure rate',
    'AI p95 latency',
    'daily budget',
    'high-risk platform audit event(s)',
    'platform login failures',
    'platform MFA failures',
    'platform access denials',
    'required indexes are not ready',
  ]) {
    assert.equal(
      result.findings.some((finding) => finding.includes(expected)),
      true,
      `missing finding: ${expected}`,
    );
  }
  assert.equal(result.findings.length, 12);
});

test('the AI ratio needs a minimum sample and the budget is optional', () => {
  const oneFailure = assessDatabaseSignals({
    auditHealth: emptyAudit(),
    ai: { turns15m: 1, failed15m: 1 },
    platform: {},
  });
  assert.equal(
    oneFailure.findings.some((finding) => finding.includes('AI failure rate')),
    false,
  );

  const noBudget = assessDatabaseSignals({
    auditHealth: emptyAudit(),
    ai: { turns15m: 10, costTodayUsd: 500 },
    platform: {},
    dailyBudgetUsd: null,
  });
  assert.equal(
    noBudget.findings.some((finding) => finding.includes('daily budget')),
    false,
  );
  assert.equal(noBudget.details.ai.dailyBudgetUsd, null);
});

test('the exit contract keeps findings distinct from not-checked', () => {
  assert.equal(exitCodeFor({ findings: [], failures: [] }), 0);
  assert.equal(exitCodeFor({ findings: ['attention'], failures: [] }), 1);
  assert.equal(exitCodeFor({ findings: ['attention'], failures: ['not checked'] }), 2);
  assert.equal(exitCodeFor({ findings: [], failures: ['not checked'] }), 2);
});

test('★ the command is source-guarded to read only and never print an address', () => {
  const source = readFileSync(
    new URL('../scripts/check-monitoring.mjs', import.meta.url),
    'utf8',
  );
  for (const forbidden of [
    'sendAuditAlertEmail',
    'sendOperationalAlertEmail',
    'dispatchAuditAlert',
    '.insertOne(',
    '.updateOne(',
    '.deleteOne(',
    '.createIndex(',
    "method: 'POST'",
    'method: "POST"',
  ]) {
    assert.equal(
      source.includes(forbidden),
      false,
      `check-monitoring must not contain ${forbidden}`,
    );
  }
  assert.equal(source.includes("method: 'GET'"), true);
  assert.equal(source.includes('AUDIT_ALERT_OWNER_EMAIL'), false);
});
