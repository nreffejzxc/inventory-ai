// Backup failure notifications — DB-independent unit coverage.
//
// The alert path sits between a durable record and an operator's inbox, and
// everything about it is easy to get wrong in a way nobody notices until the one
// night it matters:
//
//   * a FAILED run must be described by the identifiers needed to find it again;
//   * an INTERRUPTED run must say the result is missing, not that it failed;
//   * the same run must never be mailed twice, while a genuine retry must still
//     be able to get through;
//   * no recipient, no mail provider, a missing record and a mail outage are all
//     silent — never an exception the runner could act on;
//   * a successful run must never reach the failure path, but must email when the
//     schedule is short or its offsite archive is not verified.
//
// No database and no network: every dependency is injected.
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  backupAlertMessage,
  completedDeliveryGap,
  deliverBackupAlert,
} from '../src/services/backupAlerts.service.ts';
import { requestAlert } from '../scripts/backup/alerts.mjs';
import express from 'express';
import { createServer } from 'node:http';

import { createBackupAlertRouter } from '../src/routes/backupAlert.routes.ts';
import { createHealthRouter } from '../src/routes/health.routes.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(here, '..');

const RUN = {
  runId: '0b0f6f4e-2b9c-4f5f-9d5a-0c1f0a7c9d11',
  trigger: 'SCHEDULED',
  startedAt: '2026-11-27T19:00:00.000Z',
  finishedAt: '2026-11-27T19:00:41.000Z',
  archive: null,
  sizeBytes: null,
  offsite: 'unknown',
  detail: 'backup:db:encrypted failed with exit 2; no copy was attempted.',
};

function deps(overrides = {}) {
  const calls = { send: 0, claim: 0, finish: [], log: [], undelivered: [] };
  const base = {
    recipient: () => 'ops@example.test',
    mailConfigured: () => true,
    send: async () => {
      calls.send += 1;
      return { id: 'msg' };
    },
    claim: async () => {
      calls.claim += 1;
      return true;
    },
    finish: async (_runId, error) => {
      calls.finish.push(error);
    },
    loadRun: async () => RUN,
    markUndelivered: async (runId, detail) => {
      calls.undelivered.push({ runId, detail });
      return true;
    },
    loadCadenceRuns: async () => [{
      trigger: 'SCHEDULED',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      outcome: 'SUCCESS',
      offsite: 'verified',
      archive: 'inventoryai_prod_db-20261127T190000Z.tar.gz.gpg',
      sha256: 'a'.repeat(64),
    }],
    log: (line) => calls.log.push(line),
  };
  return { value: { ...base, ...overrides }, calls };
}

it('describes a failed run with the identifiers a person needs', () => {
  const { subject, text } = backupAlertMessage(RUN, 'FAILED', 120);
  assert.match(subject, /FAILED/);
  assert.ok(subject.includes(RUN.runId));
  assert.ok(text.includes(`Run id     : ${RUN.runId}`));
  assert.ok(text.includes('Outcome    : FAILED'));
  assert.ok(text.includes('Trigger    : SCHEDULED'));
  assert.ok(text.includes(RUN.detail));
  assert.ok(text.includes('Started    : 2026-11-27T19:00:00.000Z'));
  // An operator alert must never carry key material.
  assert.doesNotMatch(text, /passphrase is|private key is [A-Z0-9]{8}/i);
});

it('says an interrupted run has no result rather than calling it a failure', () => {
  const stale = { ...RUN, finishedAt: null, detail: null };
  const { subject, text } = backupAlertMessage(stale, 'INTERRUPTED', 120);
  assert.match(subject, /INTERRUPTED/);
  assert.ok(text.includes('Outcome    : INTERRUPTED'));
  assert.ok(text.includes('no completion was recorded'));
  assert.ok(text.includes('more than 120 minutes'));
  assert.ok(text.includes('the runner recorded no failure text'));
});

it('carries the verified automated cadence, and marks a short one', () => {
  const cadence = { windowHours: 36, required: 4, scheduledRuns: 1, dispatchedRuns: 0, automatedRuns: 1, missed: true };
  const { subject, text } = backupAlertMessage(RUN, 'FAILED', 120, cadence);
  assert.ok(text.includes('Verified automated cadence: 1 of 4 deliveries'));
  assert.ok(text.includes('(1 scheduled, 0 dispatched)'));
  assert.ok(text.includes('Delivery count is below the 4/day target.'));
  assert.ok(text.includes('Live overdue monitoring is /api/health/backup-cadence (warning 12 h, overdue 18 h).'));
  assert.doesNotMatch(text, /MISSED-RUN ALERT/);
  assert.doesNotMatch(text, /\/api\/health\/backup answers 503/);
  assert.match(subject, /delivery count below target/);
  assert.doesNotMatch(subject, /scheduled cadence short/);
});

it('counts verified Worker-dispatched deliveries toward the cadence in the alert', () => {
  // Two scheduled and two Worker-dispatched: the floor is met and there is no shortfall line.
  const cadence = { windowHours: 24, required: 4, scheduledRuns: 2, dispatchedRuns: 2, automatedRuns: 4, missed: false };
  const { subject, text } = backupAlertMessage(RUN, 'FAILED', 120, cadence);
  assert.ok(text.includes('Verified automated cadence: 4 of 4 deliveries'));
  assert.ok(text.includes('(2 scheduled, 2 dispatched)'));
  assert.doesNotMatch(text, /MISSED-RUN ALERT/);
  assert.doesNotMatch(text, /Delivery count is below/);
  assert.doesNotMatch(subject, /delivery count below target/);
});

it('says the cadence is healthy without an alarm', () => {
  const cadence = { windowHours: 36, required: 1, scheduledRuns: 2, dispatchedRuns: 0, automatedRuns: 2, missed: false };
  const { subject, text } = backupAlertMessage(RUN, 'FAILED', 120, cadence);
  assert.ok(text.includes('Verified automated cadence: 2 of 1 deliveries'));
  assert.doesNotMatch(text, /MISSED-RUN ALERT/);
  assert.doesNotMatch(subject, /delivery count below target/);
});

it('sends the successful-run email when the offsite archive is not verified', async () => {
  let sent = null;
  const healthy = Array.from({ length: 20 }, () => ({
    trigger: 'SCHEDULED',
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    outcome: 'SUCCESS',
    offsite: 'verified',
    archive: 'inventoryai_prod_db-20261127T190000Z.tar.gz.gpg',
    sha256: 'a'.repeat(64),
  }));
  const { value, calls } = deps({
    loadRun: async () => ({ ...RUN, outcome: 'SUCCESS', offsite: 'copied' }),
    loadCadenceRuns: async () => healthy,
    send: async (input) => {
      sent = input;
      return { id: 'msg' };
    },
  });
  const result = await deliverBackupAlert(RUN.runId, 'CADENCE', value);
  assert.equal(result.sent, true);
  assert.match(sent.subject, /not verified/);
  assert.match(sent.text, /OFFSITE ARCHIVE NOT VERIFIED/);
  assert.match(sent.text, /offsite copy as "copied"/);
  assert.match(sent.text, /\/api\/health\/backup/);
  assert.match(sent.text, /freshness 503/);
  assert.equal(calls.claim, 1);
});

it('stays silent when the successful run is verified and the cadence is healthy', async () => {
  const healthy = Array.from({ length: 20 }, () => ({
    trigger: 'SCHEDULED',
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    outcome: 'SUCCESS',
    offsite: 'verified',
    archive: 'inventoryai_prod_db-20261127T190000Z.tar.gz.gpg',
    sha256: 'a'.repeat(64),
  }));
  const { value, calls } = deps({
    loadRun: async () => ({ ...RUN, outcome: 'SUCCESS', offsite: 'verified' }),
    loadCadenceRuns: async () => healthy,
  });
  const result = await deliverBackupAlert(RUN.runId, 'CADENCE', value);
  assert.deepEqual(result, { sent: false, reason: 'cadence-ok' });
  assert.equal(calls.claim, 0);
  assert.equal(calls.send, 0);
});

it('delivers the cadence read from the run history', async () => {
  let sent = null;
  const { value } = deps({
    loadCadenceRuns: async () => [],
    send: async (input) => {
      sent = input;
      return { id: 'msg' };
    },
  });
  const result = await deliverBackupAlert(RUN.runId, 'FAILED', value);
  assert.equal(result.sent, true);
  assert.match(sent.text, /Verified automated cadence: 0 of \d+ deliveries/);
  assert.match(sent.text, /Delivery count is below the \d+\/day target/);
  assert.doesNotMatch(sent.text, /MISSED-RUN ALERT/);
});

it('still sends when the cadence cannot be read', async () => {
  let sent = 0;
  const { value, calls } = deps({
    loadCadenceRuns: async () => {
      throw new Error('database unavailable');
    },
    send: async () => {
      sent += 1;
      return { id: 'msg' };
    },
  });
  const result = await deliverBackupAlert(RUN.runId, 'FAILED', value);
  assert.equal(result.sent, true);
  assert.equal(sent, 1);
  assert.match(calls.log.join('\n'), /cadence could not be read/);
});

it('sends one alert and marks the run as reported', async () => {
  const { value, calls } = deps();
  const result = await deliverBackupAlert(RUN.runId, 'FAILED', value);
  assert.deepEqual(result, { sent: true, reason: 'sent' });
  assert.equal(calls.send, 1);
  assert.deepEqual(calls.finish, [null]);
});

it('never sends twice for the same run', async () => {
  const { value, calls } = deps({ claim: async () => false });
  const result = await deliverBackupAlert(RUN.runId, 'FAILED', value);
  assert.equal(result.sent, false);
  assert.equal(result.reason, 'duplicate');
  assert.equal(calls.send, 0);
  assert.deepEqual(calls.finish, []);
});

it('swallows a mail outage and records it on the run', async () => {
  const { value, calls } = deps({
    send: async () => {
      throw new Error('Brevo 503');
    },
  });
  const result = await deliverBackupAlert(RUN.runId, 'FAILED', value);
  assert.equal(result.sent, false);
  assert.equal(result.reason, 'delivery-failed');
  assert.deepEqual(calls.finish, ['Brevo 503']);
  assert.match(calls.log.join('\n'), /delivery failed/);
});

it('records a missing recipient on the run instead of staying silent', async () => {
  const { value, calls } = deps({ recipient: () => '' });
  const result = await deliverBackupAlert(RUN.runId, 'FAILED', value);

  assert.equal(result.reason, 'not-configured');
  assert.equal(calls.claim, 0);
  assert.equal(calls.send, 0);
  assert.deepEqual(calls.undelivered, [
    { runId: RUN.runId, detail: 'BACKUP_ALERT_EMAIL is not set; no alert could be sent.' },
  ]);
});

it('records a missing mail provider on the run instead of staying silent', async () => {
  const { value, calls } = deps({ mailConfigured: () => false });
  const result = await deliverBackupAlert(RUN.runId, 'FAILED', value);

  assert.equal(result.reason, 'not-configured');
  assert.equal(calls.send, 0);
  assert.match(calls.undelivered[0].detail, /mail provider is not configured/);
});

it('records a missing relay key on the run, before any request is made', async () => {
  const saved = {
    url: process.env.BACKUP_ALERT_API_URL,
    key: process.env.BACKUP_ALERT_KEY,
  };
  process.env.BACKUP_ALERT_API_URL = 'https://host.example';
  delete process.env.BACKUP_ALERT_KEY;
  const marked = [];
  let fetched = 0;
  try {
    const result = await requestAlert(RUN.runId, 'FAILED', {
      fetchImpl: async () => {
        fetched += 1;
        throw new Error('the relay must not be called without a key');
      },
      markUndelivered: async (runId, detail) => {
        marked.push({ runId, detail });
        return true;
      },
    });

    assert.equal(result.reason, 'not-configured');
    assert.equal(fetched, 0);
    assert.equal(marked.length, 1);
    assert.match(marked[0].detail, /BACKUP_ALERT_KEY is not;/);
  } finally {
    if (saved.url === undefined) delete process.env.BACKUP_ALERT_API_URL;
    else process.env.BACKUP_ALERT_API_URL = saved.url;
    if (saved.key === undefined) delete process.env.BACKUP_ALERT_KEY;
    else process.env.BACKUP_ALERT_KEY = saved.key;
  }
});

it('records the host answering 503 — its key is unset, so nothing was attempted', async () => {
  const saved = {
    url: process.env.BACKUP_ALERT_API_URL,
    key: process.env.BACKUP_ALERT_KEY,
  };
  process.env.BACKUP_ALERT_API_URL = 'https://host.example';
  process.env.BACKUP_ALERT_KEY = 'relay-key';
  const marked = [];
  try {
    const result = await requestAlert(RUN.runId, 'FAILED', {
      fetchImpl: async () => ({
        ok: false,
        status: 503,
        json: async () => ({ error: 'BACKUP_ALERT_KEY is not configured; no alert can be delivered' }),
      }),
      markUndelivered: async (runId, detail) => {
        marked.push({ runId, detail });
        return true;
      },
    });

    assert.equal(result.reason, 'delivery-failed');
    assert.equal(marked.length, 1);
    assert.match(marked[0].detail, /BACKUP_ALERT_KEY is not configured/);
  } finally {
    if (saved.url === undefined) delete process.env.BACKUP_ALERT_API_URL;
    else process.env.BACKUP_ALERT_API_URL = saved.url;
    if (saved.key === undefined) delete process.env.BACKUP_ALERT_KEY;
    else process.env.BACKUP_ALERT_KEY = saved.key;
  }
});

it('records a relay that refuses the key — a mismatch is a misconfigured key too', async () => {
  const saved = {
    url: process.env.BACKUP_ALERT_API_URL,
    key: process.env.BACKUP_ALERT_KEY,
  };
  process.env.BACKUP_ALERT_API_URL = 'https://host.example';
  process.env.BACKUP_ALERT_KEY = 'wrong-key';
  const marked = [];
  try {
    const result = await requestAlert(RUN.runId, 'FAILED', {
      fetchImpl: async () => ({
        ok: false,
        status: 401,
        json: async () => ({ error: 'unauthorized' }),
      }),
      markUndelivered: async (runId, detail) => {
        marked.push({ runId, detail });
        return true;
      },
    });

    assert.equal(result.reason, 'delivery-failed');
    assert.equal(marked.length, 1);
    assert.equal(marked[0].detail, 'unauthorized');
  } finally {
    if (saved.url === undefined) delete process.env.BACKUP_ALERT_API_URL;
    else process.env.BACKUP_ALERT_API_URL = saved.url;
    if (saved.key === undefined) delete process.env.BACKUP_ALERT_KEY;
    else process.env.BACKUP_ALERT_KEY = saved.key;
  }
});

it('records nothing when the relay delivered the alert', async () => {
  const saved = {
    url: process.env.BACKUP_ALERT_API_URL,
    key: process.env.BACKUP_ALERT_KEY,
  };
  process.env.BACKUP_ALERT_API_URL = 'https://host.example';
  process.env.BACKUP_ALERT_KEY = 'relay-key';
  const marked = [];
  try {
    const result = await requestAlert(RUN.runId, 'FAILED', {
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ sent: true, reason: 'sent' }) }),
      markUndelivered: async (runId, detail) => {
        marked.push({ runId, detail });
        return true;
      },
    });

    assert.equal(result.sent, true);
    assert.deepEqual(marked, []);
  } finally {
    if (saved.url === undefined) delete process.env.BACKUP_ALERT_API_URL;
    else process.env.BACKUP_ALERT_API_URL = saved.url;
    if (saved.key === undefined) delete process.env.BACKUP_ALERT_KEY;
    else process.env.BACKUP_ALERT_KEY = saved.key;
  }
});

it('refuses to describe a run that does not exist', async () => {
  const { value, calls } = deps({ loadRun: async () => null });
  const result = await deliverBackupAlert(RUN.runId, 'FAILED', value);
  assert.equal(result.reason, 'missing-run');
  assert.equal(calls.claim, 0);
  assert.equal(calls.send, 0);
});

it('cannot throw even when the store itself fails', async () => {
  const { value } = deps({
    claim: async () => {
      throw new Error('MongoServerSelectionError');
    },
  });
  const result = await deliverBackupAlert(RUN.runId, 'FAILED', value);
  assert.equal(result.sent, false);
  assert.equal(result.reason, 'claim-failed');
});

it('the runner alerts only after a FAILED record is written', async () => {
  const source = await readFile(path.join(serverRoot, 'scripts', 'backup-daily.mjs'), 'utf8');
  const failureCatch = source.indexOf('main().catch');
  assert.ok(failureCatch > 0, 'the runner still has a failure handler');
  const failedRecord = source.indexOf("outcome: 'FAILED'");
  const notify = source.indexOf('await notifyRunFailure(');
  assert.ok(failedRecord > failureCatch, 'FAILED is written inside the failure handler');
  assert.ok(notify > failedRecord, 'the alert follows the durable write');
  // Exactly one call, inside the failure handler: the success path returns before
  // it, so a good run can never be reported as a failed one.
  assert.equal((source.match(/await notifyRunFailure\(/g) || []).length, 1);
  assert.equal(source.slice(0, failureCatch).includes('await notifyRunFailure('), false);
});

it('the runner checks the successful-run alert after a SUCCESS record is written', async () => {
  const source = await readFile(path.join(serverRoot, 'scripts', 'backup-daily.mjs'), 'utf8');
  const successRecord = source.indexOf("outcome: 'SUCCESS'");
  const notify = source.indexOf('await notifySuccessfulRun(');
  assert.ok(successRecord > 0, 'the runner still records success');
  assert.ok(notify > successRecord, 'the alert follows the durable success write');
  assert.equal((source.match(/await notifySuccessfulRun\(/g) || []).length, 1);
});


// ---------------------------------------------------------------------------
// Completed-delivery gap detection for the CADENCE email.
//
// The runner calls the cadence alert after writing the just-finished SUCCESS row, so the live
// age of that row is ~0 and a live age check can never fire. The email therefore compares the
// just-finished verified automated delivery with the previous verified automated delivery.

describe('completed-delivery gap', () => {
  const NOW = new Date('2026-12-06T12:00:00.000Z');
  const verified = (id, hoursAgo, overrides = {}) => ({
    runId: id,
    trigger: 'SCHEDULED',
    startedAt: new Date(NOW.getTime() - hoursAgo * 3_600_000 - 60_000).toISOString(),
    finishedAt: new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString(),
    outcome: 'SUCCESS',
    offsite: 'verified',
    archive: `inventoryai_prod_db-20261206T${String(12 - Math.round(hoursAgo)).padStart(2, '0')}0000Z.tar.gz.gpg`,
    sha256: 'a'.repeat(64),
    ...overrides,
  });
  const current = verified('current', 0);
  const rowsFor = (previous) => [current, previous].filter(Boolean);

  it('returns null below the 12 h warning threshold, and the gap at 12 h', () => {
    assert.equal(completedDeliveryGap(rowsFor(verified('prev', 11.999)), current), null);
    const warning = completedDeliveryGap(rowsFor(verified('prev', 12)), current);
    assert.ok(warning);
    assert.equal(warning.overdue, false);
    assert.equal(warning.gapHours, 12);
    assert.equal(warning.warningAfterHours, 12);
    assert.equal(warning.overdueAfterHours, 18);
    assert.equal(warning.previousFinishedAt, verified('prev', 12).finishedAt);
    assert.equal(warning.currentFinishedAt, current.finishedAt);
  });

  it('marks 17.999 h late and 18 h overdue', () => {
    const late = completedDeliveryGap(rowsFor(verified('prev', 17.999)), current);
    assert.equal(late.overdue, false);
    const overdue = completedDeliveryGap(rowsFor(verified('prev', 18)), current);
    assert.equal(overdue.overdue, true);
    assert.equal(overdue.gapHours, 18);
  });

  it('uses the previous verified automated delivery and ignores newer non-deliveries', () => {
    const rows = [
      current,
      verified('prev', 13),
      verified('manual', 1, { trigger: 'MANUAL' }),
      verified('unverified', 2, { offsite: 'copied' }),
      verified('failed', 3, { outcome: 'FAILED' }),
      verified('older', 20),
    ];
    const gap = completedDeliveryGap(rows, current);
    assert.equal(gap.gapHours, 13);
    assert.equal(gap.previousFinishedAt, verified('prev', 13).finishedAt);
  });

  it('returns null when there is no previous delivery or the current run is not a verified automated delivery', () => {
    assert.equal(completedDeliveryGap([current], current), null);
    assert.equal(completedDeliveryGap([], current), null);
    assert.equal(completedDeliveryGap(rowsFor(verified('prev', 13)), { ...current, offsite: 'copied' }), null);
    assert.equal(completedDeliveryGap(rowsFor(verified('prev', 13)), { ...current, trigger: 'MANUAL' }), null);
  });

  it('emails once for a late gap with the completed-gap fields', async () => {
    let sent = null;
    const rows = [current, verified('prev', 13)];
    const { value, calls } = deps({
      loadRun: async () => current,
      loadCadenceRuns: async () => rows,
      send: async (input) => {
        sent = input;
        return { id: 'msg' };
      },
    });
    const result = await deliverBackupAlert('current', 'CADENCE', value);
    assert.deepEqual(result, { sent: true, reason: 'sent' });
    assert.match(sent.subject, /Backup delivery late — current/);
    assert.match(sent.text, /A backup run completed after a late delivery gap\./);
    assert.match(sent.text, /Completed gap {6}: 13 h \(warning 12 h, overdue 18 h\)/);
    assert.match(sent.text, /Status {13}: WARNING/);
    assert.match(sent.text, /Previous verified {2}: /);
    assert.match(sent.text, /This verified run {2}: /);
    assert.equal(calls.claim, 1);
  });

  it('uses overdue wording at 18 h and above', async () => {
    let sent = null;
    const rows = [current, verified('prev', 18)];
    const { value } = deps({
      loadRun: async () => current,
      loadCadenceRuns: async () => rows,
      send: async (input) => {
        sent = input;
        return { id: 'msg' };
      },
    });
    const result = await deliverBackupAlert('current', 'CADENCE', value);
    assert.equal(result.sent, true);
    assert.match(sent.subject, /Backup delivery overdue — current/);
    assert.match(sent.text, /A backup run completed after an overdue delivery gap\./);
    assert.match(sent.text, /Status {13}: OVERDUE/);
  });

  it('stays silent for a gap below 12 h and for a first-ever delivery', async () => {
    for (const rows of [[current, verified('prev', 11.999)], [current]]) {
      const { value, calls } = deps({
        loadRun: async () => current,
        loadCadenceRuns: async () => rows,
      });
      const result = await deliverBackupAlert('current', 'CADENCE', value);
      assert.deepEqual(result, { sent: false, reason: 'cadence-ok' });
      assert.equal(calls.claim, 0);
      assert.equal(calls.send, 0);
    }
  });

  it('preserves the unverified-success email when the archive is not verified', async () => {
    let sent = null;
    const unverified = { ...current, offsite: 'copied' };
    const { value, calls } = deps({
      loadRun: async () => unverified,
      loadCadenceRuns: async () => [unverified, verified('prev', 20)],
      send: async (input) => {
        sent = input;
        return { id: 'msg' };
      },
    });
    const result = await deliverBackupAlert('current', 'CADENCE', value);
    assert.equal(result.sent, true);
    assert.match(sent.subject, /not verified/);
    assert.match(sent.text, /OFFSITE ARCHIVE NOT VERIFIED/);
    assert.equal(calls.claim, 1);
  });

  it('does not fabricate a gap email when the cadence history is unreadable', async () => {
    const { value, calls } = deps({
      loadRun: async () => current,
      loadCadenceRuns: async () => {
        throw new Error('database unavailable');
      },
    });
    const result = await deliverBackupAlert('current', 'CADENCE', value);
    assert.deepEqual(result, { sent: false, reason: 'cadence-unreadable' });
    assert.equal(calls.claim, 0);
    assert.equal(calls.send, 0);
  });

  it('keeps the per-run CADENCE claim dedup', async () => {
    const rows = [current, verified('prev', 20)];
    const { value, calls } = deps({
      loadRun: async () => current,
      loadCadenceRuns: async () => rows,
      claim: async () => false,
    });
    const result = await deliverBackupAlert('current', 'CADENCE', value);
    assert.deepEqual(result, { sent: false, reason: 'duplicate' });
    assert.equal(calls.send, 0);
  });
});

// ---------------------------------------------------------------------------
// The relay's HTTP contract, over a real Express app and a real socket.
//
// Everything above pins the service: the claim, the message, the swallowing. What
// the runner actually meets is the route, and four of its five answers are decided
// there — 503 when the key is unconfigured, 401 on a wrong key, 400 on a body that
// cannot describe a run, and the 200 that carries `sent`/`reason`. A wrong one of
// those is how a broken relay looks healthy, or how an unguarded one looks open.
//
// The deliverer is injected, so nothing here touches the database, the mail
// provider or any network beyond loopback.

async function listen(app) {
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}

describe('the relay route over HTTP', () => {
  const KEY = 'relay-test-key';
  const saved = process.env.BACKUP_ALERT_KEY;

  let app;
  let calls;
  let result;

  before(async () => {
    const expressApp = express();
    expressApp.use(express.json());
    expressApp.use(
      '/api/backup-alerts',
      createBackupAlertRouter({
        deliver: async (runId, kind) => {
          calls.push({ runId, kind });
          return result;
        },
      }),
    );
    app = await listen(expressApp);
  });

  after(async () => {
    await app.stop();
    if (saved === undefined) delete process.env.BACKUP_ALERT_KEY;
    else process.env.BACKUP_ALERT_KEY = saved;
  });

  beforeEach(() => {
    calls = [];
    result = { sent: true, reason: 'sent' };
    process.env.BACKUP_ALERT_KEY = KEY;
  });

  const post = (body, headers = {}) =>
    fetch(`${app.base}/api/backup-alerts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });

  it('answers 503 when the key is unconfigured, and delivers nothing', async () => {
    delete process.env.BACKUP_ALERT_KEY;
    const res = await post({ runId: RUN.runId, kind: 'FAILED' }, { 'x-backup-alert-key': KEY });

    assert.equal(res.status, 503);
    assert.match((await res.json()).error, /BACKUP_ALERT_KEY is not configured/);
    assert.deepEqual(calls, [], 'an unconfigured host never reaches the deliverer');
  });

  it('answers 401 for a wrong key and for no key, before the body is used', async () => {
    for (const headers of [{ 'x-backup-alert-key': 'not-the-key' }, {}]) {
      const res = await post({ runId: RUN.runId, kind: 'FAILED' }, headers);
      assert.equal(res.status, 401);
      assert.deepEqual(await res.json(), { error: 'unauthorized' });
    }
    assert.deepEqual(calls, []);
  });

  it('answers 400 when the body cannot describe a run', async () => {
    const bodies = [
      {},
      { runId: '', kind: 'FAILED' },
      { runId: RUN.runId },
      { runId: RUN.runId, kind: 'SUCCESS' },
    ];
    for (const body of bodies) {
      const res = await post(body, { 'x-backup-alert-key': KEY });
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.match((await res.json()).error, /runId and kind/);
    }
    assert.deepEqual(calls, []);
  });

  it('answers 200 with sent:true when the delivery went out', async () => {
    const res = await post({ runId: RUN.runId, kind: 'FAILED' }, { 'x-backup-alert-key': KEY });

    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { sent: true, reason: 'sent', detail: null });
    assert.deepEqual(calls, [{ runId: RUN.runId, kind: 'FAILED' }]);
  });

  it('answers 200 with reason duplicate — a repeat is not an HTTP error', async () => {
    result = { sent: false, reason: 'duplicate' };
    const res = await post({ runId: RUN.runId, kind: 'FAILED' }, { 'x-backup-alert-key': KEY });

    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { sent: false, reason: 'duplicate', detail: null });
  });
});

describe('/api/health/backup status', () => {
  const view = (over) => ({
    state: 'fresh',
    fresh: true,
    lastVerifiedAt: '2026-11-30T13:32:19.345Z',
    ageHours: 2,
    maxAgeHours: 30,
    verifiedLast24h: 4,
    archive: 'inventoryai_prod_db-20261130T133145Z.tar.gz.gpg',
    sha256: 'a'.repeat(64),
    lastOutcome: 'SUCCESS',
    lastOutcomeAt: '2026-11-30T13:32:19.345Z',
    detail: null,
    lastAlertError: null,
    alertingHealthy: true,
    scheduledAttested: true,
    attestationReason: null,
    attestedAt: '2026-11-30T12:13:26.877Z',
    scheduledRunId: 'd357b916-240b-41dc-bba1-17857594d887',
    ...over,
  });

  let app;
  let current;

  before(async () => {
    const expressApp = express();
    expressApp.use('/api/health', createHealthRouter({ readBackup: async () => current }));
    app = await listen(expressApp);
  });

  after(async () => {
    await app.stop();
  });

  it('answers 503 when the newest failure alert was never delivered', async () => {
    current = view({
      alertingHealthy: false,
      lastAlertError: 'The email service rejected the message (HTTP 401, unauthorized).',
    });
    const res = await fetch(`${app.base}/api/health/backup`);

    assert.equal(res.status, 503, 'a fresh archive nobody would be told about is not healthy');
    const body = await res.json();
    assert.equal(body.fresh, true, 'the body still says which half failed');
    assert.equal(body.alertingHealthy, false);
    assert.match(body.lastAlertError, /HTTP 401/);
  });

  it('answers 200 when the alerting path is healthy', async () => {
    current = view({ alertingHealthy: true, lastAlertError: null });
    const res = await fetch(`${app.base}/api/health/backup`);

    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.fresh, true);
    assert.equal(body.alertingHealthy, true);
    assert.equal(body.lastAlertError, null);
  });
});
