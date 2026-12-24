// The scheduled inventory-integrity monitor's pure half.
//
// The monitor is deliberately small: it runs the already-tested audit, compares
// the returned findings with an accepted baseline, records a local history and
// alerts once per new set. These tests pin the comparison (including a missing
// baseline and resolved rows), the baseline schema, the issue-noise policy, and
// the source property that the monitor never opens a database itself.

import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  MONITOR_BASELINE_VERSION,
  activeAlertOf,
  baselineProblems,
  buildFindingLifecycle,
  buildMonitorSummary,
  compareWithBaseline,
  createBaseline,
  findingKeys,
  formatMonitorIssueMarkdownSafe,
  formatMonitorMarkdown,
  formatMonitorSafeOutput,
  parseMonitorArgs,
  pendingNotificationFor,
  previousStateProblems,
  shouldNotify,
} from '../scripts/lib/inventory-integrity-monitor.mjs';
import {
  sanitizeIntegrityDetail,
  safeIntegrityError,
} from '../scripts/lib/integrity-security.mjs';
import {
  auditChildEnv,
  ghChildEnv,
  opaqueFindingRef,
} from '../scripts/lib/integrity-security.mjs';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSource = (relative) => readFileSync(path.join(serverRoot, relative), 'utf8');
const cliSource = readSource('scripts/monitor-inventory-integrity.mjs');
const libSource = readSource('scripts/lib/inventory-integrity-monitor.mjs');

function row(id, { kind = 'ORPHAN_STOCK_IN', business = 'biz-1', name = 'Demo tenant', reason = 'Seeded movement' } = {}) {
  return {
    kind,
    transactionId: id,
    business: { id: business, name },
    product: { id: `p-${id}`, name: `Product ${id}`, sku: `SKU-${id}` },
    location: { id: `l-${id}`, name: 'Shop Front' },
    quantity: 3,
    reason,
    reference: `SEED-${id}`,
    createdAt: '2026-11-01T00:00:00.000Z',
  };
}

function auditWith({ orphan = [], unreceipted = [], scanned = 10 } = {}) {
  return {
    database: 'inventoryai_prod_db',
    scannedStockIns: scanned,
    totals: {
      orphanStockIns: orphan.length,
      unreceiptedPoStockIns: unreceipted.length,
      total: orphan.length + unreceipted.length,
    },
    findings: { orphanStockIns: orphan, unreceiptedPoStockIns: unreceipted },
  };
}

describe('audit:integrity:monitor — arguments', () => {
  it('accepts the production monitor shape', () => {
    assert.deepEqual(parseMonitorArgs(['--with-production', '--notify']), {
      help: false,
      withProduction: true,
      notify: true,
      acceptBaseline: false,
      baselinePath: null,
      historyDir: null,
      runId: null,
      format: 'text',
      problems: [],
    });
  });

  it('refuses to run without production, and refuses a free-form database', () => {
    assert.match(parseMonitorArgs([]).problems.join(' '), /production-only/);
    assert.match(
      parseMonitorArgs(['--with-production', '--database=inventoryai_dev_db']).problems.join(' '),
      /--database is not accepted/
    );
  });

  it('does not combine accepting a baseline with notifying about it', () => {
    assert.match(
      parseMonitorArgs(['--with-production', '--accept-baseline', '--notify']).problems.join(' '),
      /cannot be combined/
    );
  });

  it('parses paths and format, and refuses duplicates or an unknown flag', () => {
    const args = parseMonitorArgs([
      '--with-production',
      '--baseline=docs/base.json',
      '--history-dir=C:/temp/history',
      '--run-id=run-1',
      '--format=safe',
    ]);
    assert.equal(args.baselinePath, 'docs/base.json');
    assert.equal(args.historyDir, 'C:/temp/history');
    assert.equal(args.runId, 'run-1');
    assert.equal(args.format, 'safe');
    assert.match(parseMonitorArgs(['--with-production', '--format=xml']).problems.join(' '), /--format/);
    assert.match(parseMonitorArgs(['--with-production', '--baseline=a', '--baseline=b']).problems.join(' '), /more than once/);
    assert.match(parseMonitorArgs(['--with-production', '--fix-integrity']).problems.join(' '), /Unknown argument/);
  });

  it('states the read-only and exit-code contract in the usage text', () => {
    const usage = cliSource.match(/const USAGE = `([\s\S]*?)`;/)?.[1] ?? '';
    assert.match(usage, /READ-ONLY/);
    assert.match(usage, /EXIT CODES/);
    assert.match(usage, /0 {2}no finding outside/);
    assert.match(usage, /1 {2}at least one new finding/);
    assert.match(usage, /2 {2}NOT CHECKED/);
  });
});

describe('audit:integrity:monitor — baseline and comparison', () => {
  it('records a sorted, de-duplicated identity for every finding', () => {
    const audit = auditWith({ orphan: [row('a'), row('a'), row('b')], unreceipted: [row('c', { kind: 'UNRECEIPTED_PO_RECEIPT' })] });
    assert.deepEqual(findingKeys(audit), [
      'ORPHAN_STOCK_IN:a',
      'ORPHAN_STOCK_IN:b',
      'UNRECEIPTED_PO_RECEIPT:c',
    ]);
  });

  it('creates a baseline that validates and carries the counts and groups', () => {
    const audit = auditWith({ orphan: [row('a'), row('b', { business: 'biz-2', name: 'Other' })] });
    const baseline = createBaseline(audit, { acceptedAt: '2026-11-15T00:00:00.000Z', note: 'reviewed' });
    assert.equal(baseline.version, MONITOR_BASELINE_VERSION);
    assert.equal(baseline.findingIds.length, 2);
    assert.equal(baseline.counts.total, 2);
    assert.deepEqual(baseline.byBusiness.map((b) => b.id), ['biz-1', 'biz-2']);
    assert.deepEqual(baselineProblems(baseline), []);
  });

  it('rejects a malformed baseline instead of treating it as empty', () => {
    assert.match(baselineProblems(null).join(' '), /not a JSON object/);
    assert.match(baselineProblems({ version: 99 }).join(' '), /version/);
    assert.match(
      baselineProblems({ version: 1, acceptedAt: 'not-a-date', findingIds: ['a', 'a'] }).join(' '),
      /duplicates/
    );
    assert.doesNotThrow(() => baselineProblems({ version: 1, acceptedAt: '2026-11-15T00:00:00Z', findingIds: {} }));
    assert.match(
      baselineProblems({ version: 1, acceptedAt: '2026-11-15T00:00:00Z', findingIds: {} }).join(' '),
      /array of strings/
    );
  });

  it('separates new findings from resolved ones', () => {
    const baseline = { findingIds: ['ORPHAN_STOCK_IN:a', 'ORPHAN_STOCK_IN:b'] };
    const current = auditWith({ orphan: [row('a'), row('c')] });
    const compared = compareWithBaseline(current, baseline);
    assert.equal(compared.knownCount, 2);
    assert.equal(compared.currentCount, 2);
    assert.deepEqual(compared.newKeys, ['ORPHAN_STOCK_IN:c']);
    assert.deepEqual(compared.resolvedKeys, ['ORPHAN_STOCK_IN:b']);
    assert.equal(compared.newFindings[0].transactionId, 'c');
  });

  it('treats every finding as new when no baseline has been accepted', () => {
    const compared = compareWithBaseline(auditWith({ orphan: [row('a')] }), null);
    assert.equal(compared.knownCount, 0);
    assert.equal(compared.newCount, 1);
    assert.deepEqual(compared.resolvedKeys, []);
  });

  it('builds a report that names the new row but not the thousands of known rows', () => {
    const audit = auditWith({ orphan: [row('a'), row('b')], scanned: 100 });
    const baseline = createBaseline(audit, { acceptedAt: '2026-11-15T00:00:00.000Z' });
    const current = auditWith({ orphan: [row('a'), row('b'), row('c')], scanned: 101 });
    const summary = buildMonitorSummary({
      checkedAt: '2026-11-15T01:00:00.000Z',
      audit: current,
      baseline,
      comparison: compareWithBaseline(current, baseline),
      auditExitCode: 1,
    });
    assert.equal(summary.status, 'NEW_FINDINGS');
    assert.equal(summary.comparison.newCount, 1);
    const markdown = formatMonitorMarkdown(summary);
    assert.match(markdown, /Product c/);
    assert.match(markdown, /New since baseline:\*\* 1/);
    assert.doesNotMatch(markdown, /Product a/);
  });

  it('builds a NOT CHECKED report without pretending the inventory is clean', () => {
    const summary = buildMonitorSummary({
      checkedAt: '2026-11-15T01:00:00.000Z',
      auditExitCode: 2,
      error: 'database unreachable',
    });
    assert.equal(summary.status, 'NOT_CHECKED');
    assert.match(formatMonitorMarkdown(summary), /database unreachable/);
    assert.match(formatMonitorMarkdown(summary), /No conclusion was drawn/);
  });
});

describe('audit:integrity:monitor — issue noise policy', () => {
  const summary = (newIds, status = newIds.length ? 'NEW_FINDINGS' : 'UNCHANGED') => ({
    status,
    comparison: { newFindingIds: newIds },
  });

  it('alerts once for a new set and stays quiet while that set is unchanged', () => {
    assert.deepEqual(shouldNotify(null, summary(['a'])), { action: 'alert' });
    assert.deepEqual(shouldNotify(summary(['a']), summary(['a'])), { action: 'none' });
    assert.deepEqual(shouldNotify(summary(['a']), summary(['a', 'b'])), { action: 'alert' });
  });

  it('alerts on recovery and not on a routine clean run', () => {
    assert.deepEqual(shouldNotify(summary(['a']), summary([])), { action: 'recovery' });
    assert.deepEqual(shouldNotify(summary([]), summary([])), { action: 'none' });
  });

  it('alerts when the audit stops being able to check, once per failure streak', () => {
    assert.deepEqual(shouldNotify(null, summary([], 'NOT_CHECKED')), { action: 'alert' });
    assert.deepEqual(shouldNotify(summary([], 'NOT_CHECKED'), summary([], 'NOT_CHECKED')), { action: 'none' });
  });

  it('reconciles a NOT_CHECKED alert when a later successful audit is clean', () => {
    const failed = { status: 'NOT_CHECKED', comparison: { newFindingIds: [] }, activeAlert: { kind: 'NOT_CHECKED', signature: 'not_checked' } };
    assert.deepEqual(shouldNotify(failed, summary([], 'UNCHANGED')), { action: 'recovery' });
    assert.deepEqual(shouldNotify(failed, summary(['a'], 'NEW_FINDINGS')), { action: 'alert' });
  });

  it('retries a failed notification because the delivered alert was left unchanged', () => {
    const desired = summary(['a']);
    const failed = {
      status: 'NEW_FINDINGS',
      comparison: { newFindingIds: ['a'] },
      notification: { action: 'failed', undelivered: true, intent: 'alert', stage: 'create' },
      activeAlert: null,
      notificationPending: { intent: 'alert', stage: 'create' },
    };
    assert.deepEqual(shouldNotify(failed, desired), { action: 'alert' });
    assert.ok(pendingNotificationFor(failed));
  });
});

describe('audit:integrity:monitor — lifecycle, baseline safety and safe output', () => {
  it('distinguishes current, newly detected, reappeared and resolved findings', () => {
    const baseline = { findingIds: ['ORPHAN_STOCK_IN:a', 'ORPHAN_STOCK_IN:b'] };
    const audit = auditWith({ orphan: [row('a'), row('c')] });
    const lifecycle = buildFindingLifecycle({
      audit,
      baseline,
      previousState: {
        currentKeys: ['ORPHAN_STOCK_IN:a', 'ORPHAN_STOCK_IN:b'],
        seenKeys: ['ORPHAN_STOCK_IN:a', 'ORPHAN_STOCK_IN:b', 'ORPHAN_STOCK_IN:c'],
      },
    });
    assert.deepEqual(lifecycle.currentKeys, ['ORPHAN_STOCK_IN:a', 'ORPHAN_STOCK_IN:c']);
    assert.equal(lifecycle.counts.newlyDetectedCount, 1);
    assert.deepEqual(lifecycle.newlyDetectedKeys, ['ORPHAN_STOCK_IN:c']);
    assert.equal(lifecycle.counts.reappearedCount, 1);
    assert.deepEqual(lifecycle.reappearedKeys, ['ORPHAN_STOCK_IN:c']);
    assert.equal(lifecycle.counts.brandNewCount, 0);
    assert.deepEqual(lifecycle.resolvedSincePreviousKeys, ['ORPHAN_STOCK_IN:b']);
  });

  it('validates the expected database in the accepted baseline', () => {
    const problems = baselineProblems(
      { version: 1, acceptedAt: '2026-11-15T00:00:00Z', findingIds: ['a'], database: 'inventoryai_dev_db' },
      { expectedDatabase: 'inventoryai_prod_db' }
    );
    assert.match(problems.join(' '), /baseline\.database/);
  });

  it('rejects unusable previous state instead of trusting it', () => {
    assert.match(previousStateProblems({ status: 'DONE', comparison: { newFindingIds: [] } }).join(' '), /not recognised/);
    assert.match(previousStateProblems({ status: 'UNCHANGED', comparison: {} }).join(' '), /must be an array/);
    assert.deepEqual(previousStateProblems(null), []);
  });

  it('formats public-safe issue output without tenant, product or raw transaction details', () => {
    const audit = auditWith({ orphan: [row('secret-txn-id', { name: 'Sensitive Tenant' })], scanned: 10 });
    const baseline = { version: 1, acceptedAt: '2026-11-15T00:00:00Z', findingIds: [] };
    const summary = buildMonitorSummary({
      runId: 'run-safe-1',
      checkedAt: '2026-11-15T01:00:00.000Z',
      audit,
      baseline,
      comparison: compareWithBaseline(audit, baseline),
      auditExitCode: 1,
    });
    const body = formatMonitorIssueMarkdownSafe(summary);
    assert.match(body, /New findings \(opaque references only\)/);
    assert.match(body, new RegExp(opaqueFindingRef('ORPHAN_STOCK_IN:secret-txn-id')));
    assert.doesNotMatch(body, /Sensitive Tenant/);
    assert.doesNotMatch(body, /Product secret-txn-id/);
    assert.doesNotMatch(body, /SKU-secret/);
    assert.doesNotMatch(body, /Shop Front/);
    assert.doesNotMatch(body, /secret-txn-id/);
    const safe = formatMonitorSafeOutput(summary);
    assert.match(safe, /status=NEW_FINDINGS/);
    assert.doesNotMatch(safe, /Sensitive Tenant|secret-txn-id/);
  });

  it('redacts connection strings and sensitive error text, and strips GitHub tokens from the audit child env', () => {
    const text = sanitizeIntegrityDetail('failed mongodb+srv://user:pass@cluster.example/db?x=1 token=abc123'); // secret-guard:allow (redaction test fixture; not a credential)
    assert.doesNotMatch(text, /user:pass|abc123/);
    assert.match(text, /mongodb:\/\/\[redacted\]/);
    assert.deepEqual(safeIntegrityError('mongodb+srv://secret').code, 'database_unavailable'); // secret-guard:allow (redaction test fixture; not a credential)
    const child = auditChildEnv({ PATH: '/bin', GH_TOKEN: 'secret', GITHUB_TOKEN: 'secret2', MONGODB_URI: 'mongodb://test' });
    assert.equal(child.GH_TOKEN, undefined);
    assert.equal(child.GITHUB_TOKEN, undefined);
    assert.equal(child.MONGODB_URI, 'mongodb://test');
    const ghEnv = ghChildEnv({ PATH: '/bin', GH_TOKEN: 'gh-token', MONGODB_URI: 'mongodb://secret', BACKUP_MONGODB_URI: 'mongodb://backup' });
    assert.equal(ghEnv.GH_TOKEN, 'gh-token');
    assert.equal(ghEnv.MONGODB_URI, undefined);
    assert.equal(ghEnv.BACKUP_MONGODB_URI, undefined);
  });
});

describe('audit:integrity:monitor — source guards', () => {
  it('never opens a database itself; the audit child is the only reader', () => {
    assert.match(cliSource, /audit-inventory-integrity\.mjs/);
    assert.match(cliSource, /spawnSync/);
    assert.match(cliSource, /auditChildEnv/);
    for (const source of [cliSource, libSource]) {
      assert.doesNotMatch(source, /from ['"]mongoose['"]/);
      assert.doesNotMatch(source, /\b(InventoryTransaction|Inventory|PurchaseOrder)\.(delete|update|insert|save|create)/);
      assert.doesNotMatch(source, /\b(deleteMany|updateMany|bulkWrite|insertMany|autoIndex\s*:\s*true)\b/);
    }
  });

  it('fails closed when the baseline is missing and uses safe issue formatting', () => {
    assert.match(cliSource, /readRequiredBaseline/);
    assert.match(cliSource, /baseline file is missing/);
    assert.doesNotMatch(cliSource, /issueBody\(/);
  });

  it('CLI refuses a missing baseline before running the audit', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'integrity-missing-baseline-'));
    try {
      const result = spawnSync(
        process.execPath,
        [
          path.join(serverRoot, 'scripts', 'monitor-inventory-integrity.mjs'),
          '--with-production',
          '--run-id=cli-missing-baseline',
          `--history-dir=${dir}`,
          `--baseline=${path.join(dir, 'missing-baseline.json')}`,
        ],
        { cwd: serverRoot, encoding: 'utf8', timeout: 30_000 }
      );
      assert.equal(result.status, 2);
      assert.match(result.stderr, /baseline file is missing/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('CLI refuses a corrupted baseline before running the audit', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'integrity-bad-baseline-'));
    try {
      const bad = path.join(dir, 'baseline.json');
      writeFileSync(bad, '{ not valid json');
      const result = spawnSync(
        process.execPath,
        [
          path.join(serverRoot, 'scripts', 'monitor-inventory-integrity.mjs'),
          '--with-production',
          '--run-id=cli-bad-baseline',
          `--history-dir=${dir}`,
          `--baseline=${bad}`,
        ],
        { cwd: serverRoot, encoding: 'utf8', timeout: 30_000 }
      );
      assert.equal(result.status, 2);
      assert.match(result.stderr, /baseline is unreadable or not valid JSON/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});