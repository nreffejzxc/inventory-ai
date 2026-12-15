// The live workflow run list the console shows on the Backups page.
//
// WHY THIS FILE EXISTS. Every other backup figure comes from a record the runner wrote after it
// finished. A delivery that GitHub queued and has not started writes nothing, and a run that failed
// before its first write looks identical to a delivery that never happened. This reader answers that
// one question — is a run queued or running, and did the last one fail — and its failure modes are
// the ones that would quietly lie: a refused read presented as "no runs", a failed run presented as
// a green one, and a manual dispatch counted as a scheduled delivery.
//
// WHAT IT DOES NOT PROVE. That GitHub is reachable from the deployed host. That needs the deployed
// service and is stated as unverified in the audit report rather than implied by a stubbed fetch.
//
// No credential, no network: every case drives a stubbed `fetch`.
import assert from 'node:assert/strict';
import { describe, it, beforeEach } from 'node:test';

import {
  BACKUP_REPOSITORY,
  BACKUP_WORKFLOW_FILE,
  readBackupActionsStatus,
  resetBackupActionsCache,
} from '../src/services/backupActionsStatus.service.ts';

const NOW = new Date('2026-12-13T17:35:00Z');

/** A GitHub run row, with only the fields the reader maps. */
function run(overrides = {}) {
  return {
    id: 1,
    event: 'schedule',
    status: 'completed',
    conclusion: 'success',
    head_sha: '5c3a5651300d499ff2977ff8a9bd11f3a490eece',
    html_url: 'https://github.com/nreffejzxc/inventory-ai/actions/runs/1',
    created_at: '2026-12-13T12:41:56Z',
    run_started_at: '2026-12-13T12:41:56Z',
    updated_at: '2026-12-13T12:43:10Z',
    ...overrides,
  };
}

const ok = (rows) => async () => ({ ok: true, status: 200, json: async () => ({ workflow_runs: rows }) });

describe('the live workflow run list', () => {
  beforeEach(() => resetBackupActionsCache());

  it('reads the backup workflow of this repository, with no credential', async () => {
    let seen = null;
    const value = await readBackupActionsStatus({
      now: NOW,
      cacheMs: 0,
      fetchImpl: async (url, init) => {
        seen = { url, init };
        return { ok: true, status: 200, json: async () => ({ workflow_runs: [run()] }) };
      },
    });
    assert.equal(value.available, true);
    assert.equal(value.repository, BACKUP_REPOSITORY);
    assert.equal(value.workflow, BACKUP_WORKFLOW_FILE);
    assert.match(seen.url, /\/repos\/nreffejzxc\/inventory-ai\/actions\/workflows\/backup-daily\.yml\/runs/);
    assert.equal(seen.init.headers.authorization, undefined);
  });

  it('maps a run and works out its duration', async () => {
    const value = await readBackupActionsStatus({ now: NOW, cacheMs: 0, fetchImpl: ok([run()]) });
    const [first] = value.runs;
    assert.equal(first.event, 'schedule');
    assert.equal(first.conclusion, 'success');
    assert.equal(first.headSha.slice(0, 7), '5c3a565');
    assert.equal(first.durationSeconds, 74);
    assert.equal(value.latestConclusion, 'success');
    assert.equal(value.running, false);
  });

  it('counts a queued run as running', async () => {
    const value = await readBackupActionsStatus({
      now: NOW,
      cacheMs: 0,
      fetchImpl: ok([run({ status: 'queued', conclusion: null, updated_at: undefined })]),
    });
    assert.equal(value.running, true);
    assert.equal(value.runs[0].conclusion, null);
    assert.equal(value.runs[0].durationSeconds, null);
  });

  it('reports the newest SCHEDULED delivery even when a dispatch is newer', async () => {
    const value = await readBackupActionsStatus({
      now: NOW,
      cacheMs: 0,
      fetchImpl: ok([
        run({ id: 2, event: 'workflow_dispatch', created_at: '2026-12-13T16:00:00Z' }),
        run({ id: 1, event: 'schedule', created_at: '2026-12-13T12:41:56Z' }),
      ]),
    });
    assert.equal(value.runs[0].id, 2);
    assert.equal(value.latestScheduledAt, '2026-12-13T12:41:56Z');
  });

  it('reports a refused read as NOT VERIFIED, never as an empty list', async () => {
    const value = await readBackupActionsStatus({
      now: NOW,
      cacheMs: 0,
      fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({}) }),
    });
    assert.equal(value.available, false);
    assert.equal(value.runs.length, 0);
    assert.equal(value.running, null);
    assert.match(value.reason ?? '', /403/);
    assert.match(value.reason ?? '', /allowance/);
  });

  it('reports an unreachable GitHub without throwing', async () => {
    const value = await readBackupActionsStatus({
      now: NOW,
      cacheMs: 0,
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    assert.equal(value.available, false);
    assert.match(value.reason ?? '', /could not be reached/);
  });

  it('reports an unexpected body rather than an empty result', async () => {
    const value = await readBackupActionsStatus({
      now: NOW,
      cacheMs: 0,
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ message: 'nope' }) }),
    });
    assert.equal(value.available, false);
    assert.match(value.reason ?? '', /unexpected body/);
  });

  it('serves one read twice inside its cache window and says it was cached', async () => {
    let calls = 0;
    const counting = async () => {
      calls += 1;
      return { ok: true, status: 200, json: async () => ({ workflow_runs: [run()] }) };
    };
    const first = await readBackupActionsStatus({ now: NOW, cacheMs: 60_000, fetchImpl: counting });
    const second = await readBackupActionsStatus({ now: NOW, cacheMs: 60_000, fetchImpl: counting });
    assert.equal(calls, 1);
    assert.equal(first.cached, false);
    assert.equal(second.cached, true);
    assert.equal(second.available, true);
  });

  it('says the verdict is not the backup state', async () => {
    const value = await readBackupActionsStatus({ now: NOW, cacheMs: 0, fetchImpl: ok([run()]) });
    assert.match(value.note, /freshness verdict/);
  });
});
