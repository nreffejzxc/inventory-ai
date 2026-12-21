// The backup schedule the console reports, and the retention policy it states.
//
// WHY THESE ARE PURE TESTS. The console used to show the laptop's Windows task as "the schedule"
// and its own copy of the retention number as "the policy". Both were wrong in a way no unit test
// could see, because neither was read from the thing that actually runs. These tests pin the two
// readers that replaced them: the cron in the workflow file, and the one retention module the
// runner and the console share.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

import {
  nextScheduledRun,
  observedCadence,
  parseCron,
  readWorkflowSchedule,
} from '../src/services/backupSchedule.service.ts';
import {
  DEFAULT_BACKUP_CADENCE_OVERDUE_HOURS,
  DEFAULT_BACKUP_CADENCE_WARNING_HOURS,
  computeBackupCadence,
  readBackupFreshness,
} from '../src/services/backupFreshness.service.ts';
import {
  RETENTION_MAX_AGE_DAYS,
  RETENTION_NOTE,
  RETENTION_RECENT,
} from '../scripts/backup/retentionPolicy.mjs';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(serverRoot, '..');

const verified = (overrides = {}) => ({
  outcome: 'SUCCESS',
  offsite: 'verified',
  archive: 'inventoryai_prod_db-20261209T030000Z.tar.gz.gpg',
  sha256: 'b'.repeat(64),
  ...overrides,
});

describe('cron parsing', () => {
  it('reads a six-hourly cron as four fires a day', () => {
    const parsed = parseCron('5 */6 * * *');
    assert.deepEqual(parsed, { minutes: [5], hours: [0, 6, 12, 18] });
  });

  it('reads a daily schedule as one delivery a day', () => {
    assert.deepEqual(parseCron('0 3 * * *'), { minutes: [0], hours: [3] });
  });

  it('refuses a form it does not understand instead of guessing', () => {
    assert.equal(parseCron('every six hours'), null);
    assert.equal(parseCron('5 */6 * *'), null);
    assert.equal(parseCron('5 24 * * *'), null);
  });
});

describe('the workflow schedule', () => {
  it('is read from the workflow file, not from the laptop task', () => {
    const schedule = readWorkflowSchedule(repoRoot);
    assert.equal(schedule.available, true);
    assert.equal(schedule.cron, '5 * * * *');
    // 24 hourly ticks, capped by --skip-if-recent=5 into four deliveries a day.
    assert.equal(schedule.expectedPerDay, 4);
    assert.match(schedule.note ?? '', /skip-if-recent=5/);
    assert.match(schedule.note ?? '', /best-effort/);
  });

  it('reports a missing workflow file with a reason rather than throwing', () => {
    const schedule = readWorkflowSchedule(path.join(repoRoot, 'does-not-exist'));
    assert.equal(schedule.available, false);
    assert.equal(schedule.expectedPerDay, null);
    assert.match(schedule.reason ?? '', /No workflow file/);
  });

  it('counts verified SCHEDULED and DISPATCHED deliveries inside the window', () => {
    const now = new Date('2026-12-09T18:00:00Z');
    const runs = [
      { startedAt: '2026-12-09T03:30:00Z', finishedAt: '2026-12-09T04:00:00Z', trigger: 'SCHEDULED', ...verified() },
      { startedAt: '2026-12-08T17:56:00Z', finishedAt: '2026-12-08T18:30:00Z', trigger: 'SCHEDULED', ...verified() },
      { startedAt: '2026-12-09T09:05:00Z', finishedAt: '2026-12-09T09:40:00Z', trigger: 'DISPATCHED', ...verified() },
      { startedAt: '2026-12-09T17:51:00Z', finishedAt: '2026-12-09T18:00:00Z', trigger: 'MANUAL', ...verified() },
      { startedAt: '2026-11-01T00:00:00Z', finishedAt: '2026-11-01T00:30:00Z', trigger: 'SCHEDULED', ...verified() },
    ];
    const observed = observedCadence(runs, now, 7);
    assert.equal(observed.scheduledRuns, 2);
    assert.equal(observed.dispatchedRuns, 1);
    assert.equal(observed.automatedRuns, 3);
    assert.equal(observed.perDay, 0.43);
    assert.equal(observed.lastScheduledAt, '2026-12-09T09:05:00Z');
    assert.match(observed.detail, /3 verified automated deliveries in the last 7 days \(2 scheduled, 1 dispatched; 0\.43\/day\)/);
  });

  it('excludes failed, incomplete, unverified and malformed deliveries, and counts verified dispatched deliveries', () => {
    const now = new Date('2026-12-09T18:00:00Z');
    const at = (trigger = 'SCHEDULED', overrides = {}) => ({
      startedAt: '2026-12-09T03:30:00Z',
      finishedAt: '2026-12-09T04:00:00Z',
      trigger,
      ...verified(overrides),
    });
    const runs = [
      at('SCHEDULED', { outcome: 'FAILED' }),
      at('SCHEDULED', { outcome: 'RUNNING' }),
      at('SCHEDULED', { outcome: 'INTERRUPTED' }),
      at('SCHEDULED', { outcome: 'UNKNOWN' }),
      at('CONSOLE'),
      at('UNKNOWN'),
      at('WORKER'),
      at('SCHEDULED', { offsite: 'copied' }),
      at('SCHEDULED', { offsite: 'present' }),
      at('SCHEDULED', { offsite: 'missing' }),
      at('SCHEDULED', { offsite: 'unknown' }),
      at('SCHEDULED', { offsite: undefined }),
      at('SCHEDULED', { archive: '' }),
      at('SCHEDULED', { archive: '   ' }),
      at('SCHEDULED', { archive: null }),
      at('SCHEDULED', { archive: 42 }),
      at('SCHEDULED', { sha256: null }),
      at('SCHEDULED', { sha256: 'b'.repeat(63) }),
      at('SCHEDULED', { sha256: 'b'.repeat(65) }),
      at('SCHEDULED', { sha256: 'B'.repeat(64) }),
      at('SCHEDULED', { sha256: 'z'.repeat(64) }),
      at('SCHEDULED', { finishedAt: null }),
      at('SCHEDULED', { finishedAt: '' }),
      at('SCHEDULED', { finishedAt: 'not-a-date' }),
      at('SCHEDULED', { finishedAt: 1720000000000 }),
      at('DISPATCHED'),
    ];
    const observed = observedCadence(runs, now, 7);
    assert.equal(observed.scheduledRuns, 0);
    assert.equal(observed.dispatchedRuns, 1);
    assert.equal(observed.automatedRuns, 1);
    assert.equal(observed.perDay, 0.14);
  });

  it('places and orders verified deliveries by finishedAt, while keeping lastScheduledAt as startedAt', () => {
    const now = new Date('2026-12-09T18:00:00Z');
    const withTimes = (startedAt, finishedAt) => ({
      startedAt,
      finishedAt,
      trigger: 'SCHEDULED',
      ...verified(),
    });
    const runs = [
      // Started inside the window but finished outside it: excluded.
      withTimes('2026-12-09T16:00:00Z', '2026-12-02T16:00:00Z'),
      // Started outside the window but finished inside it: included.
      withTimes('2026-12-01T00:00:00Z', '2026-12-09T10:00:00Z'),
    ];
    const observed = observedCadence(runs, now, 7);
    assert.equal(observed.scheduledRuns, 1);
    assert.equal(observed.lastScheduledAt, '2026-12-01T00:00:00Z');

    const ordered = observedCadence(
      [
        withTimes('2026-12-09T03:00:00Z', '2026-12-09T03:10:00Z'),
        withTimes('2026-12-09T09:00:00Z', '2026-12-09T09:05:00Z'),
      ],
      now,
      7,
    );
    assert.equal(ordered.lastScheduledAt, '2026-12-09T09:00:00Z');
  });

  it('says so when no verified automated delivery landed in the window', () => {
    const observed = observedCadence([], new Date('2026-12-09T18:00:00Z'), 7);
    assert.equal(observed.scheduledRuns, 0);
    assert.equal(observed.perDay, null);
    assert.match(observed.detail, /No verified automated delivery/);
  });

  it('warns when the observed rate is below what the cron asks for', () => {
    // The measured shape: two verified scheduled deliveries in seven days, against a four-a-day cron.
    const runs = [
      { startedAt: '2026-12-13T12:42:00Z', finishedAt: '2026-12-13T12:43:00Z', trigger: 'SCHEDULED', ...verified() },
      { startedAt: '2026-12-12T21:52:00Z', finishedAt: '2026-12-12T21:53:00Z', trigger: 'SCHEDULED', ...verified() },
    ];
    const observed = observedCadence(runs, new Date('2026-12-14T00:00:00Z'), 7, 4);
    assert.equal(observed.perDay, 0.29);
    assert.equal(observed.belowExpectation, true);
    assert.match(observed.detail, /The cron asks for 4\/day\./);
  });

  it('does not warn when the observed rate meets the cron', () => {
    const now = new Date('2026-12-14T00:00:00Z');
    const runs = Array.from({ length: 28 }, (_, index) => {
      const startedAt = new Date(now.getTime() - (index + 1) * 6 * 3_600_000).toISOString();
      return {
        startedAt,
        finishedAt: new Date(Date.parse(startedAt) + 60_000).toISOString(),
        trigger: 'SCHEDULED',
        ...verified(),
      };
    });
    const observed = observedCadence(runs, now, 7, 4);
    assert.equal(observed.perDay, 4);
    assert.equal(observed.belowExpectation, false);
    assert.match(observed.detail, /The cron asks for 4\/day\./);
  });

  it('gives no verdict when the cron cannot be read', () => {
    const runs = [{ startedAt: '2026-12-13T12:42:00Z', finishedAt: '2026-12-13T12:43:00Z', trigger: 'SCHEDULED', ...verified() }];
    const observed = observedCadence(runs, new Date('2026-12-14T00:00:00Z'), 7, null);
    assert.equal(observed.belowExpectation, false);
    assert.doesNotMatch(observed.detail, /cron asks/);
  });
});

describe('verified automated delivery cadence', () => {
  const NOW = new Date('2026-12-20T12:00:00.000Z');
  const delivery = (hoursAgo, overrides = {}) => ({
    runId: `run-${hoursAgo}`,
    trigger: 'SCHEDULED',
    startedAt: new Date(NOW.getTime() - hoursAgo * 3_600_000 - 60_000).toISOString(),
    finishedAt: new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString(),
    ...verified(overrides),
  });

  it('uses the exported 12-hour warning and 18-hour overdue defaults', () => {
    assert.equal(DEFAULT_BACKUP_CADENCE_WARNING_HOURS, 12);
    assert.equal(DEFAULT_BACKUP_CADENCE_OVERDUE_HOURS, 18);
    const view = computeBackupCadence([delivery(1)], NOW);
    assert.equal(view.warningAfterHours, 12);
    assert.equal(view.overdueAfterHours, 18);
  });

  it('pins the exact 12-hour and 18-hour boundaries from raw milliseconds', () => {
    const at = (hours) => computeBackupCadence([delivery(hours)], NOW);
    assert.equal(at(11.999).state, 'ok');
    assert.equal(at(12).state, 'warning');
    assert.equal(at(17.999).state, 'warning');
    assert.equal(at(18).state, 'overdue');
    // Sub-millisecond precision must not be lost to the one-decimal display rounding.
    const justUnder = computeBackupCadence([delivery(12 - 1 / 3_600_000)], NOW);
    assert.equal(justUnder.state, 'ok');
    assert.equal(justUnder.warning, false);
    const justUnderOverdue = computeBackupCadence([delivery(18 - 1 / 3_600_000)], NOW);
    assert.equal(justUnderOverdue.state, 'warning');
    assert.equal(justUnderOverdue.overdue, false);
  });

  it('measures age from finishedAt, not startedAt', () => {
    const startedLate = delivery(1, {
      startedAt: new Date(NOW.getTime() - 20 * 3_600_000).toISOString(),
      finishedAt: new Date(NOW.getTime() - 1 * 3_600_000).toISOString(),
    });
    assert.equal(computeBackupCadence([startedLate], NOW).state, 'ok');
    const finishedLate = delivery(1, {
      startedAt: new Date(NOW.getTime() - 1 * 3_600_000).toISOString(),
      finishedAt: new Date(NOW.getTime() - 20 * 3_600_000).toISOString(),
    });
    assert.equal(computeBackupCadence([finishedLate], NOW).state, 'overdue');
  });

  it('excludes manual, failed, running, interrupted, unverified and malformed rows', () => {
    const excluded = [
      delivery(0.5, { trigger: 'MANUAL' }),
      delivery(0.5, { trigger: 'CONSOLE' }),
      delivery(0.5, { trigger: 'UNKNOWN' }),
      delivery(0.5, { outcome: 'FAILED' }),
      delivery(0.5, { outcome: 'RUNNING' }),
      delivery(0.5, { outcome: 'INTERRUPTED' }),
      delivery(0.5, { outcome: 'UNKNOWN' }),
      delivery(0.5, { offsite: 'copied' }),
      delivery(0.5, { offsite: 'present' }),
      delivery(0.5, { offsite: 'missing' }),
      delivery(0.5, { offsite: 'unknown' }),
      delivery(0.5, { archive: '' }),
      delivery(0.5, { sha256: 'B'.repeat(64) }),
      delivery(0.5, { sha256: 'b'.repeat(63) }),
      delivery(0.5, { finishedAt: 'not-a-date' }),
      delivery(0.5, { finishedAt: '' }),
    ];
    const view = computeBackupCadence(excluded, NOW);
    assert.equal(view.state, 'missing');
    assert.equal(view.automatedRunsLast24h, 0);
    assert.equal(view.lastVerifiedAt, null);
  });

  it('counts scheduled and dispatched verified deliveries and picks the newest by finishedAt', () => {
    const rows = [
      delivery(8, { trigger: 'SCHEDULED' }),
      delivery(3, { trigger: 'DISPATCHED', runId: 'worker-1' }),
      delivery(14, { trigger: 'SCHEDULED' }),
    ];
    const view = computeBackupCadence(rows, NOW);
    assert.equal(view.state, 'ok');
    assert.equal(view.scheduledRunsLast24h, 2);
    assert.equal(view.dispatchedRunsLast24h, 1);
    assert.equal(view.automatedRunsLast24h, 3);
    assert.equal(view.lastVerifiedAt, delivery(3).finishedAt);
    assert.equal(view.ageHours, 3);
  });

  it('recovers to ok after a new verified automated delivery', () => {
    const before = computeBackupCadence([delivery(19)], NOW);
    assert.equal(before.state, 'overdue');
    const after = computeBackupCadence([delivery(0.5), delivery(19)], NOW);
    assert.equal(after.state, 'ok');
    assert.equal(after.overdue, false);
    assert.equal(after.lastVerifiedAt, delivery(0.5).finishedAt);
  });

  it('returns missing for an empty history and unreadable when the read fails', async () => {
    const empty = await readBackupFreshness({ now: NOW, listRuns: async () => [] });
    assert.equal(empty.cadence.state, 'missing');
    assert.equal(empty.cadence.lastVerifiedAt, null);
    const unreadable = await readBackupFreshness({
      now: NOW,
      listRuns: async () => {
        throw new Error('database unavailable');
      },
    });
    assert.equal(unreadable.cadence.state, 'unreadable');
    assert.equal(unreadable.cadence.lastVerifiedAt, null);
    assert.equal(unreadable.cadence.detail, 'the backup run history could not be read');
  });
});

describe('the next scheduled run', () => {
  it('is the next firing of the cron in UTC, not a guess at the next delivery', () => {
    const parsed = parseCron('5 */6 * * *');
    const at = nextScheduledRun(parsed.minutes, parsed.hours, new Date('2026-12-13T12:10:00Z'));
    assert.equal(at?.toISOString(), '2026-12-13T18:05:00.000Z');
  });

  it('rolls to the next day when the last firing has just passed', () => {
    const parsed = parseCron('5 */6 * * *');
    const at = nextScheduledRun(parsed.minutes, parsed.hours, new Date('2026-12-13T18:05:00Z'));
    assert.equal(at?.toISOString(), '2026-12-14T00:05:00.000Z');
  });

  it('reports the next run beside the cron it came from', () => {
    const schedule = readWorkflowSchedule(repoRoot, new Date('2026-12-13T12:10:00Z'));
    assert.equal(schedule.available, true);
    // The workflow's cron is the hourly tick, so the next firing is the next hour, not the next
    // six-hourly slot. The card labels this "cron intent" beside the skip-window expectation for
    // exactly this reason: a tick is not a promised delivery.
    assert.equal(schedule.nextScheduledAt, '2026-12-13T13:05:00.000Z');
  });

  it('reads the cron expectation the delivery verdict is measured against', () => {
    const schedule = readWorkflowSchedule(repoRoot);
    assert.equal(schedule.expectedPerDay, 4);
    const observed = observedCadence(
      [{ startedAt: '2026-12-13T12:42:00Z', finishedAt: '2026-12-13T12:43:00Z', trigger: 'SCHEDULED', ...verified() }],
      new Date('2026-12-14T00:00:00Z'),
      7,
      schedule.expectedPerDay,
    );
    assert.equal(observed.belowExpectation, true);
  });

  it('answers null rather than inventing a time when the fields are empty', () => {
    assert.equal(nextScheduledRun([], [0, 6], new Date()), null);
    assert.equal(nextScheduledRun([5], [], new Date()), null);
    assert.equal(nextScheduledRun([5], [0, 6], new Date('not a date')), null);
  });
});

describe('the retention policy', () => {
  it('is one number in one module, and the runner imports it', () => {
    assert.equal(RETENTION_MAX_AGE_DAYS, 7);
    assert.equal(RETENTION_RECENT, 8);
    const runner = readFileSync(path.join(serverRoot, 'scripts', 'backup-daily.mjs'), 'utf8');
    assert.match(runner, /from '\.\/backup\/retentionPolicy\.mjs'/);
    assert.doesNotMatch(runner, /const RETENTION_MAX_AGE_DAYS = \d+;/);
  });

  it('states the newest-eight exception, so the page cannot show a half-truth', () => {
    assert.match(RETENTION_NOTE, /7 days/);
    assert.match(RETENTION_NOTE, /newest 8/);
    assert.match(RETENTION_NOTE, /always kept/);
  });

  it('is the same number the workflow passes to the runner', () => {
    const workflow = readFileSync(
      path.join(repoRoot, '.github', 'workflows', 'backup-daily.yml'),
      'utf8',
    );
    assert.match(workflow, new RegExp(`--max-age-days=${RETENTION_MAX_AGE_DAYS}\\b`));
    assert.match(workflow, new RegExp(`--recent=${RETENTION_RECENT}\\b`));
  });
});

describe('the Worker scheduler', () => {
  it('sends the dispatch_source marker that the workflow copies into provenance', async () => {
    const { DISPATCH_SOURCE, dispatchBackup } = await import('../../.github/backup-trigger/worker.js');
    let sent = null;
    const result = await dispatchBackup({
      env: { GITHUB_TOKEN: 'test-token-not-a-real-secret', GITHUB_REPO: 'nreffejzxc/inventory-ai', GITHUB_WORKFLOW: 'backup-daily.yml', GITHUB_REF: 'main' },
      now: new Date('2026-12-19T00:05:00Z'),
      fetchImpl: async (url, init) => {
        sent = { url, init };
        return { status: 204 };
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.status, 204);
    assert.match(sent.url, /\/repos\/nreffejzxc\/inventory-ai\/actions\/workflows\/backup-daily\.yml\/dispatches$/);
    assert.equal(sent.init.method, 'POST');
    assert.deepEqual(JSON.parse(sent.init.body), { ref: 'main', inputs: { dispatch_source: 'cloudflare-worker' } });
    assert.equal(DISPATCH_SOURCE, 'cloudflare-worker');
    // The token is sent as a header and never in the body or the result.
    assert.equal(sent.init.headers.authorization, 'Bearer test-token-not-a-real-secret');
    assert.ok(!JSON.stringify(result).includes('test-token-not-a-real-secret'));
  });

  it('keeps the hourly GitHub cron as the fallback and the 5-hour duplicate guard', () => {
    const workflow = readFileSync(path.join(repoRoot, '.github', 'workflows', 'backup-daily.yml'), 'utf8');
    assert.match(workflow, /\n\s{2}schedule:[\s\S]{0,900}?- cron: '5 \* \* \* \*'/);
    assert.match(workflow, /--skip-if-recent=5/);
    const wrangler = readFileSync(path.join(repoRoot, '.github', 'backup-trigger', 'wrangler.toml'), 'utf8');
    assert.match(wrangler, /crons = \["5 \*\/6 \* \* \*"\]/);
    // The token is a Worker secret, never a var in this file (only the comment may name it).
    const wranglerSettings = wrangler
      .split(/\r?\n/)
      .filter((line) => !line.trimStart().startsWith('#'))
      .join('\n');
    assert.doesNotMatch(wranglerSettings, /GITHUB_TOKEN/);
  });
});
