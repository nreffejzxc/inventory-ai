// `npm run audit:integrity:monitor -- --with-production [--notify]`
//
// The scheduled, READ-ONLY inventory-integrity monitor. It runs the existing
// audit, compares its findings with an explicitly accepted baseline, records a
// local history, and (with --notify) opens or updates one GitHub issue when a NEW
// candidate appears. It never deletes or repairs a row and never connects to
// MongoDB itself; the audit child process is the only database reader.
//
// EXIT CODES
//   0  the audit ran and there are no findings outside the accepted baseline
//   1  the audit ran and at least one NEW finding is outside the baseline
//   2  NOT CHECKED or operational failure — audit/baseline failure, heartbeat
//      prerequisite failure, or a required notification could not be delivered

import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  activeAlertOf,
  baselineProblems,
  buildFindingLifecycle,
  buildMonitorSummary,
  compareWithBaseline,
  createBaseline,
  formatMonitorMarkdown,
  formatMonitorSafeOutput,
  parseMonitorArgs,
  pendingNotificationFor,
  previousStateProblems,
} from './lib/inventory-integrity-monitor.mjs';
import { notifyIntegrityIssue } from './lib/integrity-notifier.mjs';
import {
  auditChildEnv,
  ghChildEnv,
  isValidRunId,
  sanitizeIntegrityDetail,
} from './lib/integrity-security.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(scriptDir, '..');
const repoRoot = path.resolve(serverRoot, '..');
const auditScript = path.join(serverRoot, 'scripts', 'audit-inventory-integrity.mjs');
const defaultBaseline = path.join(repoRoot, 'docs', 'evidence', 'inventory-integrity-monitor', 'baseline.json');
const GH_FALLBACK = process.env.GH_PATH || 'C:\\Program Files\\GitHub CLI\\gh.exe';
const fallbackRunId = `local-${randomUUID()}`;
const processStartedAt = new Date().toISOString();
let activeHistoryDir = null;
let activeRunId = null;
let activeStartedAt = processStartedAt;

const USAGE = `Run the read-only inventory-integrity audit and compare it with an accepted baseline.

Usage:
  npm run audit:integrity:monitor -- --with-production [options]

Options:
  --with-production       read production (required for this monitor)
  --notify                open/update one GitHub issue for new findings
  --accept-baseline       accept every current finding as the baseline and write it
  --baseline=<path>       baseline file (default docs/evidence/inventory-integrity-monitor/baseline.json)
  --history-dir=<path>    local history directory (default under LOCALAPPDATA or ~/.local/state)
  --run-id=<id>           unique execution id (required by the heartbeat writer)
  --format=<text|json|safe> stdout shape (default text; safe is public-safe counts only)
  --help                  this text

The monitor is READ-ONLY: it never writes inventory, ledger, PO or index data. It
does write its own local history and, with --accept-baseline, the baseline file.
A missing, unreadable or unusable accepted baseline fails closed.

EXIT CODES
  0  no finding outside the accepted baseline
  1  at least one new finding outside the baseline
  2  NOT CHECKED or operational failure (audit/baseline/storage/notification)
`;

class NotChecked extends Error {}

function defaultHistoryDir() {
  const base = process.env.LOCALAPPDATA || path.join(homedir(), '.local', 'state');
  return path.join(base, 'InventoryAI', 'integrity-audit');
}

function readJsonIfExists(file) {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new NotChecked(`could not read ${path.basename(file)} as JSON`);
  }
}

function readRequiredBaseline(baselinePath) {
  if (!existsSync(baselinePath)) {
    throw new NotChecked('accepted baseline file is missing; refusing to treat it as empty');
  }
  let baseline;
  try {
    baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
  } catch {
    throw new NotChecked('accepted baseline is unreadable or not valid JSON');
  }
  const problems = baselineProblems(baseline, { expectedDatabase: 'inventoryai_prod_db' });
  if (problems.length) throw new NotChecked(`accepted baseline is unusable: ${problems.join('; ')}`);
  return baseline;
}

function readPreviousSummary(file) {
  const previous = readJsonIfExists(file);
  if (previous == null) return null;
  const problems = previousStateProblems(previous);
  if (problems.length) throw new NotChecked(`previous monitor state is unusable: ${problems.join('; ')}`);
  return previous;
}

function writeJsonAtomic(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, file);
}

function resolveRunId(args) {
  const candidate = args.runId || process.env.INTEGRITY_RUN_ID || fallbackRunId;
  if (!isValidRunId(candidate)) {
    throw new NotChecked('run id is missing or contains unsupported characters');
  }
  return candidate.trim();
}

function runAudit() {
  const run = spawnSync(process.execPath, [auditScript, '--with-production', '--format=json'], {
    cwd: serverRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: auditChildEnv(process.env),
  });
  const status = run.status ?? 2;
  if (run.error) {
    throw new NotChecked(`could not start the audit: ${run.error.message}`);
  }
  if (status === 2) {
    const detail = String(run.stderr || run.stdout || 'the audit reported NOT CHECKED').trim();
    throw new NotChecked(detail.split('\n').slice(-3).join(' | '));
  }
  if (status !== 0 && status !== 1) {
    throw new NotChecked(`the audit exited with an unexpected status ${status}`);
  }
  try {
    return { audit: JSON.parse(run.stdout), auditExitCode: status };
  } catch {
    throw new NotChecked('the audit output was not valid JSON');
  }
}

function gh(args) {
  let run = spawnSync('gh', args, {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    timeout: 60_000,
    env: ghChildEnv(process.env),
  });
  // Task Scheduler can have a narrower PATH than an interactive shell. Retry the
  // standard GitHub CLI location rather than silently losing the alert path.
  if (run.error?.code === 'ENOENT' && existsSync(GH_FALLBACK)) {
    run = spawnSync(GH_FALLBACK, args, {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      timeout: 60_000,
      env: ghChildEnv(process.env),
    });
  }
  if (run.error) throw new Error(`gh could not start: ${run.error.message}`);
  if (run.status !== 0) {
    throw new Error(String(run.stderr || run.stdout || `gh exited ${run.status}`).trim());
  }
  return run.stdout;
}

function historyDirForNotify() {
  return activeHistoryDir ?? defaultHistoryDir();
}

function record(historyDir, summary) {
  mkdirSync(historyDir, { recursive: true });
  const latestJson = path.join(historyDir, 'latest.json');
  const latestMarkdown = path.join(historyDir, 'latest.md');
  const history = path.join(historyDir, 'history.jsonl');
  writeJsonAtomic(latestJson, summary);
  writeFileSync(latestMarkdown, `${formatMonitorMarkdown(summary)}\n`);
  appendFileSync(
    history,
    `${JSON.stringify({
      runId: summary.runId,
      checkedAt: summary.checkedAt,
      status: summary.status,
      database: summary.database,
      auditExitCode: summary.audit.exitCode,
      scannedStockIns: summary.audit.scannedStockIns,
      totals: summary.audit.totals,
      baselineKnown: summary.baseline.knownCount,
      newCount: summary.comparison.newCount,
      resolvedCount: summary.comparison.resolvedCount,
      notification: summary.notification,
    })}\n`
  );
  return { latestJson, latestMarkdown, history };
}

function applyNotification(summary, previous, args) {
  if (!args.notify) {
    summary.notification = { requested: false, action: 'none', issueNumber: null, error: null, undelivered: false };
    summary.activeAlert = activeAlertOf(previous);
    summary.notificationPending = pendingNotificationFor(previous);
    return;
  }
  const result = notifyIntegrityIssue({
    summary,
    previous,
    historyDir: historyDirForNotify(),
    gh,
    now: () => new Date(),
    env: process.env,
  });
  summary.notification = result.notification;
  summary.activeAlert = result.activeAlert;
  summary.notificationPending = result.notificationPending;
}

function notifyFailed(summary) {
  return (
    summary.notification?.undelivered === true ||
    summary.notification?.action === 'failed' ||
    Boolean(summary.notificationPending)
  );
}

function main() {
  const args = parseMonitorArgs();
  if (args.help) {
    console.log(USAGE);
    return 0;
  }
  if (args.problems.length > 0) {
    throw new NotChecked(`invalid arguments:\n  ${args.problems.join('\n  ')}`);
  }

  const baselinePath = path.resolve(repoRoot, args.baselinePath ?? defaultBaseline);
  const historyDir = path.resolve(args.historyDir ?? defaultHistoryDir());
  activeHistoryDir = historyDir;
  activeRunId = resolveRunId(args);
  activeStartedAt = new Date().toISOString();

  // Fail closed BEFORE the Production read when the accepted baseline or the
  // restored previous state is missing/unusable. --accept-baseline is the only
  // mode that may run without an existing baseline.
  const baseline = args.acceptBaseline ? null : readRequiredBaseline(baselinePath);
  const previous = readPreviousSummary(path.join(historyDir, 'latest.json'));

  const { audit, auditExitCode } = runAudit();
  const completedAt = new Date().toISOString();

  if (args.acceptBaseline) {
    const accepted = createBaseline(audit, {
      acceptedAt: completedAt,
      note:
        'Accepted after the read-only triage of 2026-11-15. These are known synthetic seed findings in two demo/perf tenants; no inventory was changed. New findings are anything not in findingIds.',
    });
    writeJsonAtomic(baselinePath, accepted);
    console.log(`[integrity-monitor] baseline accepted: ${accepted.findingIds.length} known finding(s) -> ${baselinePath}`);
    console.log('[integrity-monitor] READ-ONLY: no inventory, ledger, PO or index was modified.');
    return 0;
  }

  const comparison = compareWithBaseline(audit, baseline);
  const lifecycle = buildFindingLifecycle({
    audit,
    baseline,
    previousState: previous?.findingState ?? null,
  });
  const summary = buildMonitorSummary({
    checkedAt: completedAt,
    startedAt: activeStartedAt,
    runId: activeRunId,
    audit,
    baseline,
    comparison,
    auditExitCode,
    lifecycle,
  });
  applyNotification(summary, previous, args);

  const paths = record(historyDir, summary);
  if (args.format === 'json') {
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } else if (args.format === 'safe') {
    console.log(formatMonitorSafeOutput(summary));
  } else {
    console.log(formatMonitorMarkdown(summary));
    console.log(`\n[integrity-monitor] latest: ${paths.latestJson}`);
    console.log(`[integrity-monitor] history: ${paths.history}`);
    if (summary.notification.error) {
      console.log(`[integrity-monitor] notification failed: ${sanitizeIntegrityDetail(summary.notification.error)}`);
    }
  }

  if (notifyFailed(summary)) return 2;
  return summary.comparison.newCount > 0 ? 1 : 0;
}

try {
  process.exitCode = main();
} catch (err) {
  const message = sanitizeIntegrityDetail(err?.message ?? err);
  console.error(`[integrity-monitor] NOT CHECKED (exit 2) — ${message}`);
  // A NOT CHECKED result is itself worth an alert when the monitor is scheduled.
  const args = parseMonitorArgs();
  if (args.notify && args.withProduction && !args.problems.length) {
    const historyDir = activeHistoryDir ?? defaultHistoryDir();
    activeHistoryDir = historyDir;
    let runId = activeRunId;
    if (!runId) {
      try {
        runId = resolveRunId(args);
      } catch {
        runId = fallbackRunId;
      }
    }
    let previous = null;
    try {
      previous = readPreviousSummary(path.join(historyDir, 'latest.json'));
    } catch (readError) {
      console.error(`[integrity-monitor] could not read the previous result: ${sanitizeIntegrityDetail(readError?.message ?? readError)}`);
    }
    const summary = buildMonitorSummary({
      checkedAt: new Date().toISOString(),
      startedAt: activeStartedAt,
      runId,
      audit: { database: 'inventoryai_prod_db' },
      baseline: null,
      comparison: { knownCount: 0, currentCount: 0, newCount: 0, resolvedCount: 0, newKeys: [], resolvedKeys: [], newFindings: [] },
      auditExitCode: 2,
      error: message,
    });
    summary.findingState = previous?.findingState ?? null;
    applyNotification(summary, previous, args);
    try {
      record(historyDir, summary);
    } catch (recordError) {
      console.error(`[integrity-monitor] could not record the failed run: ${sanitizeIntegrityDetail(recordError?.message ?? recordError)}`);
    }
    if (summary.notification.error) {
      console.error(`[integrity-monitor] notification failed: ${sanitizeIntegrityDetail(summary.notification.error)}`);
    }
  }
  process.exitCode = 2;
}
