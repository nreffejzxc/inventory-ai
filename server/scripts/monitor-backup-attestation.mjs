// `npm run monitor:backup-attestation` — alert when the SCHEDULED backup stops being
// provable.
//
// WHY THIS IS NOT A FRESHNESS CHECK. `/api/health/backup` answers two different questions
// and this monitor reads only the second:
//
//   fresh            — is there a recent archive from ANY run? A manual recovery backup
//                      satisfies it, and a manual run proves nothing about the schedule.
//   scheduledAttested — is the NEWEST run that claims `SCHEDULED` provable as a real
//                      GitHub schedule event (workflow file, `refs/heads/main`, run id,
//                      linux runner)? The freshness service already judges that claim on
//                      the newest scheduled row and not on the newest row overall.
//
// A pipeline can therefore be perfectly fresh and completely unmonitored: the schedule
// stops firing, or fires without provenance, and every other signal stays green. This
// monitor alerts on exactly that.
//
// THE THRESHOLD. The workflow runs every six hours (`5 */6 * * *`) and the repository has
// measured an 8.2–12 h scheduler delay on this account, so a healthy schedule can leave a
// ~16 h gap between one attested run and the next once a delivery is dropped. The default
// threshold is therefore 24 h: below it, that delay and one missed delivery are
// indistinguishable from a fault; above it, the schedule has missed three deliveries plus
// its documented lateness.
//
// WHY A VOLUME CHECK. Every other signal here is per-run: `fresh` reads only the newest
// archive, and `scheduledAttested` reads only the newest scheduled claim. A pipeline that
// delivers one archive a day — or three in an afternoon and then stops — is green on both.
// This monitor therefore also reads `verifiedLast24h` and alerts when it is below two:
// with four deliveries promised a day, two is the rate the pipeline has actually kept, and
// a stop that falls under it is otherwise invisible.
//
// THE ANCHOR IS THE ENDPOINT'S OWN DATA. `attestedAt` is the newest SCHEDULED claim's
// finish (or start) time, so "attested is false and that claim is 40 h old" already means
// "no trustworthy scheduled run in 40 h" — no external state is needed for the common case.
// The optional state file exists only to stop a recurring *unattested* run from resetting
// the clock: once false is observed, the earliest such observation is remembered, so a
// daily failure that keeps writing a fresh unattested claim still alerts.
//
// EXIT CODES, matching the repository's convention for checks that must not lie:
//   0  no alert — the newest scheduled run is attested, or false has not yet lasted the
//      threshold (reported as `armed`, not as success)
//   1  ALERT — `scheduledAttested` has been false for longer than the threshold, OR the
//      last 24 h holds fewer than MIN_ARCHIVES_24H verified archives
//   2  NOT VERIFIED — the endpoint could not be read or did not answer the expected shape;
//      this says NOTHING about the schedule and never counts as attested
//
// Usage:
//   npm run monitor:backup-attestation
//   npm run monitor:backup-attestation -- --url=https://host/api/health/backup --json
//   npm run monitor:backup-attestation -- --threshold-hours=24 --state=/path/state.json
import { writeFileSync, readFileSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** A six-hourly schedule that has dropped two deliveries plus its measured delay. */
export const DEFAULT_THRESHOLD_HOURS = 24;

/**
 * The shortfall worth an alert. The schedule promises four archives in any 24 h window, but
 * this pipeline has measured two (2026-11-30: verifiedLast24h = 2, with gaps up to 27.9 h), so
 * the floor is the rate it has ACTUALLY kept: half of what is promised. Anything higher would
 * alarm on a cadence that has never been observed, and a floor nobody can meet is a floor
 * everybody ignores.
 */
export const MIN_ARCHIVES_24H = 2;

/** The window the published archive count covers. */
export const ARCHIVE_WINDOW_HOURS = 24;

export const DEFAULT_URL = 'https://ai-inventory-l1mi.onrender.com/api/health/backup';

const HOUR_MS = 3_600_000;

function parseTime(value) {
  if (typeof value !== 'string' || !value) return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : null;
}

/**
 * The verdict for one endpoint payload.
 *
 * `fresh` is never read: a recent manual backup is exactly the state this monitor must not
 * mistake for a working schedule. `scheduledAttested` must be the literal `true`; anything
 * else — false, missing, a string — is unproved, because a monitor that accepts a truthy
 * value can report a schedule it never checked.
 *
 * @returns {{level: 'attested'|'armed'|'alert', alert: boolean, since: string|null,
 *            hours: number|null, thresholdHours: number, reason: string}}
 */
export function evaluateAttestation({ payload, now = new Date(), thresholdHours = DEFAULT_THRESHOLD_HOURS, falseSince = null }) {
  const threshold = Number(thresholdHours) > 0 ? Number(thresholdHours) : DEFAULT_THRESHOLD_HOURS;
  const nowMs = new Date(now).getTime();

  if (payload?.scheduledAttested === true) {
    return {
      level: 'attested',
      alert: false,
      since: parseTime(payload.attestedAt) ? new Date(parseTime(payload.attestedAt)).toISOString() : null,
      hours: null,
      thresholdHours: threshold,
      reason: 'the newest scheduled run is attested',
    };
  }

  // Earliest evidence of an unproved schedule: a remembered observation, or the time the
  // newest scheduled claim actually ran. The earlier of the two wins, so neither a fresh
  // unattested claim nor a later check can push the clock forward.
  const anchors = [parseTime(falseSince), parseTime(payload?.attestedAt)].filter((value) => value !== null);
  const sinceMs = anchors.length ? Math.min(...anchors) : nowMs;
  const hours = Math.max(0, (nowMs - sinceMs) / HOUR_MS);
  const since = new Date(sinceMs).toISOString();
  const alert = hours > threshold;
  const claim = payload?.scheduledRunId ? ` (newest scheduled run ${payload.scheduledRunId})` : '';

  return {
    level: alert ? 'alert' : 'armed',
    alert,
    since,
    hours: Math.round(hours * 10) / 10,
    thresholdHours: threshold,
    reason: alert
      ? `scheduledAttested has been false for ${Math.round(hours)} h — longer than the ` +
        `${threshold} h a six-hourly schedule plus its documented delay can need${claim}` +
        `${payload?.attestationReason ? `: ${payload.attestationReason}` : ''}`
      : `scheduledAttested is false, but only for ${Math.round(hours)} h of the ${threshold} h allowed${claim}`,
  };
}

/**
 * The volume verdict: did the schedule actually deliver the archives it promises?
 *
 * SEPARATE FROM `evaluateAttestation` ON PURPOSE. That one asks whether the newest
 * scheduled run is provable; this one asks how many archives the last 24 h holds. A
 * pipeline can attest every run it makes and still make one of the four it promises, and
 * every per-run signal — `fresh`, `scheduledAttested`, the newest archive's digest — is
 * green in exactly that state.
 *
 * A payload that does not publish the count is `unverified`, never `ok`: a check that
 * cannot read its input must not report the schedule as healthy.
 *
 * @returns {{level: 'ok'|'alert'|'unverified', alert: boolean, count: number|null,
 *            minArchives: number, windowHours: number, reason: string}}
 */
export function evaluateArchiveVolume({ payload, minArchives = MIN_ARCHIVES_24H }) {
  const minimum = Number(minArchives) > 0 ? Number(minArchives) : MIN_ARCHIVES_24H;
  const count = payload?.verifiedLast24h;
  if (typeof count !== 'number' || !Number.isFinite(count) || count < 0) {
    return {
      level: 'unverified',
      alert: false,
      count: null,
      minArchives: minimum,
      windowHours: ARCHIVE_WINDOW_HOURS,
      reason:
        'the response carries no numeric verifiedLast24h, so the archive count could not be read',
    };
  }
  const alert = count < minimum;
  return {
    level: alert ? 'alert' : 'ok',
    alert,
    count,
    minArchives: minimum,
    windowHours: ARCHIVE_WINDOW_HOURS,
    reason: alert
      ? `${count} verified archive(s) in the last ${ARCHIVE_WINDOW_HOURS} h — fewer than the ` +
        `${minimum} a four-a-day schedule should leave`
      : `${count} verified archive(s) in the last ${ARCHIVE_WINDOW_HOURS} h — at least the ` +
        `${minimum} required`,
  };
}

/** The state file stops a recurring unattested run from resetting the clock. */
export function readState(file) {
  if (!file) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return parseTime(parsed?.falseSince) ? { falseSince: parsed.falseSince } : null;
  } catch {
    return null;
  }
}

export function writeState(file, verdict) {
  if (!file) return;
  try {
    if (verdict.level === 'attested') {
      rmSync(file, { force: true });
      return;
    }
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ falseSince: verdict.since, updatedAt: new Date().toISOString() }, null, 2)}\n`);
  } catch (error) {
    // A monitor that cannot remember is still a monitor for this run; say so and continue.
    console.error(`[backup-attestation] could not write the state file: ${error?.message ?? error}`);
  }
}

export function defaultStatePath() {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'state');
  return path.join(base, 'InventoryAI', 'backup-attestation-state.json');
}

function argValue(name) {
  const prefix = `${name}=`;
  const hit = process.argv.slice(2).find((arg) => arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : '';
}

async function fetchStatus(url, { attempts = 3, timeoutMs = 15_000 } = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      if (!payload || typeof payload !== 'object') throw new Error('the response was not a JSON object');
      return payload;
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, 5_000));
    }
  }
  throw lastError ?? new Error('unreachable');
}

async function main() {
  if (process.argv.slice(2).includes('--help') || process.argv.slice(2).includes('-h')) {
    console.log('Usage: npm run monitor:backup-attestation -- [--url=<endpoint>] [--threshold-hours=24] [--state=<file>] [--json]');
    return;
  }
  const url = argValue('--url') || process.env.BACKUP_STATUS_URL || DEFAULT_URL;
  const thresholdHours = Number(argValue('--threshold-hours') || DEFAULT_THRESHOLD_HOURS);
  const stateFile = argValue('--state') || process.env.BACKUP_ATTESTATION_STATE || defaultStatePath();
  const asJson = process.argv.slice(2).includes('--json');

  let payload;
  try {
    payload = await fetchStatus(url);
  } catch (error) {
    const message = `the backup status endpoint could not be read (${error?.message ?? error})`;
    if (asJson) console.log(JSON.stringify({ level: 'unverified', alert: false, reason: message }, null, 2));
    console.error(`[backup-attestation] NOT VERIFIED (exit 2) — ${message}`);
    console.error('[backup-attestation] nothing was checked, so this says nothing about the schedule.');
    process.exitCode = 2;
    return;
  }

  if (typeof payload.scheduledAttested !== 'boolean') {
    const message = 'the response carries no boolean scheduledAttested field';
    if (asJson) console.log(JSON.stringify({ level: 'unverified', alert: false, reason: message }, null, 2));
    console.error(`[backup-attestation] NOT VERIFIED (exit 2) — ${message}`);
    process.exitCode = 2;
    return;
  }

  // Read first, judge second: a payload that cannot answer the volume question is not a
  // healthy schedule, and it must be reported as unverified rather than skipped silently.
  const volume = evaluateArchiveVolume({ payload });
  if (volume.level === 'unverified') {
    if (asJson) console.log(JSON.stringify({ level: 'unverified', alert: false, reason: volume.reason }, null, 2));
    console.error(`[backup-attestation] NOT VERIFIED (exit 2) — ${volume.reason}`);
    console.error('[backup-attestation] nothing was checked, so this says nothing about the schedule.');
    process.exitCode = 2;
    return;
  }

  const verdict = evaluateAttestation({
    payload,
    thresholdHours,
    falseSince: readState(stateFile)?.falseSince ?? null,
  });

  if (!verdict.alert) writeState(stateFile, verdict);

  const summary = {
    ...verdict,
    scheduledAttested: payload.scheduledAttested,
    attestationReason: payload.attestationReason ?? null,
    scheduledRunId: payload.scheduledRunId ?? null,
    attestedAt: payload.attestedAt ?? null,
    // Reported for context only. It is never an input to the verdict.
    fresh: payload.fresh ?? null,
    volume,
  };

  if (asJson) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`[backup-attestation] url       : ${url}`);
    console.log(`[backup-attestation] attested  : ${payload.scheduledAttested}${payload.attestationReason ? ` (${payload.attestationReason})` : ''}`);
    console.log(`[backup-attestation] fresh     : ${payload.fresh} — reported for context only, never used by this verdict`);
    console.log(`[backup-attestation] since     : ${verdict.since} (${verdict.hours} h of ${verdict.thresholdHours} h allowed)`);
    console.log(`[backup-attestation] volume    : ${volume.count} verified archive(s) in ${volume.windowHours} h — ${volume.level.toUpperCase()}`);
    console.log(`[backup-attestation] verdict   : ${verdict.level.toUpperCase()} — ${verdict.reason}`);
  }

  if (verdict.alert || volume.alert) process.exitCode = 1;
}

const isEntryPoint = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isEntryPoint) {
  main().catch((error) => {
    console.error(`[backup-attestation] NOT VERIFIED (exit 2) — ${error?.message ?? error}`);
    process.exitCode = 2;
  });
}
