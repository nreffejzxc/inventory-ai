// LR-04 — the deployment index preflight is read-only and preserves the
// operator exit contract. The index definitions themselves are covered by the
// required-index rollout and readiness suites; these tests pin the release gate:
// success, blocking, not-checked, and refusal of any forwarding argument.

import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  PREFLIGHT_ARGS,
  preflightInvocation,
  runDeploymentIndexPreflight,
} from '../scripts/deploy-index-preflight.mjs';

const packageJson = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
);

it('invokes migrate:required-indexes with the production preflight argument only', () => {
  const invocation = preflightInvocation();
  assert.match(invocation.command, /node(?:\.exe)?$/i);
  assert.equal(invocation.args.length, 2);
  assert.match(invocation.args[0], /[\\/]ensure-required-indexes\.mjs$/);
  assert.deepEqual(PREFLIGHT_ARGS, ['--with-production']);
  assert.equal(invocation.args.includes('--apply'), false);
  assert.equal(packageJson.scripts['predeploy:indexes'], 'node scripts/deploy-index-preflight.mjs');
  assert.equal(
    packageJson.scripts['migrate:required-indexes'],
    'node scripts/ensure-required-indexes.mjs',
    'the preflight script must be the same script the documented npm command runs',
  );
});

it('passes when all required indexes are ready', () => {
  let observed;
  const code = runDeploymentIndexPreflight({
    spawn: (command, args, options) => {
      observed = { command, args, options };
      return { status: 0 };
    },
  });

  assert.equal(code, 0);
  assert.deepEqual(observed.args, preflightInvocation().args);
  assert.equal(observed.args.includes('--apply'), false);
  assert.equal(observed.options.stdio, 'inherit');
});

it('blocks the release with exit 1 when any required index is not ready', () => {
  const code = runDeploymentIndexPreflight({ spawn: () => ({ status: 1 }) });
  assert.equal(code, 1);
});

it('blocks the release with exit 2 when the indexes could not be checked', () => {
  assert.equal(runDeploymentIndexPreflight({ spawn: () => ({ status: 2 }) }), 2);
  assert.equal(runDeploymentIndexPreflight({ spawn: () => ({ status: null }) }), 2);
  assert.equal(
    runDeploymentIndexPreflight({
      spawn: () => ({ status: null, error: new Error('spawn failed') }),
    }),
    2,
  );
});

it('never forwards --apply or any other argument to the migration CLI', () => {
  let spawned = false;
  const code = runDeploymentIndexPreflight({
    argv: ['--apply'],
    spawn: () => {
      spawned = true;
      return { status: 0 };
    },
  });

  assert.equal(code, 2);
  assert.equal(spawned, false, 'a read-only preflight must not run with --apply');
});
