// Notification delivery and retry policy for the inventory-integrity monitor.
//
// All GitHub calls are replaced by a deterministic fake. These tests pin:
//   * paginated issue lookup (more than one 100-row page);
//   * pending state on failed create/comment/close and safe retry without
//     duplicate issues/comments;
//   * NOT_CHECKED -> clean recovery closing the issue exactly once;
//   * public-safe issue body (no tenant, product, SKU or raw transaction ids).

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  MONITOR_ISSUE_TITLE,
  activeAlertOf,
  buildMonitorSummary,
  compareWithBaseline,
} from '../scripts/lib/inventory-integrity-monitor.mjs';
import {
  findOpenIntegrityIssue,
  notifyIntegrityIssue,
  readIssueView,
} from '../scripts/lib/integrity-notifier.mjs';
import { opaqueFindingRef } from '../scripts/lib/integrity-security.mjs';

const NOW = () => new Date('2026-12-24T00:00:00.000Z');

function row(id, overrides = {}) {
  return {
    kind: 'ORPHAN_STOCK_IN',
    transactionId: id,
    business: { id: 'biz-secret', name: 'Sensitive Tenant' },
    product: { id: 'p-secret', name: 'Secret Product', sku: 'SECRET-SKU' },
    location: { id: 'l-secret', name: 'Secret Location' },
    quantity: 3,
    reason: 'Seeded movement',
    reference: 'SECRET-REF',
    createdAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function auditWith(rows) {
  return {
    database: 'inventoryai_prod_db',
    scannedStockIns: 10,
    totals: { orphanStockIns: rows.length, unreceiptedPoStockIns: 0, total: rows.length },
    findings: { orphanStockIns: rows, unreceiptedPoStockIns: [] },
  };
}

function summaryFor(rows, status = null) {
  const audit = auditWith(rows);
  const baseline = { version: 1, acceptedAt: '2026-11-15T00:00:00Z', findingIds: [] };
  const built = buildMonitorSummary({
    runId: 'run-1',
    checkedAt: '2026-12-24T00:00:00.000Z',
    audit,
    baseline,
    comparison: compareWithBaseline(audit, baseline),
    auditExitCode: rows.length ? 1 : 0,
  });
  if (status) built.status = status;
  return built;
}

class FakeIssueStore {
  constructor() {
    this.issues = [];
    this.nextNumber = 1;
    this.calls = [];
    this.failOn = null;
  }
  gh = (args) => {
    this.calls.push(args.join(' '));
    const joined = args.join(' ');
    if (this.failOn && this.failOn(args)) throw new Error('simulated gh failure');
    if (args[0] === 'api' && args[1].startsWith('repos/')) {
      const url = new URL(`https://example.invalid/${args[1]}`);
      const page = Number(url.searchParams.get('page') ?? 1);
      const perPage = Number(url.searchParams.get('per_page') ?? 100);
      const start = (page - 1) * perPage;
      return JSON.stringify(this.issues.slice(start, start + perPage).map((issue) => ({
        number: issue.number,
        title: issue.title,
        html_url: `https://example.invalid/issues/${issue.number}`,
        state: issue.state,
      })));
    }
    if (joined === 'repo view --json nameWithOwner --jq .nameWithOwner') return 'owner/repo';
    if (args[0] === 'issue' && args[1] === 'view') {
      const issue = this.issues.find((i) => i.number === Number(args[2]));
      if (!issue) throw new Error('issue not found');
      return JSON.stringify({ body: issue.body, comments: issue.comments.map((body) => ({ body })), state: issue.state });
    }
    if (args[0] === 'issue' && args[1] === 'create') {
      const title = args[args.indexOf('--title') + 1];
      const bodyFile = args[args.indexOf('--body-file') + 1];
      const issue = { number: this.nextNumber++, title, body: readFileSync(bodyFile, 'utf8'), comments: [], state: 'OPEN' };
      this.issues.push(issue);
      return `https://example.invalid/issues/${issue.number}`;
    }
    if (args[0] === 'issue' && args[1] === 'comment') {
      const issue = this.issues.find((i) => i.number === Number(args[2]));
      if (!issue) throw new Error('issue not found');
      const bodyIndex = args.indexOf('--body');
      const body = bodyIndex >= 0 ? args[bodyIndex + 1] : readFileSync(args[args.indexOf('--body-file') + 1], 'utf8');
      issue.comments.push(body);
      return 'commented';
    }
    if (args[0] === 'issue' && args[1] === 'close') {
      const issue = this.issues.find((i) => i.number === Number(args[2]));
      if (!issue) throw new Error('issue not found');
      issue.state = 'CLOSED';
      return 'closed';
    }
    throw new Error(`unexpected gh call: ${joined}`);
  };
}

describe('integrity notifier — pagination and safe content', () => {
  it('finds the existing issue beyond the first 100-row page', () => {
    const store = new FakeIssueStore();
    for (let i = 0; i < 100; i += 1) store.issues.push({ number: i + 1, title: `Other ${i}`, body: '', comments: [], state: 'OPEN' });
    store.issues.push({ number: 101, title: MONITOR_ISSUE_TITLE, body: '', comments: [], state: 'OPEN' });
    const found = findOpenIntegrityIssue({ gh: store.gh, repo: 'owner/repo', perPage: 100 });
    assert.equal(found.number, 101);
    assert.ok(store.calls.some((c) => c.includes('page=2')));
  });

  it('posts a public-safe issue body with opaque references and no tenant/raw ids', () => {
    const store = new FakeIssueStore();
    const dir = mkdtempSync(path.join(tmpdir(), 'integrity-notifier-'));
    try {
      const summary = summaryFor([row('secret-transaction-id')]);
      const result = notifyIntegrityIssue({
        summary,
        previous: null,
        historyDir: dir,
        gh: store.gh,
        now: NOW,
        repo: 'owner/repo',
      });
      assert.equal(result.notification.action, 'created');
      const body = store.issues[0].body;
      assert.match(body, new RegExp(opaqueFindingRef('ORPHAN_STOCK_IN:secret-transaction-id')));
      assert.doesNotMatch(body, /Sensitive Tenant|Secret Product|SECRET-SKU|Secret Location|secret-transaction-id|SECRET-REF/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('integrity notifier — failure and retry', () => {
  it('keeps the alert pending on create failure and creates it once on retry', () => {
    const store = new FakeIssueStore();
    const dir = mkdtempSync(path.join(tmpdir(), 'integrity-notifier-'));
    try {
      const summary = summaryFor([row('a')]);
      store.failOn = (args) => args[1] === 'create';
      const first = notifyIntegrityIssue({ summary, previous: null, historyDir: dir, gh: store.gh, now: NOW, repo: 'owner/repo' });
      assert.equal(first.notification.action, 'failed');
      assert.equal(first.notification.undelivered, true);
      assert.equal(first.activeAlert, null);
      assert.equal(first.notificationPending.intent, 'alert');
      assert.equal(store.issues.length, 0);

      const previous = { ...summary, activeAlert: first.activeAlert, notification: first.notification, notificationPending: first.notificationPending };
      store.failOn = null;
      store.calls = [];
      const retry = notifyIntegrityIssue({ summary, previous, historyDir: dir, gh: store.gh, now: NOW, repo: 'owner/repo' });
      assert.equal(retry.notification.action, 'created');
      assert.equal(retry.notificationPending, null);
      assert.equal(store.issues.length, 1);
      const creates = store.calls.filter((c) => c.startsWith('issue create'));
      assert.equal(creates.length, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('retries a failed comment without duplicating it', () => {
    const store = new FakeIssueStore();
    const dir = mkdtempSync(path.join(tmpdir(), 'integrity-notifier-'));
    try {
      store.issues.push({ number: 1, title: MONITOR_ISSUE_TITLE, body: 'existing', comments: [], state: 'OPEN' });
      const summary = summaryFor([row('a')]);
      store.failOn = (args) => args[1] === 'comment';
      const first = notifyIntegrityIssue({ summary, previous: null, historyDir: dir, gh: store.gh, now: NOW, repo: 'owner/repo' });
      assert.equal(first.notification.action, 'failed');
      assert.equal(first.notificationPending.stage, 'comment');
      const previous = { ...summary, activeAlert: first.activeAlert, notification: first.notification, notificationPending: first.notificationPending };
      store.failOn = null;
      const retry = notifyIntegrityIssue({ summary, previous, historyDir: dir, gh: store.gh, now: NOW, repo: 'owner/repo' });
      assert.equal(retry.notification.action, 'updated');
      assert.equal(store.issues[0].comments.length, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('recovers a NOT_CHECKED alert by commenting once and closing once, with retry on close failure', () => {
    const store = new FakeIssueStore();
    const dir = mkdtempSync(path.join(tmpdir(), 'integrity-notifier-'));
    try {
      const failed = summaryFor([], 'NOT_CHECKED');
      const opened = notifyIntegrityIssue({ summary: failed, previous: null, historyDir: dir, gh: store.gh, now: NOW, repo: 'owner/repo' });
      assert.equal(opened.notification.action, 'created');
      assert.equal(opened.activeAlert.kind, 'NOT_CHECKED');
      assert.equal(store.issues.length, 1);

      const clean = summaryFor([], 'UNCHANGED');
      const previous = { ...failed, activeAlert: opened.activeAlert, notification: opened.notification };
      store.failOn = (args) => args[1] === 'close';
      const closeFailed = notifyIntegrityIssue({ summary: clean, previous, historyDir: dir, gh: store.gh, now: NOW, repo: 'owner/repo' });
      assert.equal(closeFailed.notification.action, 'failed');
      assert.equal(closeFailed.notificationPending.intent, 'recovery');
      assert.equal(closeFailed.notificationPending.stage, 'close');
      assert.equal(store.issues[0].comments.length, 1);

      const retryPrevious = { ...clean, activeAlert: closeFailed.activeAlert, notification: closeFailed.notification, notificationPending: closeFailed.notificationPending };
      store.failOn = null;
      const recovered = notifyIntegrityIssue({ summary: clean, previous: retryPrevious, historyDir: dir, gh: store.gh, now: NOW, repo: 'owner/repo' });
      assert.equal(recovered.notification.action, 'recovered');
      assert.equal(recovered.activeAlert, null);
      assert.equal(store.issues[0].state, 'CLOSED');
      assert.equal(store.issues[0].comments.length, 1, 'recovery comment was not posted twice');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not duplicate a comment when an identical alert is retried after a marker already landed', () => {
    const store = new FakeIssueStore();
    const dir = mkdtempSync(path.join(tmpdir(), 'integrity-notifier-'));
    try {
      const summary = summaryFor([row('a')]);
      const first = notifyIntegrityIssue({ summary, previous: null, historyDir: dir, gh: store.gh, now: NOW, repo: 'owner/repo' });
      assert.equal(store.issues[0].comments.length, 0);
      assert.equal(first.notification.action, 'created');

      const second = notifyIntegrityIssue({
        summary,
        previous: { ...summary, activeAlert: first.activeAlert, notification: first.notification },
        historyDir: dir,
        gh: store.gh,
        now: NOW,
        repo: 'owner/repo',
      });
      assert.equal(second.notification.action, 'none');
      assert.equal(store.issues.length, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads an issue view through gh', () => {
    const store = new FakeIssueStore();
    store.issues.push({ number: 7, title: 'x', body: 'body', comments: ['c1'], state: 'OPEN' });
    const view = readIssueView(7, store.gh, 'owner/repo');
    assert.equal(view.state, 'OPEN');
    assert.deepEqual(view.comments, [{ body: 'c1' }]);
  });

  it('derives active alert from old history shape when activeAlert is absent', () => {
    assert.deepEqual(activeAlertOf({ status: 'NOT_CHECKED', comparison: { newFindingIds: [] } }), {
      kind: 'NOT_CHECKED', signature: 'not_checked', issueNumber: null,
    });
  });
});
