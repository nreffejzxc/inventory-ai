// Pure half of the scheduled inventory-integrity monitor.
//
// The monitor adds two things the one-shot audit does not have: a baseline of
// findings already reviewed, and a comparison that names only findings that were
// not in that baseline. It is deliberately separate from the audit: the audit
// remains a single read-only report with no state, while the monitor writes its
// own state and can notify a human about a NEW candidate.
//
// Nothing here connects to MongoDB or writes inventory. The CLI runs the audit
// as a child process; this module only judges the returned JSON and plans safe
// notifications.

import {
  isValidRunId,
  opaqueFindingRef,
  safeIntegrityError,
  sanitizeIntegrityDetail,
  stableDigest,
} from './integrity-security.mjs';

export const MONITOR_BASELINE_VERSION = 1;
export const MONITOR_ISSUE_TITLE = '[inventory-integrity] New findings detected';
export const MONITOR_STATUSES = ['UNCHANGED', 'NEW_FINDINGS', 'NOT_CHECKED'];

/** Stable identity for one finding. The kind is included so a category change is visible. */
export function keyOfFinding(row) {
  return `${row?.kind ?? 'UNKNOWN'}:${row?.transactionId ?? ''}`;
}

/** Every finding in an audit payload, in one array. */
export function findingsOf(audit) {
  return [
    ...(Array.isArray(audit?.findings?.orphanStockIns) ? audit.findings.orphanStockIns : []),
    ...(Array.isArray(audit?.findings?.unreceiptedPoStockIns) ? audit.findings.unreceiptedPoStockIns : []),
  ];
}

/** Sorted, de-duplicated finding keys. */
export function findingKeys(audit) {
  return [...new Set(findingsOf(audit).map(keyOfFinding))].sort();
}

function countBy(rows, pick) {
  const counts = new Map();
  for (const row of rows) {
    const key = pick(row);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

function grouped(value) {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function shortId(value) {
  const text = String(value ?? '');
  return text.length > 12 ? `${text.slice(0, 12)}…` : text || '—';
}

/** Counts by tenant and by recorded reason, for the local report and the baseline. */
export function groupFindings(audit) {
  const rows = findingsOf(audit);
  const byBusiness = [...countBy(rows, (row) => `${row.business?.id ?? ''}|${row.business?.name ?? ''}`)]
    .map(([key, count]) => {
      const [id, name] = key.split('|');
      return { id, name, count };
    })
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
  const byReason = [...countBy(rows, (row) => row.reason || '(none)')]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
  return { byBusiness, byReason };
}

/** A baseline is an explicit acceptance of the findings that exist today. */
export function createBaseline(audit, { acceptedAt = new Date().toISOString(), note = '' } = {}) {
  const groups = groupFindings(audit);
  return {
    version: MONITOR_BASELINE_VERSION,
    acceptedAt,
    database: audit?.database ?? null,
    counts: audit?.totals ?? { orphanStockIns: 0, unreceiptedPoStockIns: 0, total: 0 },
    byBusiness: groups.byBusiness,
    byReason: groups.byReason,
    findingIds: findingKeys(audit),
    note,
  };
}

/** Returns human-readable problems; an empty array means the baseline is usable. */
export function baselineProblems(baseline, { expectedDatabase = null } = {}) {
  const problems = [];
  if (!baseline || typeof baseline !== 'object') {
    return ['the baseline is not a JSON object'];
  }
  if (baseline.version !== MONITOR_BASELINE_VERSION) {
    problems.push(`baseline.version is ${baseline.version}, expected ${MONITOR_BASELINE_VERSION}`);
  }
  if (!Array.isArray(baseline.findingIds) || baseline.findingIds.some((id) => typeof id !== 'string')) {
    problems.push('baseline.findingIds must be an array of strings');
  } else if (new Set(baseline.findingIds).size !== baseline.findingIds.length) {
    problems.push('baseline.findingIds contains duplicates');
  }
  if (!baseline.acceptedAt || Number.isNaN(new Date(baseline.acceptedAt).getTime())) {
    problems.push('baseline.acceptedAt must be an ISO timestamp');
  }
  if (expectedDatabase && baseline.database !== expectedDatabase) {
    problems.push(`baseline.database is ${JSON.stringify(baseline.database)}, expected ${JSON.stringify(expectedDatabase)}`);
  }
  return problems;
}

/**
 * Compare the current audit with the accepted baseline.
 *
 * The pure comparison treats a null baseline as empty so unit tests can pin the
 * comparison itself; the production CLI refuses a missing baseline before calling
 * this function (fail-closed).
 */
export function compareWithBaseline(audit, baseline) {
  const currentKeys = findingKeys(audit);
  const currentSet = new Set(currentKeys);
  const known = new Set(Array.isArray(baseline?.findingIds) ? baseline.findingIds : []);
  const newKeys = currentKeys.filter((key) => !known.has(key));
  const resolvedKeys = [...known].filter((key) => !currentSet.has(key)).sort();
  const newSet = new Set(newKeys);
  const newFindings = findingsOf(audit).filter((row) => newSet.has(keyOfFinding(row)));
  return {
    knownCount: known.size,
    currentCount: currentKeys.length,
    newCount: newKeys.length,
    resolvedCount: resolvedKeys.length,
    newKeys,
    resolvedKeys,
    newFindings,
  };
}

/**
 * Preserve accurate lifecycle state across runs without exposing row payloads:
 * current/unresolved, newly detected, reappeared, and resolved since the
 * previous complete run, alongside the baseline new/resolved classification.
 */
export function buildFindingLifecycle({ audit, baseline = null, previousState = null } = {}) {
  const currentKeys = findingKeys(audit);
  const currentSet = new Set(currentKeys);
  const baselineKeys = Array.isArray(baseline?.findingIds) ? baseline.findingIds : [];
  const baselineSet = new Set(baselineKeys);
  const previous = previousState && typeof previousState === 'object' ? previousState : null;
  const priorCurrent = Array.isArray(previous?.currentKeys) ? previous.currentKeys : baselineKeys;
  const priorSeen = Array.isArray(previous?.seenKeys) ? previous.seenKeys : baselineKeys;
  const priorCurrentSet = new Set(priorCurrent);
  const priorSeenSet = new Set(priorSeen);
  const newlyDetectedKeys = currentKeys.filter((key) => !priorCurrentSet.has(key));
  const reappearedKeys = newlyDetectedKeys.filter((key) => priorSeenSet.has(key));
  const brandNewKeys = newlyDetectedKeys.filter((key) => !priorSeenSet.has(key) && !baselineSet.has(key));
  const resolvedSincePreviousKeys = [...priorCurrentSet].filter((key) => !currentSet.has(key)).sort();
  const baselineNewKeys = currentKeys.filter((key) => !baselineSet.has(key));
  const baselineResolvedKeys = baselineKeys.filter((key) => !currentSet.has(key)).sort();
  const seenKeys = [...new Set([...priorSeenSet, ...currentSet])].sort();
  return {
    currentKeys,
    seenKeys,
    counts: {
      currentCount: currentKeys.length,
      unresolvedCount: currentKeys.length,
      newlyDetectedCount: newlyDetectedKeys.length,
      reappearedCount: reappearedKeys.length,
      brandNewCount: brandNewKeys.length,
      resolvedSincePreviousCount: resolvedSincePreviousKeys.length,
      baselineNewCount: baselineNewKeys.length,
      baselineResolvedCount: baselineResolvedKeys.length,
    },
    newlyDetectedKeys,
    reappearedKeys,
    brandNewKeys,
    resolvedSincePreviousKeys,
    baselineNewKeys,
    baselineResolvedKeys,
  };
}

/** Previous monitor state must be structurally usable before a run trusts it. */
export function previousStateProblems(previous) {
  if (previous == null) return [];
  if (typeof previous !== 'object' || Array.isArray(previous)) return ['previous state is not an object'];
  const problems = [];
  if (!MONITOR_STATUSES.includes(previous.status)) {
    problems.push(`previous status ${JSON.stringify(previous.status)} is not recognised`);
  }
  if (!previous.comparison || typeof previous.comparison !== 'object' || !Array.isArray(previous.comparison.newFindingIds)) {
    problems.push('previous comparison.newFindingIds must be an array');
  }
  if (previous.findingState != null) {
    if (typeof previous.findingState !== 'object' || Array.isArray(previous.findingState)) {
      problems.push('previous findingState must be an object');
    } else {
      for (const field of ['currentKeys', 'seenKeys']) {
        if (previous.findingState[field] != null && !Array.isArray(previous.findingState[field])) {
          problems.push(`previous findingState.${field} must be an array`);
        }
      }
    }
  }
  if (previous.notificationPending != null && (typeof previous.notificationPending !== 'object' || Array.isArray(previous.notificationPending))) {
    problems.push('previous notificationPending must be an object');
  }
  if (previous.activeAlert != null && (typeof previous.activeAlert !== 'object' || Array.isArray(previous.activeAlert))) {
    problems.push('previous activeAlert must be an object');
  }
  return problems;
}

/** The durable summary written to local latest.json and persisted online state. */
export function buildMonitorSummary({
  checkedAt = new Date().toISOString(),
  startedAt = checkedAt,
  runId = null,
  audit,
  baseline = null,
  comparison = null,
  auditExitCode = 1,
  error = null,
  lifecycle = null,
  findingState = null,
} = {}) {
  const groups = audit ? groupFindings(audit) : { byBusiness: [], byReason: [] };
  const compared = comparison ?? compareWithBaseline(audit ?? {}, baseline);
  const status = auditExitCode === 2 || error ? 'NOT_CHECKED' : compared.newCount > 0 ? 'NEW_FINDINGS' : 'UNCHANGED';
  return {
    command: 'audit:integrity:monitor',
    readOnly: true,
    runId,
    startedAt,
    status,
    checkedAt,
    database: audit?.database ?? null,
    audit: {
      exitCode: auditExitCode,
      scannedStockIns: audit?.scannedStockIns ?? null,
      totals: audit?.totals ?? null,
      error: error == null ? null : sanitizeIntegrityDetail(error),
    },
    baseline: {
      acceptedAt: baseline?.acceptedAt ?? null,
      knownCount: compared.knownCount,
      counts: baseline?.counts ?? null,
    },
    comparison: {
      currentCount: compared.currentCount,
      newCount: compared.newCount,
      resolvedCount: compared.resolvedCount,
      newFindingIds: compared.newKeys,
      resolvedFindingIds: compared.resolvedKeys,
      newFindings: compared.newFindings,
    },
    lifecycle: lifecycle
      ? {
          counts: lifecycle.counts,
          newlyDetectedKeys: lifecycle.newlyDetectedKeys,
          reappearedKeys: lifecycle.reappearedKeys,
          brandNewKeys: lifecycle.brandNewKeys,
          resolvedSincePreviousKeys: lifecycle.resolvedSincePreviousKeys,
          baselineNewKeys: lifecycle.baselineNewKeys,
          baselineResolvedKeys: lifecycle.baselineResolvedKeys,
        }
      : null,
    findingState: findingState ?? (lifecycle ? { currentKeys: lifecycle.currentKeys, seenKeys: lifecycle.seenKeys } : null),
    byBusiness: groups.byBusiness,
    byReason: groups.byReason,
    note:
      'Read-only. A finding is a candidate for review, not proof of intent. ' +
      'The baseline is an acceptance of known findings, not a repair.',
  };
}

function alertSignatureFromKeys(keys) {
  const sorted = [...new Set(Array.isArray(keys) ? keys.map(String) : [])].sort();
  return stableDigest(sorted.join('\n'), 32);
}

/** The alert state this run wants GitHub to show. */
export function desiredAlertFor(summary) {
  if (summary?.status === 'NOT_CHECKED') {
    return { kind: 'NOT_CHECKED', signature: 'not_checked' };
  }
  const keys = summary?.comparison?.newFindingIds;
  if (Array.isArray(keys) && keys.length > 0) {
    return { kind: 'NEW_FINDINGS', signature: alertSignatureFromKeys(keys) };
  }
  return null;
}

/** The last successfully delivered alert. Older histories derive it from status/ids. */
export function activeAlertOf(previous) {
  if (!previous || typeof previous !== 'object') return null;
  if (Object.prototype.hasOwnProperty.call(previous, 'activeAlert')) {
    const delivered = previous.activeAlert;
    if (delivered && typeof delivered === 'object' && typeof delivered.kind === 'string') {
      return {
        kind: delivered.kind,
        signature: String(delivered.signature ?? ''),
        issueNumber: delivered.issueNumber ?? null,
      };
    }
    return null;
  }
  if (previous.status === 'NOT_CHECKED') {
    return { kind: 'NOT_CHECKED', signature: 'not_checked', issueNumber: previous.notification?.issueNumber ?? null };
  }
  const ids = previous.comparison?.newFindingIds;
  if (Array.isArray(ids) && ids.length > 0) {
    return {
      kind: 'NEW_FINDINGS',
      signature: alertSignatureFromKeys(ids),
      issueNumber: previous.notification?.issueNumber ?? null,
    };
  }
  return null;
}

/**
 * Should this run touch the alert issue? Pure, so the noise policy is testable.
 *
 * The previous *delivered* alert is compared with the current desired alert:
 * a failed delivery leaves the delivered alert unchanged, so the next run
 * retries it; a NOT_CHECKED alert followed by a successful clean audit is a
 * recovery, not a silent no-op.
 */
export function shouldNotify(previous, summary) {
  const prior = activeAlertOf(previous);
  const desired = desiredAlertFor(summary);
  if (!desired) return prior ? { action: 'recovery' } : { action: 'none' };
  if (!prior) return { action: 'alert' };
  if (prior.kind !== desired.kind) return { action: 'alert' };
  if (desired.kind === 'NOT_CHECKED') return { action: 'none' };
  return prior.signature === desired.signature ? { action: 'none' } : { action: 'alert' };
}

/** A pending notification owed from a previous failed delivery, if any. */
export function pendingNotificationFor(previous) {
  if (previous?.notificationPending) return previous.notificationPending;
  const notification = previous?.notification;
  if (notification?.undelivered !== true && notification?.action !== 'failed') return null;
  const prior = activeAlertOf(previous);
  return {
    intent: notification.intent ?? (prior ? 'recovery' : 'alert'),
    stage: notification.stage ?? null,
    issueNumber: notification.issueNumber ?? null,
    error: notification.error ?? null,
    attemptedAt: notification.attemptedAt ?? null,
  };
}

export function issueAlertMarker(alert) {
  return `<!-- inventory-integrity-alert:${alert.kind}:${alert.signature} -->`;
}

export function issueRecoveryMarker(alert) {
  if (!alert) return '<!-- inventory-integrity-recovery:none -->';
  return `<!-- inventory-integrity-recovery:${alert.kind}:${alert.signature} -->`;
}

export function issueHasMarker(view, marker) {
  if (!view || typeof view !== 'object') return false;
  if (String(view.body ?? '').includes(marker)) return true;
  const comments = Array.isArray(view.comments) ? view.comments : [];
  return comments.some((comment) => String(comment?.body ?? '').includes(marker));
}

function describeFinding(row) {
  return (
    `- **${row.kind === 'UNRECEIPTED_PO_RECEIPT' ? 'Unreceipted PO receipt' : 'Orphan STOCK_IN'}** ` +
    `${row.business?.name ?? 'Unknown business'} · ${row.product?.name ?? 'Unknown product'} ` +
    `(${row.product?.sku ?? 'no SKU'}) @ ${row.location?.name ?? 'Unknown location'} · ` +
    `${row.quantity} unit(s) · ${row.createdAt}` +
    `\n  txn \`${row.transactionId}\` · reason ${row.reason || '—'} · reference ${row.reference || '—'}`
  );
}

/** Markdown for the local latest.md only. Never use this for a public GitHub Issue. */
export function formatMonitorMarkdown(summary, { maxNewRows = 50 } = {}) {
  const lines = [];
  lines.push('# Inventory integrity monitor');
  lines.push('');
  lines.push(`- **Status:** ${summary.status}`);
  lines.push(`- **Checked:** ${summary.checkedAt}`);
  lines.push(`- **Database:** ${summary.database ?? 'not read'}`);
  lines.push(`- **Read-only:** ${summary.readOnly ? 'yes' : 'no'}`);
  if (summary.status === 'NOT_CHECKED') {
    lines.push(`- **Error:** ${summary.audit.error ?? 'the audit could not run'}`);
    lines.push('');
    lines.push('No conclusion was drawn about inventory integrity.');
    return lines.join('\n');
  }

  lines.push(`- **STOCK_IN rows scanned:** ${grouped(summary.audit.scannedStockIns ?? 0)}`);
  lines.push(
    `- **Current findings:** ${summary.audit.totals?.total ?? summary.comparison.currentCount} ` +
      `(${summary.audit.totals?.orphanStockIns ?? 0} orphan, ${summary.audit.totals?.unreceiptedPoStockIns ?? 0} unreceipted PO)`
  );
  lines.push(`- **Known baseline:** ${summary.baseline.knownCount}`);
  lines.push(`- **New since baseline:** ${summary.comparison.newCount}`);
  lines.push(`- **No longer reported:** ${summary.comparison.resolvedCount}`);
  lines.push('');

  if (summary.comparison.newCount === 0) {
    lines.push('No new findings since the accepted baseline.');
  } else {
    lines.push('## New findings');
    for (const row of summary.comparison.newFindings.slice(0, maxNewRows)) lines.push(describeFinding(row));
    if (summary.comparison.newFindings.length > maxNewRows) {
      lines.push(`\n…and ${summary.comparison.newFindings.length - maxNewRows} more in latest.json.`);
    }
  }

  lines.push('');
  lines.push('## Known findings by tenant');
  if (summary.byBusiness.length === 0) lines.push('None.');
  for (const row of summary.byBusiness) {
    lines.push(`- ${row.name || shortId(row.id)} — ${row.count}`);
  }
  lines.push('');
  lines.push(summary.note);
  return lines.join('\n');
}

/** Public-safe GitHub Issue Markdown: counts, fixed status and opaque refs only. */
export function formatMonitorIssueMarkdownSafe(summary = {}) {
  const lines = [];
  lines.push('# Inventory integrity monitor');
  lines.push('');
  lines.push(`- **Status:** ${summary.status ?? 'NOT_CHECKED'}`);
  lines.push(`- **Run ID:** \`${summary.runId ?? 'unknown'}\``);
  lines.push(`- **Checked:** ${summary.checkedAt ?? 'unknown'}`);
  lines.push(`- **Database:** ${summary.database ?? 'not read'}`);
  if (summary.status === 'NOT_CHECKED') {
    const safe = safeIntegrityError(summary.audit?.error);
    lines.push(`- **Failure:** ${safe.code} — ${safe.message}`);
    lines.push('');
    lines.push('No conclusion was drawn about inventory integrity.');
    return lines.join('\n');
  }

  const totals = summary.audit?.totals ?? {};
  lines.push(`- **STOCK_IN rows scanned:** ${grouped(summary.audit?.scannedStockIns ?? 0)}`);
  lines.push(
    `- **Current findings:** ${grouped(totals.total ?? summary.comparison?.currentCount ?? 0)} ` +
      `(${grouped(totals.orphanStockIns ?? 0)} orphan, ${grouped(totals.unreceiptedPoStockIns ?? 0)} unreceipted PO)`
  );
  lines.push(`- **Known baseline:** ${grouped(summary.baseline?.knownCount ?? 0)}`);
  lines.push(`- **New since baseline:** ${grouped(summary.comparison?.newCount ?? 0)}`);
  lines.push(`- **No longer reported:** ${grouped(summary.comparison?.resolvedCount ?? 0)}`);
  lines.push('');

  const newKeys = Array.isArray(summary.comparison?.newFindingIds) ? summary.comparison.newFindingIds : [];
  if (newKeys.length === 0) {
    lines.push('No new findings since the accepted baseline.');
  } else {
    lines.push('## New findings (opaque references only)');
    const shown = newKeys.slice(0, 25);
    for (const key of shown) {
      const kind = String(key).startsWith('UNRECEIPTED_PO_RECEIPT:')
        ? 'UNRECEIPTED_PO_RECEIPT'
        : String(key).startsWith('ORPHAN_STOCK_IN:')
          ? 'ORPHAN_STOCK_IN'
          : 'UNKNOWN';
      lines.push(`- \`${opaqueFindingRef(key)}\` — ${kind}`);
    }
    if (newKeys.length > shown.length) {
      lines.push(`\n…and ${newKeys.length - shown.length} more opaque finding reference(s).`);
    }
  }
  lines.push('');
  lines.push('This alert is public-safe: it contains aggregate counts and opaque references only.');
  lines.push('The audit is read-only. A finding is a candidate for review, not proof of intent.');
  return lines.join('\n');
}

/** Fixed, public-safe stdout summary for scheduled workflow logs. */
export function formatMonitorSafeOutput(summary = {}) {
  const totals = summary.audit?.totals ?? {};
  return [
    `[integrity-monitor] runId=${summary.runId ?? 'unknown'} status=${summary.status ?? 'NOT_CHECKED'} checkedAt=${summary.checkedAt ?? 'unknown'} startedAt=${summary.startedAt ?? 'unknown'}`,
    `[integrity-monitor] database=${summary.database ?? 'unknown'} scanned=${totals.scannedStockIns ?? summary.audit?.scannedStockIns ?? 0} current=${summary.comparison?.currentCount ?? 0} new=${summary.comparison?.newCount ?? 0} resolved=${summary.comparison?.resolvedCount ?? 0} baseline=${summary.baseline?.knownCount ?? 0}`,
    `[integrity-monitor] notification=${summary.notification?.action ?? 'none'} pending=${summary.notificationPending ? 'yes' : 'no'}`,
  ].join('\n');
}

function valueOf(flag, argv) {
  const prefix = `${flag}=`;
  const values = argv.filter((arg) => arg.startsWith(prefix)).map((arg) => arg.slice(prefix.length));
  if (values.length > 1) return { repeated: true, value: values[0] };
  return values.length === 1 ? { repeated: false, value: values[0] } : null;
}

/** Parse the monitor's command line. Pure, so every refusal is asserted. */
export function parseMonitorArgs(argv = process.argv.slice(2)) {
  const args = Array.isArray(argv) ? argv : [];
  const problems = [];
  const baseline = valueOf('--baseline', args);
  const historyDir = valueOf('--history-dir', args);
  const format = valueOf('--format', args);
  const runId = valueOf('--run-id', args);

  for (const [flag, seen] of [
    ['--baseline', baseline],
    ['--history-dir', historyDir],
    ['--format', format],
    ['--run-id', runId],
  ]) {
    if (seen?.repeated) problems.push(`${flag} was given more than once.`);
  }
  if (!args.includes('--with-production')) {
    problems.push('this monitor is production-only; pass --with-production.');
  }
  if (args.includes('--accept-baseline') && args.includes('--notify')) {
    problems.push('--accept-baseline and --notify cannot be combined; accepting a baseline is not an alert.');
  }
  if (runId && !isValidRunId(runId.value)) {
    problems.push('--run-id must be 1-128 characters from letters, digits, ".", "_", ":" or "-".');
  }

  let output = 'text';
  if (format) {
    if (!['text', 'json', 'safe'].includes(format.value)) {
      problems.push('--format must be "text", "json" or "safe".');
    } else {
      output = format.value;
    }
  }

  for (const arg of args) {
    if (arg.startsWith('--database=') || arg === '--database') {
      problems.push(
        '--database is not accepted. This monitor reads production when --with-production is passed.'
      );
    } else if (
      arg.startsWith('--') &&
      !/^--(help|with-production|notify|accept-baseline|baseline=|history-dir=|format=|run-id=)/.test(arg)
    ) {
      problems.push(`Unknown argument: ${arg}`);
    } else if (!arg.startsWith('--') && !arg.startsWith('-')) {
      problems.push(`Unexpected argument: ${arg}`);
    }
  }

  return {
    help: args.includes('--help') || args.includes('-h'),
    withProduction: args.includes('--with-production'),
    notify: args.includes('--notify'),
    acceptBaseline: args.includes('--accept-baseline'),
    baselinePath: baseline?.value ?? null,
    historyDir: historyDir?.value ?? null,
    runId: runId?.value ?? null,
    format: output,
    problems,
  };
}
