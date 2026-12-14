/**
 * What the backup schedule asks for, and what it actually delivers.
 *
 * WHY THIS IS NOT READ FROM THE WINDOWS TASK. The console used to show the laptop's scheduled
 * task as "the schedule". That task is disabled, and the backups are produced by a GitHub Actions
 * cron. An operator reading the old card would conclude the backup ran at 03:00 on a machine that
 * is not running it at all.
 *
 * WHAT IT READS. The workflow file in this repository — the same file GitHub reads — so the
 * displayed cron cannot drift from the deployed schedule. The observed rate comes from the
 * durable run rows, counted over a window, and is reported next to the expectation rather than
 * instead of it: GitHub's scheduler is best-effort and delivers fewer runs than the cron asks for,
 * and hiding that would be the same mistake in the other direction.
 *
 * IT NEVER THROWS. A missing or unreadable workflow file is reported as `available: false` with a
 * reason, because a console page must not fail over a file it could not parse.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * The run step's `--skip-if-recent=<hours>` guard, read from the same workflow file.
 *
 * The cron is a TICK, not a delivery: an hourly line plus `--skip-if-recent=5` takes
 * a backup every five to six hours and does nothing in between. Without this the
 * console would promise 24 deliveries a day and mark a healthy four as a shortfall.
 */
export function readSkipWindowHours(workflowText: string): number | null {
  const match = /--skip-if-recent=(\d{1,3})/.exec(String(workflowText ?? ''));
  if (!match) return null;
  const hours = Number(match[1]);
  return Number.isInteger(hours) && hours > 0 && hours <= 24 ? hours : null;
}

export type WorkflowSchedule = {
  available: boolean;
  /** The cron expression as written in the workflow, or null when none was found. */
  cron: string | null;
  /** How many deliveries the cron asks for in 24 hours. */
  expectedPerDay: number | null;
  /** The minutes past the hour the cron fires at, for a readable summary. */
  minutes: number[];
  hours: number[];
    /** The `--skip-if-recent` window in hours, or null when the workflow has none. */
  skipHours: number | null;
  note: string | null;
  reason: string | null;
};

export type ObservedCadence = {
  windowDays: number;
  scheduledRuns: number;
  perDay: number | null;
  lastScheduledAt: string | null;
  /** True when the observed rate is below the expectation, with the shortfall stated. */
  belowExpectation: boolean;
  detail: string;
};

const CRON_FIELD = /^(\*(?:\/\d{1,2})?|\d{1,2}(?:-\d{1,2})?(?:\/\d{1,2})?)$/;

/** The hours and minutes a five-field cron fires at, for the fields this project uses. */
export function parseCron(expression: string): { minutes: number[]; hours: number[] } | null {
  const fields = String(expression ?? '').trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minute, hour] = fields;
  if (!CRON_FIELD.test(minute ?? '') || !CRON_FIELD.test(hour ?? '')) return null;

  const expand = (field: string, max: number): number[] | null => {
    if (field === '*') return Array.from({ length: max }, (_, index) => index);
    const step = /^(?:\*|\d{1,2}(?:-\d{1,2})?)\/(\d{1,2})$/.exec(field);
    if (step) {
      const size = Number(step[1]);
      if (!Number.isInteger(size) || size <= 0) return null;
      return Array.from({ length: max }, (_, index) => index).filter((value) => value % size === 0);
    }
    const range = /^(\d{1,2})-(\d{1,2})$/.exec(field);
    if (range) {
      const from = Number(range[1]);
      const to = Number(range[2]);
      if (from > to || to >= max) return null;
      return Array.from({ length: to - from + 1 }, (_, index) => from + index);
    }
    const single = Number(field);
    return Number.isInteger(single) && single >= 0 && single < max ? [single] : null;
  };

  const minutes = expand(minute ?? '', 60);
  const hours = expand(hour ?? '', 24);
  if (!minutes || !hours) return null;
  return { minutes, hours };
}

/** The workflow's own schedule, read from the repository file. */
export function readWorkflowSchedule(repoRoot: string): WorkflowSchedule {
  const file = path.join(repoRoot, '.github', 'workflows', 'backup-daily.yml');
  if (!existsSync(file)) {
    return {
      available: false,
      cron: null,
      expectedPerDay: null,
      minutes: [],
      hours: [],
      skipHours: null,
      note: null,
      reason: `No workflow file at ${file}; the schedule cannot be read on this host.`,
    };
  }
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    return {
      available: false,
      cron: null,
      expectedPerDay: null,
      minutes: [],
      hours: [],
      skipHours: null,
      note: null,
      reason: `The workflow file could not be read (${(error as Error).message}).`,
    };
  }
  const match = /^\s*-\s*cron:\s*'([^']+)'/m.exec(text);
  if (!match) {
    return {
      available: false,
      cron: null,
      expectedPerDay: null,
      minutes: [],
      hours: [],
      skipHours: null,
      note: null,
      reason: 'The workflow file declares no cron schedule.',
    };
  }
  const cron = match[1] ?? '';
  const parsed = parseCron(cron);
  if (!parsed) {
    return {
      available: false,
      cron,
      expectedPerDay: null,
      minutes: [],
      hours: [],
      skipHours: null,
      note: null,
      reason: `The cron "${cron}" is not a form this reader understands.`,
    };
  }
  const ticksPerDay = parsed.hours.length * parsed.minutes.length;
  const skipHours = readSkipWindowHours(text);
  // A skip window caps the deliveries even when the tick is more frequent.
  const expectedPerDay = skipHours
    ? Math.min(ticksPerDay, Math.max(1, Math.floor(24 / skipHours)))
    : ticksPerDay;
  return {
    available: true,
    cron,
    expectedPerDay,
    skipHours,
    minutes: parsed.minutes,
    hours: parsed.hours,
    note:
      (skipHours
        ? `The cron is a ${ticksPerDay}/day tick and --skip-if-recent=${skipHours} turns it into about ${expectedPerDay} deliveries a day. `
        : '') +
      'GitHub runs this cron on a best-effort basis: deliveries arrive late and some are skipped. ' +
      'The observed rate below is what actually happened, not what the cron asks for.',
    reason: null,
  };
}

/** How many SCHEDULED runs landed in the trailing window, and what that averages per day. */
export function observedCadence(
  runs: { startedAt: string; trigger?: string }[],
  now: Date,
  windowDays = 7,
): ObservedCadence {
  const windowMs = windowDays * 86_400_000;
  const from = now.getTime() - windowMs;
  const scheduled = (runs ?? [])
    .filter((run) => String(run.trigger ?? '').toUpperCase() === 'SCHEDULED')
    .filter((run) => {
      const at = Date.parse(run.startedAt);
      return Number.isFinite(at) && at >= from && at <= now.getTime();
    })
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  const perDay = scheduled.length === 0 ? null : Math.round((scheduled.length / windowDays) * 100) / 100;
  return {
    windowDays,
    scheduledRuns: scheduled.length,
    perDay,
    lastScheduledAt: scheduled[0]?.startedAt ?? null,
    belowExpectation: false,
    detail:
      scheduled.length === 0
        ? `No scheduled run landed in the last ${windowDays} days.`
        : `${scheduled.length} scheduled run(s) in the last ${windowDays} days (${perDay}/day).`,
  };
}

export default { observedCadence, parseCron, readWorkflowSchedule };
