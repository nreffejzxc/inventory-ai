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
  observedCadence,
  parseCron,
  readWorkflowSchedule,
} from '../src/services/backupSchedule.service.ts';
import {
  RETENTION_MAX_AGE_DAYS,
  RETENTION_NOTE,
  RETENTION_RECENT,
} from '../scripts/backup/retentionPolicy.mjs';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(serverRoot, '..');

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

  it('counts only SCHEDULED runs inside the window', () => {
    const now = new Date('2026-12-09T18:00:00Z');
    const runs = [
      { startedAt: '2026-12-09T03:30:00Z', trigger: 'SCHEDULED' },
      { startedAt: '2026-12-08T17:56:00Z', trigger: 'SCHEDULED' },
      { startedAt: '2026-12-09T17:51:00Z', trigger: 'MANUAL' },
      { startedAt: '2026-11-01T00:00:00Z', trigger: 'SCHEDULED' },
    ];
    const observed = observedCadence(runs, now, 7);
    assert.equal(observed.scheduledRuns, 2);
    assert.equal(observed.perDay, 0.29);
    assert.equal(observed.lastScheduledAt, '2026-12-09T03:30:00Z');
  });

  it('says so when no scheduled run landed in the window', () => {
    const observed = observedCadence([], new Date('2026-12-09T18:00:00Z'), 7);
    assert.equal(observed.scheduledRuns, 0);
    assert.equal(observed.perDay, null);
    assert.match(observed.detail, /No scheduled run/);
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
