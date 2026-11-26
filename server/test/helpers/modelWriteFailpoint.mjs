/**
 * Test-only write failpoint for DB-backed recovery fencing tests.
 *
 * `holdModelWrite` replaces one Mongoose static write with a promise that never
 * settles the first time it is called. The real recovery code runs against
 * MongoDB and reaches the write; the scheduler's deadline then expires while the
 * callback is still waiting. Nothing in production imports this file, and the
 * original method is restored after each test.
 */

export function holdModelWrite(model, method) {
  const original = model[method];
  if (typeof original !== 'function') {
    throw new Error(`${model.modelName}.${method} is not a function`);
  }

  let reachedResolve;
  const reached = new Promise((resolve) => {
    reachedResolve = resolve;
  });
  let armed = true;
  let calls = 0;

  model[method] = function failpoint(...args) {
    calls += 1;
    if (!armed) return original.apply(this, args);
    armed = false;
    reachedResolve();
    // Deliberately ignore abort/the Mongoose maxTimeMS option: this simulates a
    // driver call that has already reached the server and cannot be cancelled
    // before the watchdog's drain window opens.
    return new Promise(() => {});
  };

  return {
    reached,
    calls: () => calls,
    restore() {
      model[method] = original;
    },
  };
}
