// The scheduled-backup attestation monitor, tested without production.
//
// The properties that matter: a recent MANUAL backup (`fresh: true`) must never be read as
// a working schedule, the verdict must be `attested` only for the literal `true`, a
// tolerated delay must not alert while a real 36 h gap must, and an unreadable endpoint
// must report "not verified" rather than either verdict.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { after, before, describe, it } from 'node:test';

import {
  ARCHIVE_WINDOW_HOURS,
  DEFAULT_THRESHOLD_HOURS,
  MIN_ARCHIVES_24H,
  evaluateArchiveVolume,
  evaluateAttestation,
  readState,
  writeState,
} from '../scripts/monitor-backup-attestation.mjs';

const NOW = new Date('2026-11-28T12:00:00.000Z');
const hoursAgo = (hours) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();

/** A payload shaped exactly like `/api/health/backup`. */
function payload(overrides = {}) {
  return {
    state: 'fresh',
    fresh: true,
    lastVerifiedAt: hoursAgo(1),
    ageHours: 1,
    maxAgeHours: 18,
    verifiedLast24h: 4,
    archive: 'inventoryai_prod_db-20261128T110000Z.tar.gz.gpg',
    sha256: 'a'.repeat(64),
    lastOutcome: 'SUCCESS',
    lastOutcomeAt: hoursAgo(1),
    detail: null,
    scheduledAttested: false,
    attestationReason: 'no provenance was recorded for this run',
    attestedAt: hoursAgo(40),
    scheduledRunId: 'c23524d5-010d-44a9-b56d-136d22edbd18',
    timestamp: NOW.toISOString(),
    ...overrides,
  };
}

describe('backup attestation: the verdict', () => {
  it('never alerts for an attested scheduled run', () => {
    const verdict = evaluateAttestation({
      payload: payload({ scheduledAttested: true, attestationReason: null, attestedAt: hoursAgo(5) }),
      now: NOW,
    });
    assert.equal(verdict.level, 'attested');
    assert.equal(verdict.alert, false);
  });

  it('alerts when the flag has been false longer than the threshold', () => {
    const verdict = evaluateAttestation({ payload: payload({ attestedAt: hoursAgo(40) }), now: NOW });
    assert.equal(verdict.alert, true);
    assert.equal(verdict.level, 'alert');
    assert.equal(verdict.hours, 40);
    assert.match(verdict.reason, /false for 40 h/);
  });

  it('does not alert inside the documented delay window', () => {
    // 16 h is one dropped delivery plus the measured 8.2–12 h lateness — the longest gap a
    // healthy six-hourly schedule leaves, and inside the 24 h threshold.
    const verdict = evaluateAttestation({ payload: payload({ attestedAt: hoursAgo(16) }), now: NOW });
    assert.equal(verdict.alert, false);
    assert.equal(verdict.level, 'armed');
  });

  it('a recent manual backup with fresh:true does not hide an unproved schedule', () => {
    const verdict = evaluateAttestation({
      payload: payload({ fresh: true, lastVerifiedAt: hoursAgo(0.5), attestedAt: hoursAgo(50) }),
      now: NOW,
    });
    assert.equal(verdict.alert, true);
    assert.equal(verdict.level, 'alert');
  });

  it('the threshold is 24 h by default and configurable', () => {
    assert.equal(DEFAULT_THRESHOLD_HOURS, 24);
    const p = payload({ attestedAt: hoursAgo(40) });
    assert.equal(evaluateAttestation({ payload: p, now: NOW, thresholdHours: 48 }).alert, false);
    assert.equal(evaluateAttestation({ payload: p, now: NOW, thresholdHours: 12 }).alert, true);
  });

  it('only the literal true counts as attested', () => {
    for (const value of ['true', 1, 'yes', null, undefined]) {
      const verdict = evaluateAttestation({ payload: payload({ scheduledAttested: value }), now: NOW });
      assert.notEqual(verdict.level, 'attested', `scheduledAttested=${JSON.stringify(value)}`);
    }
  });

  it('a remembered observation survives a fresh unattested claim', () => {
    // The flag has been false since 48 h ago; a new unattested run arrived 2 h ago.
    const verdict = evaluateAttestation({
      payload: payload({ attestedAt: hoursAgo(2) }),
      now: NOW,
      falseSince: hoursAgo(48),
    });
    assert.equal(verdict.alert, true);
    assert.equal(verdict.since, hoursAgo(48));
  });

  it('an unattested claim older than the threshold alerts without any state', () => {
    const verdict = evaluateAttestation({ payload: payload({ attestedAt: hoursAgo(37) }), now: NOW });
    assert.equal(verdict.alert, true);
  });

  it('no scheduled run at all is armed now, not attested', () => {
    const verdict = evaluateAttestation({
      payload: payload({ scheduledAttested: false, attestedAt: null, scheduledRunId: null }),
      now: NOW,
    });
    assert.equal(verdict.level, 'armed');
    assert.equal(verdict.since, NOW.toISOString());
  });
});

describe('backup attestation: the archive volume', () => {
  it('alerts when the last 24 h holds fewer archives than the schedule promises', () => {
    for (const count of [0, 1, 2]) {
      const verdict = evaluateArchiveVolume({ payload: payload({ verifiedLast24h: count }) });
      assert.equal(verdict.level, 'alert', `count=${count}`);
      assert.equal(verdict.alert, true, `count=${count}`);
      assert.equal(verdict.count, count);
      assert.match(verdict.reason, /fewer than the 3/);
    }
  });

  it('does not alert at the minimum or above it', () => {
    for (const count of [3, 4, 5]) {
      const verdict = evaluateArchiveVolume({ payload: payload({ verifiedLast24h: count }) });
      assert.equal(verdict.level, 'ok', `count=${count}`);
      assert.equal(verdict.alert, false, `count=${count}`);
      assert.equal(verdict.count, count);
    }
    assert.equal(MIN_ARCHIVES_24H, 3);
    assert.equal(ARCHIVE_WINDOW_HOURS, 24);
  });

  it('a payload without a usable count is unverified, never ok', () => {
    const { verifiedLast24h, ...withoutCount } = payload();
    assert.equal(verifiedLast24h, 4);
    for (const candidate of [withoutCount, { verifiedLast24h: '3' }, { verifiedLast24h: null }, {}]) {
      const verdict = evaluateArchiveVolume({ payload: candidate });
      assert.equal(verdict.level, 'unverified');
      assert.equal(verdict.alert, false);
      assert.equal(verdict.count, null);
    }
  });

  it('a fresh, attested pipeline can still alert on volume alone', () => {
    const attested = payload({
      fresh: true,
      scheduledAttested: true,
      attestationReason: null,
      attestedAt: hoursAgo(1),
      verifiedLast24h: 1,
    });
    // The other two signals are green; only the count reveals the shortfall.
    assert.equal(evaluateAttestation({ payload: attested, now: NOW }).alert, false);
    assert.equal(attested.fresh, true);
    assert.equal(evaluateArchiveVolume({ payload: attested }).alert, true);
  });
});

describe('backup attestation: the state file', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'attestation-state-'));
  after(() => rmSync(dir, { recursive: true, force: true }));

  it('remembers the first observation and clears it on attestation', () => {
    const file = path.join(dir, 'nested', 'state.json');
    assert.equal(readState(file), null);
    writeState(file, { level: 'alert', since: NOW.toISOString() });
    assert.equal(readState(file).falseSince, NOW.toISOString());
    writeState(file, { level: 'attested', since: null });
    assert.equal(readState(file), null);
  });

  it('a corrupt state file is treated as no state rather than a crash', () => {
    const file = path.join(dir, 'corrupt.json');
    writeState(file, { level: 'alert', since: NOW.toISOString() });
    writeFileSync(file, '{not json');
    assert.equal(readState(file), null);
  });
});

describe('backup attestation: end to end against a local endpoint', () => {
  let server;
  let base;
  let mode = 'attested';

  before(async () => {
    server = createServer((req, res) => {
      const withoutVolume = (source) => {
        const copy = { ...source };
        delete copy.verifiedLast24h;
        return copy;
      };
      const bodies = {
        attested: payload({ scheduledAttested: true, attestationReason: null, attestedAt: hoursAgo(4) }),
        stale: payload({ attestedAt: hoursAgo(40) }),
        thin: payload({
          scheduledAttested: true,
          attestationReason: null,
          attestedAt: hoursAgo(4),
          verifiedLast24h: 2,
        }),
        noVolume: withoutVolume(
          payload({ scheduledAttested: true, attestationReason: null, attestedAt: hoursAgo(4) }),
        ),
        broken: { ok: true },
      };
      const body = bodies[mode];
      res.writeHead(body ? 200 : 500, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}/api/health/backup`;
  });
  after(() => new Promise((resolve) => server.close(resolve)));

  const run = (args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'scripts', 'monitor-backup-attestation.mjs'), ...args], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
      });
      child.on('close', (code) => resolve({ code, stdout }));
    });

  it('exits 0 for an attested run', async () => {
    mode = 'attested';
    const { code, stdout } = await run([`--url=${base}`, '--json']);
    assert.equal(code, 0);
    assert.equal(JSON.parse(stdout).level, 'attested');
  });

  it('exits 1 for a schedule unproved beyond the threshold', async () => {
    mode = 'stale';
    const dir = mkdtempSync(path.join(os.tmpdir(), 'attestation-run-'));
    try {
      const { code, stdout } = await run([`--url=${base}`, `--state=${path.join(dir, 's.json')}`, '--json']);
      assert.equal(code, 1);
      const parsed = JSON.parse(stdout);
      assert.equal(parsed.level, 'alert');
      // fresh is reported, and is not what decided the verdict.
      assert.equal(parsed.fresh, true);
      assert.equal(parsed.scheduledAttested, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exits 1 when the schedule attests but the 24 h count is short', async () => {
    mode = 'thin';
    const dir = mkdtempSync(path.join(os.tmpdir(), 'attestation-run-'));
    try {
      const { code, stdout } = await run([`--url=${base}`, `--state=${path.join(dir, 's.json')}`, '--json']);
      assert.equal(code, 1);
      const parsed = JSON.parse(stdout);
      // The newest scheduled run is provable; the cadence is still wrong.
      assert.equal(parsed.scheduledAttested, true);
      assert.equal(parsed.level, 'attested');
      assert.equal(parsed.volume.level, 'alert');
      assert.equal(parsed.volume.count, 2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exits 2 when the endpoint publishes no archive count', async () => {
    mode = 'noVolume';
    const dir = mkdtempSync(path.join(os.tmpdir(), 'attestation-run-'));
    try {
      const { code, stdout } = await run([`--url=${base}`, `--state=${path.join(dir, 's.json')}`, '--json']);
      assert.equal(code, 2);
      assert.equal(JSON.parse(stdout).level, 'unverified');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exits 2 when the endpoint does not answer the expected shape', async () => {
    mode = 'broken';
    const dir = mkdtempSync(path.join(os.tmpdir(), 'attestation-run-'));
    try {
      const { code, stdout } = await run([`--url=${base}`, `--state=${path.join(dir, 's.json')}`, '--json']);
      assert.equal(code, 2);
      assert.equal(JSON.parse(stdout).level, 'unverified');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
