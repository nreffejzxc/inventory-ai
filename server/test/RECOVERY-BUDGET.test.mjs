// The recovery budget is an ABSOLUTE pass deadline, not a fresh timeout per
// row. These assertions pin the two properties the watchdog relies on: a later
// row cannot extend the pass, and an aborted/deadline-exhausted operation is
// refused before its next write.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  RecoveryBudgetExceeded,
  assertRecoveryBudget,
  createRecoveryBudget,
  isRecoveryBudgetExceeded,
  isRecoveryBudgetExhausted,
  remainingMaxTimeMS,
} from '../src/services/recoveryBudget.service.ts';

test('remainingMaxTimeMS never resets the pass deadline', () => {
  const budget = createRecoveryBudget({ maxTimeMS: 5_000, deadlineAt: Date.now() + 1_200 });
  assert.ok(budget);
  const remaining = remainingMaxTimeMS(budget);
  assert.ok(remaining !== undefined && remaining <= 1_200, `got ${remaining}`);
  assert.ok(remaining >= 1);
});

test('an absolute deadline that has passed is exhausted and refuses the next write', () => {
  const budget = createRecoveryBudget({ maxTimeMS: 5_000, deadlineAt: Date.now() - 1 });
  assert.ok(budget);
  assert.equal(isRecoveryBudgetExhausted(budget), true);
  assert.equal(remainingMaxTimeMS(budget), 1);
  assert.throws(() => assertRecoveryBudget(budget), RecoveryBudgetExceeded);
});

test('an aborted signal is refused even when wall-clock time remains', () => {
  const controller = new AbortController();
  const budget = createRecoveryBudget({ signal: controller.signal, maxTimeMS: 5_000 });
  assert.ok(budget);
  assert.equal(isRecoveryBudgetExhausted(budget), false);
  controller.abort(new Error('watchdog'));
  assert.equal(isRecoveryBudgetExhausted(budget), true);
  assert.throws(() => assertRecoveryBudget(budget), RecoveryBudgetExceeded);
});

test('no budget is still a no-op for ordinary callers', () => {
  assert.equal(createRecoveryBudget(), undefined);
  assert.doesNotThrow(() => assertRecoveryBudget(undefined));
  assert.equal(remainingMaxTimeMS(undefined), undefined);
});

test('a maxTimeMS-only budget gets a bounded default deadline', () => {
  const before = Date.now();
  const budget = createRecoveryBudget({ maxTimeMS: 250 });
  assert.ok(budget);
  assert.ok(budget.deadlineAt >= before + 200);
  assert.ok(budget.deadlineAt <= before + 1_000);
  assert.equal(isRecoveryBudgetExceeded(new RecoveryBudgetExceeded()), true);
  assert.equal(isRecoveryBudgetExceeded(new Error('other')), false);
});