// The watchdog is the boundary between a timed-out reaper and the next pass.
// These tests exercise it without MongoDB: a cooperative callback drains and
// can release its lease, while a callback that ignores abort is reported as
// abandoned so its caller retains the lease instead of overlapping it.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  REAPER_ABORT_DRAIN_MS,
  runReaper,
} from '../src/services/recoveryScheduler.ts';

test('a reaper that finishes inside its deadline reports completed', async () => {
  const result = await runReaper('transfers', 200, async () => ({ scanned: 1 }));
  assert.equal(result.outcome.status, 'completed');
  assert.equal(result.abandoned, false);
  assert.deepEqual(result.value, { scanned: 1 });
});

test('a timed-out reaper that settles on abort drains and is not abandoned', async () => {
  let aborted = false;
  const result = await runReaper('claims', 30, (signal) =>
    new Promise((resolve) => {
      signal.addEventListener(
        'abort',
        () => {
          aborted = true;
          setTimeout(() => resolve({ scanned: 0 }), 10);
        },
        { once: true },
      );
    }),
  );

  assert.equal(aborted, true);
  assert.equal(result.outcome.status, 'timed_out');
  assert.equal(result.abandoned, false);
  assert.equal(result.value, null);
});

test('a reaper that ignores abort is fenced as abandoned', async () => {
  let aborted = false;
  const started = Date.now();
  const result = await runReaper('movements', 30, (signal) =>
    new Promise(() => {
      signal.addEventListener('abort', () => {
        aborted = true;
      }, { once: true });
    }),
  );

  assert.equal(aborted, true);
  assert.equal(result.outcome.status, 'abandoned');
  assert.equal(result.abandoned, true);
  assert.ok(
    Date.now() - started >= REAPER_ABORT_DRAIN_MS - 100,
    'the watchdog must give abort a bounded drain before fencing',
  );
});