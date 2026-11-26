// Schema-derived audit coverage guard.
//
// The matrix is only useful if it cannot silently fall behind the code. These
// tests compare it with the registered Mongoose schemas and the shared action
// constants, so adding a business-owned model or an audit action without a
// declared mutation/audit/key pair fails here before it can ship.

import assert from 'node:assert/strict';
import { it } from 'node:test';

import { AUDIT_ACTIONS } from '../src/constants/audit.ts';
import { models } from '../src/models/index.ts';
import {
  AUDIT_COVERAGE_EXEMPT_MODELS,
  AUDIT_MUTATION_COVERAGE,
  uncoveredAuditActions,
  uncoveredBusinessModels,
} from './audit-coverage-matrix.mjs';

const modelNames = new Set(models.map((model) => model.modelName));
const actionNames = new Set(Object.values(AUDIT_ACTIONS));
const businessModels = models
  .filter((model) => model.schema.path('businessId'))
  .map((model) => model.modelName)
  .sort();

it('declares audit coverage for every business-owned schema', () => {
  const missing = uncoveredBusinessModels(
    businessModels,
    AUDIT_MUTATION_COVERAGE,
    AUDIT_COVERAGE_EXEMPT_MODELS,
  );
  assert.deepEqual(
    missing,
    [],
    `Business-owned models without audit coverage or an explicit exclusion: ${missing.join(', ')}`,
  );
});

it('declares every AUDIT_ACTIONS mutation in the matrix', () => {
  const missing = uncoveredAuditActions(
    [...actionNames].sort(),
    AUDIT_MUTATION_COVERAGE,
  );
  assert.deepEqual(
    missing,
    [],
    `Audit actions without a declared mutation: ${missing.join(', ')}`,
  );
});

it('fails on a synthetic new model or action with no declaration', () => {
  assert.deepEqual(
    uncoveredBusinessModels(
      [...businessModels, 'FutureTenantModel'],
      AUDIT_MUTATION_COVERAGE,
      AUDIT_COVERAGE_EXEMPT_MODELS,
    ),
    ['FutureTenantModel'],
  );
  assert.deepEqual(
    uncoveredAuditActions(
      [...actionNames, 'FUTURE_AUDIT_ACTION'],
      AUDIT_MUTATION_COVERAGE,
    ),
    ['FUTURE_AUDIT_ACTION'],
  );
});

it('keeps the matrix tied to real schemas and actions, with an explicit key decision', () => {
  for (const entry of AUDIT_MUTATION_COVERAGE) {
    assert.ok(modelNames.has(entry.model), `unknown model in audit matrix: ${entry.model}`);
    assert.ok(actionNames.has(entry.action), `unknown audit action: ${entry.action}`);
    assert.equal(
      Object.hasOwn(entry, 'dedupeKey'),
      true,
      `${entry.model} ${entry.mutation} must declare dedupeKey (null for append-only)`,
    );
    if (entry.dedupeKey !== null) {
      assert.equal(typeof entry.dedupeKey, 'string');
      assert.ok(entry.dedupeKey.length > 0, `${entry.model} ${entry.mutation} has an empty key`);
    }
  }
});

it('does not declare the same model mutation twice', () => {
  const seen = new Set();
  for (const entry of AUDIT_MUTATION_COVERAGE) {
    const key = `${entry.model}\u0000${entry.mutation}\u0000${entry.action}`;
    assert.equal(seen.has(key), false, `duplicate audit coverage entry: ${key}`);
    seen.add(key);
  }
});

it('keeps every schema exemption a real business-owned model', () => {
  for (const model of Object.keys(AUDIT_COVERAGE_EXEMPT_MODELS)) {
    assert.ok(modelNames.has(model), `unknown exempt model: ${model}`);
    assert.ok(
      businessModels.includes(model),
      `exempt model is not business-owned: ${model}`,
    );
    assert.ok(
      AUDIT_COVERAGE_EXEMPT_MODELS[model].length > 0,
      `exempt model needs a reason: ${model}`,
    );
  }
});
