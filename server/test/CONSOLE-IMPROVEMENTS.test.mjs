// Console improvements regression coverage — DB-free, browser-free.
//
// WHY THIS EXISTS. The Internal Operations Console is plain served JavaScript with no build step,
// so a rendering helper (an attestation label, a timezone suffix, a hash deep link, a backup strip)
// can regress silently. These tests load the REAL `platform-console/public/app.js` into a small
// DOM stub in a Node VM, drive the same functions the browser calls, and pin the behaviour the
// console improvements rely on:
//
//   * P1 — scheduled and Worker-dispatch attestation display states (VERIFIED / UNATTESTED / NO CLAIM);
//   * P3 — the Windows-only backup schedule controls are hidden on a non-Windows host;
//   * P5 — UTC-labelled fields render in UTC; local times carry their zone;
//   * P4 — per-run alert state and minimal provenance mapping;
//   * P2 — the Overview/Live backup strip, including unavailable and missed-run states;
//   * W9 — README-only restore verification evidence is parsed and never shown as a database restore;
//   * W11 — no misleading "backup status unavailable" or "None missing" wording remains;
//   * P8 — hash deep links resolve only to views the signed-in admin may open;
//   * P6 — a 403/429 GitHub refusal is cached for the longer refusal window and the last
//     successful read time is carried.
//
// No database, no network, no credential: the DOM is a stub and GitHub is a fake fetch.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { it, beforeEach } from 'node:test';

import { unitSuite } from './testEnv.mjs';
import {
  PlatformBackupError,
  assertScheduleHost,
  mapBackupRunRecord,
  parseRestoreReadme,
  readRestoreEvidence,
} from '../src/services/platformBackups.service.ts';
import {
  DEFAULT_REFUSAL_CACHE_MS,
  readBackupActionsStatus,
  resetBackupActionsCache,
} from '../src/services/backupActionsStatus.service.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(here, '..');
const repoRoot = path.resolve(serverRoot, '..');
const appSource = readFileSync(path.join(serverRoot, 'platform-console', 'public', 'app.js'), 'utf8');

/** A tiny DOM node: children, text, classes and the handful of properties the console writes. */
function makeNode(tag) {
  return {
    tagName: String(tag).toUpperCase(),
    nodeType: 1,
    children: [],
    parentNode: null,
    className: '',
    textContent: '',
    hidden: false,
    disabled: false,
    value: '',
    dataset: {},
    attributes: {},
    style: {},
    classList: { add() {}, remove() {}, contains() { return false; } },
    get firstChild() { return this.children[0] || null; },
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
    removeChild(child) { const i = this.children.indexOf(child); if (i >= 0) this.children.splice(i, 1); return child; },
    setAttribute(name, value) { this.attributes[name] = value; },
    getAttribute(name) { return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null; },
    addEventListener() {},
    removeEventListener() {},
    focus() {},
    scrollIntoView() {},
    closest() { return null; },
    querySelectorAll() { return []; },
    querySelector() { return null; },
  };
}

/** Load the real app.js into a VM with a stub DOM; returns the read-only test seam and the DOM. */
function loadConsole(options = {}) {
  const nodes = new Map();
  const byId = (id) => {
    if (!nodes.has(id)) nodes.set(id, makeNode('div'));
    return nodes.get(id);
  };
  const documentListeners = {};
  const intervals = [];
  const document = {
    readyState: options.readyState || 'loading',
    cookie: '',
    hidden: options.hidden === true,
    createElement: (tag) => makeNode(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
    getElementById: (id) => byId(id),
    querySelectorAll: () => [],
    querySelector: () => null,
    addEventListener(type, fn) { (documentListeners[type] = documentListeners[type] || []).push(fn); },
  };
  const window = {
    __PLATFORM_CONSOLE__: { apiOrigin: 'https://api.example.test' },
    location: { hash: '' },
    history: { replaceState() {} },
    localStorage: { getItem() { return null; }, setItem() {} },
    addEventListener() {},
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval(fn, ms) { intervals.push({ fn, ms }); return intervals.length; },
    open() {},
  };
  const context = {
    window,
    document,
    navigator: { clipboard: { writeText: async () => {} } },
    location: window.location,
    history: window.history,
    localStorage: window.localStorage,
    fetch: options.fetch || (async () => { throw new Error('no network in this test'); }),
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    console,
  };
  vm.createContext(context);
  vm.runInContext(appSource, context, { filename: 'platform-console/public/app.js' });
  const api = window.__inventoryConsoleTest;
  assert.ok(api, 'the console test seam is exposed');
  return { api, nodes, byId, window, document, documentListeners, intervals };
}

/** All visible text under a node, in document order. */
function textOf(node) {
  const out = [];
  const walk = (current) => {
    if (!current) return;
    if (current.nodeType === 3) { out.push(current.textContent); return; }
    if (!current.children || current.children.length === 0) {
      if (current.textContent) out.push(current.textContent);
      return;
    }
    if (current.textContent && current.children.length === 0) out.push(current.textContent);
    for (const child of current.children) walk(child);
  };
  walk(node);
  return out.join(' ').replace(/\s+/g, ' ').trim();
}

/** Read every card (label, value, detail, tone) rendered into a cards host. */
function cardsOf(host) {
  return host.children.map((card) => {
    const [label, value, detail] = card.children;
    return {
      label: label ? label.textContent : '',
      value: value ? value.textContent : '',
      detail: detail ? detail.textContent : '',
      tone: value ? value.className : '',
    };
  });
}

/** A complete /backups payload, shaped exactly as getBackupReport() returns it. */
function backupReport(overrides = {}) {
  const base = {
    host: {
      available: false,
      platform: 'linux',
      warnings: [],
      archiveDir: '/opt/render/inventory-ai-backups/archives',
      copyDir: '',
      copyDirExists: false,
      schedulerLog: '/opt/render/x.log',
      taskName: 'InventoryAI Daily Encrypted Backup',
    },
    schedule: {
      time: '03:00',
      timeZone: 'Asia/Manila',
      retention: { maxAgeDays: 7 },
      task: { state: 'unknown', lastResult: null, lastRunTime: null },
      workflow: { available: true, cron: '5 * * * *', expectedPerDay: 4, skipHours: 5, nextScheduledAt: '2026-12-19T09:05:00Z', reason: null },
      observed: { windowDays: 7, scheduledRuns: 14, dispatchedRuns: 0, automatedRuns: 14, perDay: 2, lastScheduledAt: null, belowExpectation: true, detail: '14 automated run(s)' },
    },
    destination: { kind: 'r2', remote: 'r2:inventoryai-backups/backups' },
    health: {
      state: 'fresh', fresh: true, ageHours: 5.2, maxAgeHours: 30, alertingHealthy: true, lastAlertError: null,
      scheduledAttested: true, attestationReason: null, attestedAt: '2026-12-19T01:57:41.383Z', scheduledRunId: 'b84b9a18-5e18-490e-87fe-514da6a3e6bd',
      dispatchedAttested: false, dispatchedAttestationReason: 'no run has claimed a dispatched execution', dispatchedAttestedAt: null, dispatchedRunId: null,
      cadence: { state: 'ok', warning: false, overdue: false, lastVerifiedAt: '2026-12-19T01:57:41.383Z', ageHours: 5.2, warningAfterHours: 12, overdueAfterHours: 18 },
    },
    restore: {
      available: false, date: null, archive: null, result: null, collections: null, documents: null, indexes: null,
      durationMs: null, verificationOnly: false, checks: null, note: 'No restore drill report was found on this host.',
    },
    archives: [],
    runs: [],
    history: { source: 'durable', note: 'Durable records' },
    cleanup: { policy: { maxAgeDays: 7 }, latest: null, history: [] },
    cadence: {
      windowHours: 24, required: 4, scheduledRuns: 3, dispatchedRuns: 1, automatedRuns: 4, missed: false, detail: '4 automated runs landed',
      state: 'ok', warning: false, overdue: false, lastVerifiedAt: '2026-12-19T01:57:41.383Z', ageHours: 5.2, warningAfterHours: 12, overdueAfterHours: 18,
    },
    key: { available: true, expiresAt: '2028-12-03T03:20:00Z', status: 'ok', daysRemaining: 714, uid: 'Inventory AI', fingerprint: 'E8990DA9908758B5898CA80EC73A87C7B922757C' },
    asOf: '2026-12-19T08:14:00Z',
  };
  return {
    ...base,
    ...overrides,
    host: { ...base.host, ...(overrides.host || {}) },
    health: { ...base.health, ...(overrides.health || {}) },
    restore: { ...base.restore, ...(overrides.restore || {}) },
  };
}

unitSuite('P1 — scheduled and Worker-dispatch attestation display states', () => {
  it('labels VERIFIED, UNATTESTED and NO CLAIM distinctly and tones them', () => {
    const { api } = loadConsole();
    assert.equal(api.attestationLabel(true, 'r1'), 'VERIFIED');
    assert.equal(api.attestationTone(true, 'r1'), 'good');
    assert.equal(api.attestationLabel(false, 'r1'), 'UNATTESTED');
    assert.equal(api.attestationTone(false, 'r1'), 'bad');
    assert.equal(api.attestationLabel(false, null), 'NO CLAIM');
    assert.equal(api.attestationTone(false, null), '');
  });

  it('shows the reason, run id and finish time for an unattested Worker claim', () => {
    const { api } = loadConsole();
    const detail = api.attestationDetail(false, 'dispatch source was missing, not cloudflare-worker', '2026-12-19T07:06:00Z', 'd15a-1');
    assert.match(detail, /dispatch source was missing, not cloudflare-worker/);
    assert.match(detail, /run d15a-1/);
    assert.match(detail, /finished/);
    const verified = api.attestationDetail(true, null, '2026-12-19T01:57:41.383Z', 'b84b');
    assert.match(verified, /Run b84b/);
    assert.doesNotMatch(verified, /B84B/);
  });

  it('renders both attestation cards and host lines from the existing /backups health fields', () => {
    const { api, nodes } = loadConsole();
    api.setState({ admin: { capabilities: ['platform.admin.manage', 'platform.metrics.read'] } });
    api.renderBackups(backupReport({
      health: {
        dispatchedAttested: true, dispatchedAttestationReason: null,
        dispatchedAttestedAt: '2026-12-19T07:06:41.000Z', dispatchedRunId: 'd15a-7c40-0000-4000-8000-000000000001',
      },
    }));
    const cards = cardsOf(nodes.get('backup-cards'));
    const scheduled = cards.find((card) => card.label === 'Scheduled attestation');
    const worker = cards.find((card) => card.label === 'Worker dispatch attestation');
    assert.ok(scheduled, 'the scheduled attestation card exists');
    assert.ok(worker, 'the Worker dispatch attestation card exists');
    assert.equal(scheduled.value, 'VERIFIED');
    assert.match(scheduled.tone, /good/);
    assert.match(scheduled.detail, /b84b9a18/);
    assert.equal(worker.value, 'VERIFIED');
    assert.match(worker.tone, /good/);
    assert.match(worker.detail, /d15a-7c40/);
    const lines = nodes.get('backup-host').children.map((p) => p.textContent);
    assert.ok(lines.some((line) => /^Scheduled attestation: VERIFIED · Run b84b9a18/.test(line)));
    assert.ok(lines.some((line) => /^Worker dispatch attestation: VERIFIED · Run d15a-7c40/.test(line)));

    // A Worker claim with a missing marker is UNATTESTED with its reason.
    api.renderBackups(backupReport({
      health: {
        dispatchedAttested: false, dispatchedAttestationReason: 'dispatch source was missing, not cloudflare-worker',
        dispatchedAttestedAt: '2026-12-19T07:06:41.000Z', dispatchedRunId: 'd15a-bad',
      },
    }));
    const badCards = cardsOf(nodes.get('backup-cards'));
    const badWorker = badCards.find((card) => card.label === 'Worker dispatch attestation');
    assert.equal(badWorker.value, 'UNATTESTED');
    assert.match(badWorker.tone, /bad/);
    assert.match(badWorker.detail, /dispatch source was missing/);

    // No dispatch ever claimed: NO CLAIM (neutral), with the API's reason.
    api.renderBackups(backupReport());
    const none = cardsOf(nodes.get('backup-cards')).find((card) => card.label === 'Worker dispatch attestation');
    assert.equal(none.value, 'NO CLAIM');
    assert.doesNotMatch(none.tone, /bad|good/);
    assert.match(none.detail, /no run has claimed a dispatched execution/);
  });
});

unitSuite('P3 — Windows-only backup controls on Linux vs Windows', () => {
  it('hides the schedule panel on a Linux host and never touches the Windows-only buttons', () => {
    const { api, nodes } = loadConsole();
    api.setState({ admin: { capabilities: ['platform.admin.manage', 'platform.metrics.read'] } });
    api.renderBackups(backupReport({ host: { platform: 'linux' } }));
    assert.equal(nodes.get('backup-schedule-panel').hidden, true);
    assert.equal(nodes.has('backup-run-now'), false, 'Run a backup now is not touched on a Linux host');
    assert.equal(nodes.has('backup-schedule-save'), false, 'Save schedule is not touched on a Linux host');
    const lines = nodes.get('backup-host').children.map((p) => p.textContent).join('\n');
    assert.doesNotMatch(lines, /Laptop scheduled task/);
    assert.match(lines, /Windows Scheduled Task and local archive directory: not applicable on this linux API host/);
  });

  it('keeps the Windows schedule form and capability-gated buttons on a Windows host', () => {
    const { api, nodes } = loadConsole();
    api.setState({ admin: { capabilities: ['platform.admin.manage', 'platform.metrics.read'] } });
    api.renderBackups(backupReport({ host: { platform: 'win32', available: true, copyDirExists: true } }));
    assert.equal(nodes.get('backup-schedule-panel').hidden, false);
    assert.equal(nodes.get('backup-run-now').hidden, false);
    assert.equal(nodes.get('backup-schedule-save').hidden, false);
    assert.equal(nodes.get('backup-time').value, '03:00');
    assert.equal(nodes.get('backup-time').disabled, false);
    const lines = nodes.get('backup-host').children.map((p) => p.textContent).join('\n');
    assert.match(lines, /Laptop scheduled task \(not the scheduler\)/);

    // A viewer without platform.admin.manage sees the form disabled and the buttons hidden.
    api.setState({ admin: { capabilities: ['platform.metrics.read'] } });
    api.renderBackups(backupReport({ host: { platform: 'win32', available: true, copyDirExists: true } }));
    assert.equal(nodes.get('backup-time').disabled, true);
    assert.equal(nodes.get('backup-run-now').hidden, true);
    assert.equal(nodes.get('backup-schedule-save').hidden, true);
  });
});

unitSuite('P5 — timezone labels and UTC formatting', () => {
  it('renders UTC-labelled values in UTC regardless of the browser zone', () => {
    const { api } = loadConsole();
    assert.equal(api.formatUtcTime('2026-12-19T01:57:41.383Z'), '01:57 UTC');
    assert.equal(api.formatUtcDateTime('2026-12-19T01:57:41.383Z'), 'Dec 19, 2026, 01:57 UTC');
    assert.equal(api.formatUtcDateTime('2026-01-05T23:05:00.000Z'), 'Jan 5, 2026, 23:05 UTC');
    assert.equal(api.formatUtcDateTime(null), '—');
  });

  it('carries a zone on local-time values so they cannot be read as UTC', () => {
    const { api } = loadConsole();
    const rendered = api.formatTime('2026-12-19T01:57:41.383Z');
    assert.match(rendered, /Dec 19/);
    assert.match(rendered, /(GMT|UTC|Z$|[A-Z]{2,5})/, 'local time includes its zone');
    assert.equal(api.formatTime(undefined), '—');
  });
});

unitSuite('P4 — backup alert state and provenance mapping', () => {
  it('maps only whitelisted provenance and alert fields from a durable record', () => {
    const record = {
      runId: 'd15a-1',
      trigger: 'DISPATCHED',
      startedAt: '2026-12-19T07:05:00.000Z',
      finishedAt: '2026-12-19T07:06:41.000Z',
      outcome: 'SUCCESS',
      archive: 'a.tar.gz.gpg',
      sha256: 'a'.repeat(64),
      sizeBytes: 1234,
      offsite: 'verified',
      destinations: [{ name: 'r2', secretToken: 'must-not-cross' }],
      pruned: [],
      deletions: [],
      retention: null,
      detail: null,
      provenance: {
        source: 'github-actions', event: 'workflow_dispatch', runId: '50400000000', runAttempt: 1,
        repository: 'nreffejzxc/inventory-ai', workflowRef: 'nreffejzxc/inventory-ai/.github/workflows/backup-daily.yml@refs/heads/main',
        ref: 'refs/heads/main', sha: 'b'.repeat(40), actor: 'nreffejzxc', runner: { name: 'runner', os: 'Linux', arch: 'X64' },
        host: 'runner', platform: 'linux', dispatchSource: 'cloudflare-worker',
      },
      alert: { kind: 'CADENCE', sentAt: '2026-12-19T07:07:00.000Z', error: null },
    };
    const mapped = mapBackupRunRecord(record);
    assert.deepEqual(mapped.provenance, {
      source: 'github-actions',
      event: 'workflow_dispatch',
      dispatchSource: 'cloudflare-worker',
      workflowRef: 'nreffejzxc/inventory-ai/.github/workflows/backup-daily.yml@refs/heads/main',
      platform: 'linux',
    });
    assert.deepEqual(mapped.alert, { kind: 'CADENCE', sentAt: '2026-12-19T07:07:00.000Z', error: null });
    assert.equal(mapped.trigger, 'DISPATCHED');
    assert.equal(mapped.runId, 'd15a-1');
    assert.equal(JSON.stringify(mapped).includes('must-not-cross'), false, 'no extra fields cross the whitelist');

    const empty = mapBackupRunRecord({ ...record, provenance: null, alert: { kind: null, sentAt: null, error: null } });
    assert.equal(empty.provenance, null);
    assert.deepEqual(empty.alert, { kind: null, sentAt: null, error: null });
  });

  it('names the source and the alert state for the Recent runs columns', () => {
    const { api } = loadConsole();
    assert.equal(api.provenanceSource({ event: 'schedule' }), 'GitHub schedule');
    assert.equal(api.provenanceSource({ event: 'workflow_dispatch', dispatchSource: 'cloudflare-worker' }), 'Worker dispatch');
    assert.equal(api.provenanceSource({ event: 'workflow_dispatch' }), 'Manual dispatch');
    assert.equal(api.provenanceSource(null), '—');
    assert.match(api.alertState({ kind: 'FAILED', sentAt: '2026-12-19T07:07:00Z', error: null }), /^FAILED sent /);
    assert.equal(api.alertState({ kind: 'FAILED', sentAt: null, error: 'Brevo 401' }), 'FAILED NOT delivered: Brevo 401');
    assert.equal(api.alertState({ kind: 'CADENCE', sentAt: null, error: null }), 'CADENCE pending');
    assert.equal(api.alertState({ kind: null, sentAt: null, error: null }), '—');
  });

  it('renders Run id, Source and Alert columns in Recent runs', () => {
    const { api, nodes } = loadConsole();
    api.setState({ admin: { capabilities: ['platform.metrics.read'] } });
    api.renderBackups(backupReport({
      runs: [
        {
          runId: 'd15a-1', trigger: 'DISPATCHED', startedAt: '2026-12-19T07:05:00Z', finishedAt: '2026-12-19T07:06:41Z', outcome: 'SUCCESS',
          archive: 'a.tar.gz.gpg', sha256: 'a'.repeat(64), detail: null,
          provenance: { source: 'github-actions', event: 'workflow_dispatch', dispatchSource: 'cloudflare-worker', workflowRef: 'x', platform: 'linux' },
          alert: { kind: 'CADENCE', sentAt: '2026-12-19T07:07:00Z', error: null },
        },
        {
          runId: 'fail-1', trigger: 'MANUAL', startedAt: '2026-12-19T08:00:00Z', finishedAt: '2026-12-19T08:00:10Z', outcome: 'FAILED',
          archive: null, sha256: null, detail: 'gpg failed', provenance: null,
          alert: { kind: 'FAILED', sentAt: null, error: 'Brevo 401' },
        },
      ],
    }));
    const text = textOf(nodes.get('backup-runs'));
    for (const expected of ['Run id', 'Source', 'Alert', 'd15a-1', 'Worker dispatch', 'CADENCE sent', 'fail-1', 'FAILED NOT delivered: Brevo 401']) {
      assert.ok(text.includes(expected), `Recent runs shows ${expected}`);
    }
  });
});

unitSuite('P2 — Overview and Live backup summary strip', () => {
  it('shows freshness, independent cadence, trigger split and attestation for a healthy backup state', () => {
    const { api } = loadConsole();
    const host = makeNode('div');
    api.renderBackupStrip(host, {
      available: true, state: 'fresh', fresh: true, ageHours: 1, maxAgeHours: 30,
      missedScheduledRuns: false, automatedRunsLast24h: 4, dispatchedRunsLast24h: 1, scheduledRunsLast24h: 3,
      required: 4, scheduledAttested: true, dispatchedAttested: true, dispatchedRunId: 'r1',
      cadence: { state: 'ok', warning: false, overdue: false, lastVerifiedAt: '2026-12-19T01:57:41.383Z', ageHours: 1, warningAfterHours: 12, overdueAfterHours: 18 },
    });
    const text = textOf(host);
    assert.match(text, /Backups fresh/);
    assert.match(text, /Age 1 h \/ 30 h/);
    assert.match(text, /Cadence OK/);
    assert.match(text, /Verified deliveries \(24 h\) 4 \/ 4/);
    assert.doesNotMatch(text, /missed-run alert/);
    assert.match(text, /Trigger split 3 scheduled · 1 Worker-dispatched/);
    assert.match(text, /Scheduled attestation verified/);
    assert.match(text, /Worker attestation Worker dispatch verified/);
  });

  it('marks an independent cadence warning/overdue and an unattested Worker dispatch without a legacy missed-run alarm', () => {
    const { api } = loadConsole();
    for (const [state, tone] of [['warning', 'warn'], ['overdue', 'bad'], ['missing', 'bad'], ['unreadable', 'bad']]) {
      const host = makeNode('div');
      api.renderBackupStrip(host, {
        available: true, state: 'fresh', fresh: true, ageHours: 5.2, maxAgeHours: 30,
        missedScheduledRuns: true, automatedRunsLast24h: 3, dispatchedRunsLast24h: 1, scheduledRunsLast24h: 2,
        required: 4, scheduledAttested: true, dispatchedAttested: false, dispatchedRunId: 'r2',
        cadence: { state, warning: state === 'warning', overdue: state === 'overdue', lastVerifiedAt: null, ageHours: null, warningAfterHours: 12, overdueAfterHours: 18 },
      });
      const text = textOf(host);
      assert.match(text, new RegExp('Cadence ' + state.toUpperCase()));
      assert.match(text, /Verified deliveries \(24 h\) 3 \/ 4/);
      assert.doesNotMatch(text, /missed-run alert/);
      assert.match(text, /Worker attestation Worker dispatch UNATTESTED/);
      const dots = host.children.map((item) => item.children[0].className);
      // Freshness is fresh (no bad dot), the cadence dot carries its tone, and the unattested Worker is bad.
      const cadenceItem = host.children.find((item) => textOf(item).includes('Cadence '));
      assert.ok(cadenceItem.children[0].className.includes(tone));
      assert.equal(dots.filter((name) => name.includes('bad')).length, state === 'overdue' || state === 'missing' || state === 'unreadable' ? 2 : 1);
    }
  });

  it('renders an independent Cadence card and host line on the Backups page', () => {
    const { api, nodes } = loadConsole();
    for (const [state, label, detail] of [
      ['ok', 'OK', /newest verified delivery 5\.2 h ago/],
      ['warning', 'WARNING', /warning 12 h · overdue 18 h/],
      ['overdue', 'OVERDUE', /warning 12 h · overdue 18 h/],
      ['missing', 'MISSING', /No verified automated delivery has been recorded/],
      ['unreadable', 'UNREADABLE', /The cadence history could not be read/],
    ]) {
      const view = { state, warning: state === 'warning', overdue: state === 'overdue', lastVerifiedAt: null, ageHours: state === 'ok' || state === 'warning' || state === 'overdue' ? 5.2 : null, warningAfterHours: 12, overdueAfterHours: 18 };
      const base = backupReport();
      api.renderBackups({
        ...base,
        health: { ...base.health, cadence: view },
        cadence: { ...base.cadence, ...view },
      });
      const cardList = cardsOf(nodes.get('backup-cards'));
      const cadenceCard = cardList.find((card) => card.label === 'Cadence');
      assert.ok(cadenceCard, 'Cadence card is present');
      assert.equal(cadenceCard.value, label);
      assert.match(cadenceCard.detail, detail);
      const verifiedCard = cardList.find((card) => card.label === 'Verified deliveries (24h)');
      assert.ok(verifiedCard, 'Verified deliveries card is present');
      assert.equal(verifiedCard.value, '4 / 4');
      assert.match(verifiedCard.detail, new RegExp('cadence ' + label));
      const host = textOf(nodes.get('backup-host'));
      assert.match(host, new RegExp('Cadence: ' + label));
      assert.doesNotMatch(host, /MISSED-RUN ALERT/);
      assert.ok(host.includes('Cadence detail: 4 automated runs landed'));
    }
  });

  it('shows unavailable and missing summaries as unavailable rather than healthy', () => {
    const { api } = loadConsole();
    const unavailable = makeNode('div');
    api.renderBackupStrip(unavailable, { available: false, reason: 'The backup freshness check could not run.' });
    const text = textOf(unavailable);
    assert.match(text, /Backups unavailable/);
    assert.match(text, /The backup freshness check could not run\./);
    assert.equal(unavailable.children[0].children[0].className.includes('bad'), true);

    const missing = makeNode('div');
    api.renderBackupStrip(missing, undefined);
    assert.match(textOf(missing), /Backups unavailable/);
  });
});

unitSuite('W9 — restore verification evidence', () => {
  it('parses the 2026-12-08 README-only dry-run record as verification, not a restore', () => {
    const readme = readFileSync(path.join(repoRoot, 'docs', 'evidence', 'restore-drill-2026-12-08', 'README.md'), 'utf8');
    const parsed = parseRestoreReadme(readme);
    assert.ok(parsed, 'the README record is parsed');
    assert.equal(parsed.archive, 'inventoryai_prod_db-20261208T014002Z.tar.gz.gpg');
    assert.equal(parsed.collections, 37);
    assert.equal(parsed.documents, 47230);
    assert.equal(parsed.indexes, 145);
    assert.ok(parsed.checks.some((check) => /^SHA-256 against the sidecar: pass/.test(check)));
    assert.ok(parsed.checks.some((check) => /^Decryption \(GPG\): pass/.test(check)));
    assert.ok(parsed.checks.some((check) => /^Archive listing validated: pass/.test(check)));
    assert.ok(parsed.checks.some((check) => /^Files matched against the manifest: pass/.test(check)));
    // A prose line is not a check.
    assert.ok(parsed.checks.every((check) => /: pass/.test(check)));
  });

  it('surfaces the newest evidence: the 2026-12-13 JSON pass is a real drill', () => {
    const restore = readRestoreEvidence(repoRoot);
    assert.equal(restore.available, true);
    assert.equal(restore.date, '2026-12-13');
    assert.equal(restore.verificationOnly, false);
    assert.equal(restore.result, 'pass');
    assert.equal(restore.archive, 'inventoryai_prod_db-20261213T124222Z.tar.gz.gpg');
    assert.equal(restore.collections, 37);
    assert.equal(restore.documents, 47401);
    assert.equal(restore.indexes, 145);
    assert.equal(restore.durationMs, 10900);
    assert.equal(restore.checks, null);
    assert.match(restore.note, /A drill restores one archive into a scratch database/);
  });

  it('keeps a newer README-only dry-run as verificationOnly after a JSON pass', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'console-drill-test-'));
    try {
      const older = path.join(root, 'docs', 'evidence', 'restore-drill-2026-12-07');
      const newer = path.join(root, 'docs', 'evidence', 'restore-drill-2026-12-08');
      mkdirSync(older, { recursive: true });
      mkdirSync(newer, { recursive: true });
      writeFileSync(path.join(older, 'drill-report.json'), JSON.stringify({ archive: 'a.tar.gz.gpg', result: 'pass', collections: 37, documents: 47230, indexes: 145, durationMs: 10092 }));
      const readme = readFileSync(path.join(repoRoot, 'docs', 'evidence', 'restore-drill-2026-12-08', 'README.md'), 'utf8');
      writeFileSync(path.join(newer, 'README.md'), readme);
      const restore = readRestoreEvidence(root);
      assert.equal(restore.available, true);
      assert.equal(restore.date, '2026-12-08');
      assert.equal(restore.verificationOnly, true);
      assert.equal(restore.archive, 'inventoryai_prod_db-20261208T014002Z.tar.gz.gpg');
      assert.match(restore.note, /VERIFICATION — dry-run only; no database restore performed\./);
      assert.ok(Array.isArray(restore.checks) && restore.checks.length >= 4);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps a JSON drill report as a real drill (not verificationOnly)', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'console-drill-test-'));
    try {
      const dir = path.join(root, 'docs', 'evidence', 'restore-drill-2026-12-07');
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, 'drill-report.json'), JSON.stringify({ archive: 'a.tar.gz.gpg', result: 'pass', collections: 37, documents: 47230, indexes: 145, durationMs: 10092 }));
      const restore = readRestoreEvidence(root);
      assert.equal(restore.available, true);
      assert.equal(restore.date, '2026-12-07');
      assert.equal(restore.verificationOnly, false);
      assert.equal(restore.result, 'pass');
      assert.equal(restore.checks, null);
      assert.equal(restore.collections, 37);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('labels a README-only verification as VERIFICATION in the console, never as a restore', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'console-drill-test-'));
    try {
      const dir = path.join(root, 'docs', 'evidence', 'restore-drill-2026-12-08');
      mkdirSync(dir, { recursive: true });
      const readme = readFileSync(path.join(repoRoot, 'docs', 'evidence', 'restore-drill-2026-12-08', 'README.md'), 'utf8');
      writeFileSync(path.join(dir, 'README.md'), readme);
      const { api, nodes } = loadConsole();
      api.setState({ admin: { capabilities: ['platform.metrics.read'] } });
      const restore = readRestoreEvidence(root);
      api.renderBackups(backupReport({ restore }));
      const cards = cardsOf(nodes.get('backup-cards'));
      const drill = cards.find((card) => card.label === 'Restore drill');
      const target = cards.find((card) => card.label === 'Restore target');
      assert.equal(drill.value, 'VERIFICATION');
      assert.match(drill.detail, /dry-run only; no database restore performed/);
      assert.match(drill.detail, /inventoryai_prod_db-20261208T014002Z\.tar\.gz\.gpg/);
      assert.match(drill.detail, /SHA-256 against the sidecar: pass/);
      assert.equal(target.value, 'None — dry-run only');
      const lines = nodes.get('backup-host').children.map((p) => p.textContent).join('\n');
      assert.match(lines, /Restore evidence: VERIFICATION — dry-run only; no database restore performed/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('labels the 2026-12-13 JSON drill report as PASS in the console', () => {
    const { api, nodes } = loadConsole();
    api.setState({ admin: { capabilities: ['platform.metrics.read'] } });
    const restore = readRestoreEvidence(repoRoot);
    api.renderBackups(backupReport({ restore }));
    const cards = cardsOf(nodes.get('backup-cards'));
    const drill = cards.find((card) => card.label === 'Restore drill');
    const target = cards.find((card) => card.label === 'Restore target');
    assert.equal(drill.value, 'PASS');
    assert.match(drill.detail, /2026-12-13/);
    assert.match(drill.detail, /37 collections · 47,401 documents · 145 indexes · 10\.9 s/);
    assert.equal(target.value, 'Scratch database');
    assert.match(target.detail, /Archive inventoryai_prod_db-20261213T124222Z\.tar\.gz\.gpg/);
    const lines = nodes.get('backup-host').children.map((p) => p.textContent).join('\n');
    assert.match(lines, /Restore evidence: RESTORE DRILL PASS/);
    assert.match(lines, /inventoryai_prod_db-20261213T124222Z\.tar\.gz\.gpg/);
  });
});

unitSuite('P8 — hash deep links and capability fallback', () => {
  it('reads a known view from the hash and refuses unknown ones', () => {
    const { api, window } = loadConsole();
    window.location.hash = '#backups';
    assert.equal(api.viewFromHash(), 'backups');
    window.location.hash = '#/Audit';
    assert.equal(api.viewFromHash(), 'audit');
    window.location.hash = '#no-such-view';
    assert.equal(api.viewFromHash(), null);
    window.location.hash = '#constructor';
    assert.equal(api.viewFromHash(), null);
    window.location.hash = '';
    assert.equal(api.viewFromHash(), null);
  });

  it('resolves a deep link only when the admin holds the view capability', () => {
    const { api } = loadConsole();
    api.setState({ admin: { capabilities: ['platform.metrics.read', 'platform.health.read'] } });
    assert.equal(api.resolveView('backups'), 'backups');
    assert.equal(api.resolveView('audit'), 'overview', 'no audit.read falls back');
    assert.equal(api.resolveView('team'), 'overview', 'no admin.manage falls back');
    assert.equal(api.resolveView('support'), 'overview', 'no support.manage falls back');
    assert.equal(api.resolveView('constructor'), 'overview', 'an unknown hash falls back');
    assert.equal(api.resolveView(null), 'overview');
  });

  it('falls back to the first permitted view for a READ_ONLY admin', () => {
    const { api } = loadConsole();
    api.setState({ admin: { capabilities: ['platform.health.read'] } });
    assert.equal(api.defaultView(), 'live');
    assert.equal(api.resolveView('backups'), 'live', 'no metrics.read cannot open backups');
    assert.equal(api.resolveView('overview'), 'live');
    assert.equal(api.resolveView('live'), 'live');
    assert.equal(api.isPermittedView('security'), true, 'own identity is always permitted');
  });

  it('lists every rendered view in the view capability table', () => {
    const { api } = loadConsole();
    for (const name of ['overview', 'live', 'backups', 'jobs', 'integrity', 'deployments', 'checks', 'audit', 'security']) {
      assert.ok(api.viewNames.includes(name), `${name} is a known view`);
      assert.ok(Object.hasOwn(api.viewCapability, name), `${name} has a capability rule`);
    }
  });
});

unitSuite('P6 — GitHub Actions status refusal caching and last successful read', () => {
  const T0 = new Date('2026-12-19T08:00:00Z');
  const at = (ms) => new Date(T0.getTime() + ms);
  const okBody = { workflow_runs: [{ id: 1, event: 'schedule', status: 'completed', conclusion: 'success', created_at: '2026-12-19T07:35:56Z', run_started_at: '2026-12-19T07:35:56Z', updated_at: '2026-12-19T07:37:00Z', html_url: 'https://github.com/x' }] };

  beforeEach(() => resetBackupActionsCache());

  it('caches a 403/429 refusal for the longer refusal window instead of retrying every minute', async () => {
    assert.equal(DEFAULT_REFUSAL_CACHE_MS, 10 * 60_000);
    let calls = 0;
    const refused = async () => { calls += 1; return { ok: false, status: 403, json: async () => ({}) }; };
    const first = await readBackupActionsStatus({ now: T0, cacheMs: 60_000, fetchImpl: refused });
    assert.equal(first.available, false);
    assert.equal(first.cached, false);
    assert.match(first.reason, /403/);
    assert.equal(first.lastSuccessAt, null);

    // One minute later — inside the normal window AND inside the refusal window: cached refusal.
    const second = await readBackupActionsStatus({ now: at(61_000), cacheMs: 60_000, fetchImpl: refused });
    assert.equal(second.available, false);
    assert.equal(second.cached, true);
    assert.equal(calls, 1, 'no retry one minute later');

    // Nine minutes later — still cached (normal 60 s window has passed, refusal window has not).
    const third = await readBackupActionsStatus({ now: at(9 * 60_000), cacheMs: 60_000, fetchImpl: refused });
    assert.equal(third.cached, true);
    assert.equal(calls, 1);

    // After ten minutes the refusal expires and the next call tries GitHub again.
    const fourth = await readBackupActionsStatus({
      now: at(DEFAULT_REFUSAL_CACHE_MS + 1), cacheMs: 60_000,
      fetchImpl: async () => { calls += 1; return { ok: true, status: 200, json: async () => okBody }; },
    });
    assert.equal(fourth.available, true);
    assert.equal(fourth.cached, false);
    assert.equal(calls, 2);
  });

  it('a non-quota failure (404) keeps the normal cache window', async () => {
    let calls = 0;
    const notFound = async () => { calls += 1; return { ok: false, status: 404, json: async () => ({}) }; };
    await readBackupActionsStatus({ now: T0, cacheMs: 60_000, fetchImpl: notFound });
    const cached = await readBackupActionsStatus({ now: at(30_000), cacheMs: 60_000, fetchImpl: notFound });
    assert.equal(cached.cached, true);
    assert.equal(calls, 1);
    const after = await readBackupActionsStatus({ now: at(61_000), cacheMs: 60_000, fetchImpl: notFound });
    assert.equal(after.cached, false);
    assert.equal(calls, 2, 'a 404 is retried on the normal window');
  });

  it('keeps the last successful read time through a later refusal', async () => {
    const good = await readBackupActionsStatus({ now: T0, cacheMs: 60_000, fetchImpl: async () => ({ ok: true, status: 200, json: async () => okBody }) });
    assert.equal(good.available, true);
    assert.equal(good.lastSuccessAt, T0.toISOString());

    // The success cache expires, GitHub refuses: the refusal still says when data last worked.
    const refused = await readBackupActionsStatus({
      now: at(61_000), cacheMs: 60_000,
      fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({}) }),
    });
    assert.equal(refused.available, false);
    assert.match(refused.reason, /429/);
    assert.equal(refused.lastSuccessAt, T0.toISOString());

    // Cached refusal carries the same last-success time and is marked cached.
    const cachedRefusal = await readBackupActionsStatus({ now: at(2 * 60_000), cacheMs: 60_000, fetchImpl: async () => { throw new Error('must not fetch'); } });
    assert.equal(cachedRefusal.cached, true);
    assert.equal(cachedRefusal.lastSuccessAt, T0.toISOString());
  });
});

unitSuite('W11 — no misleading backup or jobs wording remains', () => {
  it('the outdated unavailable-backup and zero-job sentences are gone', () => {
    const infra = readFileSync(path.join(serverRoot, 'src', 'services', 'platformInfrastructure.service.ts'), 'utf8');
    assert.doesNotMatch(appSource, /Backup status and restore verification are not available on the current database tier/);
    assert.doesNotMatch(infra, /Database backup status and backup verification are not exposed by the current Atlas tier/);
    assert.match(infra, /reported on the Backups & restore view/);
    assert.match(appSource, /Backups & restore view/);
    assert.doesNotMatch(appSource, /subtitle: 'Encrypted archives on the backup host, the daily schedule/);
    assert.match(appSource, /Cloudflare Worker six-hourly dispatch with the hourly GitHub Actions fallback/);
  });

  it('jobs on an unavailable host show n/a, never zero counts or "None missing"', () => {
    const { api, nodes } = loadConsole();
    api.setState({ admin: { capabilities: ['platform.admin.manage', 'platform.metrics.read'] } });
    api.renderJobs({
      host: { available: false, platform: 'linux', note: 'Scheduled tasks run on the operator machine, not on this API host.' },
      jobs: [], summary: { total: 0, ready: 0, disabled: 0, missing: 0, running: 0 },
      warnings: [], asOf: '2026-12-19T08:00:00Z',
    });
    const cards = cardsOf(nodes.get('jobs-cards'));
    assert.equal(cards.length, 4);
    for (const card of cards) {
      assert.equal(card.value, 'n/a', `${card.label} is n/a when the host state is unavailable`);
    }
    const text = textOf(nodes.get('jobs-cards'));
    assert.doesNotMatch(text, /None missing|None disabled/);
    const lines = nodes.get('jobs-unavailable').children.map((p) => p.textContent).join('\n');
    assert.match(lines, /not on this API host|operator machine/);
  });
});

unitSuite('F1 — session renewal timing and 401 handling', () => {
  const ADMIN = { email: 'preview2.console@inventoryai.local', role: 'SUPERADMIN', capabilities: ['platform.metrics.read', 'platform.health.read'], recoveryCodesRemaining: 5 };

  function signedIn(api, byId, overrides = {}) {
    api.setState({
      admin: ADMIN,
      csrf: 'csrf-1',
      sessionEpoch: 1,
      lastRenewedAt: Date.now(),
      ...overrides,
    });
    byId('login-view').hidden = true;
    byId('dashboard-view').hidden = false;
    return byId;
  }

  it('renews every five minutes, using the SESSION_RENEW_MS constant', () => {
    const { api, intervals } = loadConsole({
      readyState: 'complete',
      fetch: async () => ({ ok: false, status: 401, json: async () => ({ error: 'Platform authentication required', code: 'PLATFORM_AUTH_REQUIRED' }) }),
    });
    assert.equal(api.sessionRenewMs, 5 * 60 * 1000);
    assert.match(appSource, /var SESSION_RENEW_MS = 5 \* 60 \* 1000;/);
    assert.match(appSource, /setInterval\(renewSession, SESSION_RENEW_MS\);/);
    const renewal = intervals.find((entry) => entry.fn === api.renewSession);
    assert.ok(renewal, 'wire() registers the renewal interval with renewSession');
    assert.equal(renewal.ms, api.sessionRenewMs, 'the interval uses the constant, not a literal');
    assert.doesNotMatch(appSource, /setInterval\(renewSession, 10 \* 60 \* 1000\)/);
  });

  it('a 401 from /auth/renew does not expire the session or reset the console', async () => {
    let calls = 0;
    const { api, nodes, byId } = loadConsole({
      fetch: async (url) => {
        calls += 1;
        assert.match(url, /\/api\/platform\/auth\/renew$/);
        return { ok: false, status: 401, json: async () => ({ error: 'Platform authentication required', code: 'PLATFORM_AUTH_REQUIRED' }) };
      },
    });
    signedIn(api, byId);
    const epochBefore = api.getState().sessionEpoch;
    const ok = await api.renewSession();
    assert.equal(ok, false);
    assert.equal(calls, 1);
    assert.equal(api.getState().admin.email, ADMIN.email, 'the session is still signed in');
    assert.equal(api.getState().sessionEpoch, epochBefore, 'no reset incremented the session epoch');
    assert.equal(byId('login-view').hidden, true, 'the login view was not shown');
    assert.equal(byId('dashboard-view').hidden, false, 'the dashboard was not hidden');
    assert.equal(byId('login-error').textContent, '');
    void nodes;
  });

  it('a 401 on a normal authenticated request still triggers expired-session handling', async () => {
    const { api, byId } = loadConsole({
      fetch: async () => ({ ok: false, status: 401, json: async () => ({ error: 'Platform authentication required', code: 'PLATFORM_AUTH_REQUIRED' }) }),
    });
    signedIn(api, byId);
    await assert.rejects(() => api.request('/status'), /Platform authentication required/);
    assert.equal(api.getState().admin, null, 'the expired session was cleared');
    assert.equal(byId('login-view').hidden, false, 'the login view is shown');
    assert.equal(byId('dashboard-view').hidden, true);
    assert.match(byId('login-error').textContent, /Your platform session ended/);
  });

  it('a visible tab renews first when lastRenewedAt is stale, then refreshes', async () => {
    const calls = [];
    const { api, byId } = loadConsole({
      fetch: async (url) => {
        const path = String(url).replace('https://api.example.test/api/platform', '');
        calls.push(path);
        if (path === '/auth/renew') return { ok: true, status: 200, json: async () => ({ csrfToken: 'csrf-2', expiresIn: 900 }) };
        return { ok: true, status: 200, json: async () => ({ service: { status: 'ok', database: 'connected' } }) };
      },
    });
    signedIn(api, byId, { lastRenewedAt: Date.now() - 6 * 60 * 1000, view: 'live' });
    api.onVisibilityChange();
    for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls[0], '/auth/renew', 'the renewal is the first request on return');
    assert.ok(calls.includes('/status'), 'the normal refresh still ran after the renewal');
    assert.equal(api.getState().csrf, 'csrf-2');
    assert.ok(Date.now() - api.getState().lastRenewedAt < 30000, 'lastRenewedAt was updated by the successful renewal');
  });

  it('a visible tab does not renew when lastRenewedAt is fresh', async () => {
    const calls = [];
    const { api, byId } = loadConsole({
      fetch: async (url) => {
        const path = String(url).replace('https://api.example.test/api/platform', '');
        calls.push(path);
        return { ok: true, status: 200, json: async () => ({ service: { status: 'ok', database: 'connected' } }) };
      },
    });
    signedIn(api, byId, { lastRenewedAt: Date.now() - 60 * 1000, view: 'live' });
    api.onVisibilityChange();
    for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls.includes('/auth/renew'), false, 'no unnecessary renewal when fresh');
    assert.ok(calls.includes('/status'), 'the normal refresh ran');
  });

  it('a hidden tab does nothing on visibilitychange, and a signed-out console never renews', async () => {
    let calls = 0;
    const hidden = loadConsole({ hidden: true, fetch: async () => { calls += 1; return { ok: true, status: 200, json: async () => ({}) }; } });
    signedIn(hidden.api, hidden.byId, { lastRenewedAt: 0, view: 'live' });
    hidden.api.onVisibilityChange();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 0, 'hidden tab performs no request');
    const signedOut = loadConsole({ fetch: async () => { calls += 1; return { ok: true, status: 200, json: async () => ({}) }; } });
    signedOut.api.onVisibilityChange();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 0, 'no session, no renewal');
  });

  it('renewIsStale is true at the five-minute boundary', () => {
    const { api } = loadConsole();
    const now = 1_000_000_000;
    api.setState({ lastRenewedAt: now - (5 * 60 * 1000 - 1) });
    assert.equal(api.renewIsStale(now), false);
    api.setState({ lastRenewedAt: now - 5 * 60 * 1000 });
    assert.equal(api.renewIsStale(now), true);
    api.setState({ lastRenewedAt: 0 });
    assert.equal(api.renewIsStale(now), true);
  });

  it('a successful renewal updates lastRenewedAt and csrf; a superseded renewal does not touch a new session', async () => {
    let resolveFetch;
    const { api, byId } = loadConsole({
      fetch: () => new Promise((resolve) => { resolveFetch = resolve; }),
    });
    signedIn(api, byId, { lastRenewedAt: 0, csrf: 'csrf-old', sessionEpoch: 1 });
    const pending = api.renewSession();
    // A new sign-in happens while the renewal is in flight.
    api.setState({ sessionEpoch: 2, csrf: 'csrf-new', lastRenewedAt: 42 });
    resolveFetch({ ok: true, status: 200, json: async () => ({ csrfToken: 'csrf-stale' }) });
    const ok = await pending;
    assert.equal(ok, false, 'the late renewal belongs to the previous session');
    assert.equal(api.getState().csrf, 'csrf-new', 'the new session CSRF is untouched');
    assert.equal(api.getState().lastRenewedAt, 42, 'the new session timestamp is untouched');
  });
});

unitSuite('F2 — non-Windows schedule host guard', () => {
  function capturesScheduleError(fn) {
    try {
      fn();
      return null;
    } catch (error) {
      return error;
    }
  }

  it('refuses Linux and macOS with PLATFORM_BACKUP_HOST_UNSUPPORTED and HTTP 501', () => {
    for (const platform of ['linux', 'darwin', 'freebsd']) {
      const error = capturesScheduleError(() => assertScheduleHost(platform));
      assert.ok(error instanceof PlatformBackupError, `${platform} throws PlatformBackupError`);
      assert.equal(error.code, 'PLATFORM_BACKUP_HOST_UNSUPPORTED');
      assert.equal(error.status, 501);
      assert.match(error.message, /GitHub Actions workflow backup-daily\.yml/);
    }
  });

  it('allows Windows and follows process.platform by default', () => {
    assert.equal(capturesScheduleError(() => assertScheduleHost('win32')), null, 'win32 passes');
    const omitted = capturesScheduleError(() => assertScheduleHost());
    if (process.platform === 'win32') assert.equal(omitted, null);
    else assert.equal(omitted && omitted.code, 'PLATFORM_BACKUP_HOST_UNSUPPORTED');
  });

  it('runs the guard before any directory validation, mkdir or writeFile inside updateSchedule', () => {
    const source = readFileSync(path.join(serverRoot, 'src', 'services', 'platformBackups.service.ts'), 'utf8');
    const start = source.indexOf('export async function updateSchedule(');
    assert.ok(start > 0, 'updateSchedule exists');
    const body = source.slice(start, source.indexOf('\n}\n', start));
    const guardAt = body.indexOf('assertScheduleHost();');
    assert.ok(guardAt > 0, 'updateSchedule calls assertScheduleHost()');
    for (const later of ['const time =', 'assertDirectory(', 'mkdir(', 'writeFile(', 'registerScript']) {
      const at = body.indexOf(later);
      assert.ok(at > guardAt, `${later} comes after the host guard`);
    }
  });
});
