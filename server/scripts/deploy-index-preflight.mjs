#!/usr/bin/env node
// LR-04 — read-only deployment index preflight.
//
// This is the release gate, not the migration. It always invokes the existing
// `migrate:required-indexes` command with `--with-production` and never accepts
// or forwards `--apply`. Exit codes are deliberately the operator contract:
//
//   0  every required production index is present with its exact definition
//   1  at least one is missing, has the wrong shape, or could not be verified
//   2  NOT CHECKED (arguments, connection, configuration)
//
// A non-zero result stops the release. No index is created, modified or dropped
// by a preflight run.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(here, '..');
const preflightScript = path.join(here, 'ensure-required-indexes.mjs');

/** The literal arguments the deployment preflight is allowed to send. */
export const PREFLIGHT_ARGS = Object.freeze(['--with-production']);

export function preflightInvocation() {
  return {
    command: process.execPath,
    args: [preflightScript, ...PREFLIGHT_ARGS],
  };
}

/**
 * Run the index preflight without ever becoming an apply path.
 *
 * `spawn` and `env` are injectable so the exit contract can be tested without a
 * database. Any forwarded argument is refused with exit 2: in particular,
 * `npm run predeploy:indexes -- --apply` can never reach the migration CLI.
 */
export function runDeploymentIndexPreflight({
  argv = process.argv.slice(2),
  spawn = spawnSync,
  env = process.env,
} = {}) {
  if (argv.length > 0) {
    console.error(
      `[predeploy:indexes] refusing arguments (${argv.join(' ')}): the deployment preflight is ` +
        'read-only and always uses --with-production. Nothing was checked or changed.',
    );
    return 2;
  }

  const { command, args } = preflightInvocation();
  const result = spawn(command, args, {
    cwd: serverRoot,
    env,
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.error) {
    console.error(
      `[predeploy:indexes] could not run the index preflight: ${result.error.message}. ` +
        'Nothing was changed.',
    );
    return 2;
  }
  if (result.status === 0) {
    console.log('[predeploy:indexes] all required indexes are ready; the release may proceed.');
    return 0;
  }
  if (result.status === 1) {
    console.error(
      '[predeploy:indexes] the required indexes are not ready (missing, wrong-shaped, or failed ' +
        'verification); the release is blocked. Nothing was changed.',
    );
    return 1;
  }
  console.error(
    '[predeploy:indexes] the preflight could not verify the indexes; the release is blocked. ' +
      'Nothing was changed.',
  );
  return 2;
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  process.exitCode = runDeploymentIndexPreflight();
}
