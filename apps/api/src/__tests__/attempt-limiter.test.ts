/**
 * Failed-attempt limits for sign-in and set-password (audit A5).
 *
 *   npm run test:api
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AttemptLimiter, tooManyAttempts } from '../auth/attempt-limiter';

const MIN = 60_000;

test('R1 blocks after max failures, inside the window only', () => {
  let t = 0;
  const l = new AttemptLimiter(5, 15 * MIN, () => t);
  for (let i = 0; i < 5; i++) { assert.equal(l.retryAfterMs('k'), 0); l.fail('k'); t += MIN; }
  assert.ok(l.retryAfterMs('k') > 0, 'sixth try is blocked');
  // The first failure was at t=0; it leaves the window at 15 min.
  t = 15 * MIN + 1;
  assert.equal(l.retryAfterMs('k'), 0, 'free again once the oldest failure ages out');
});

test('R2 success clears the key; keys are independent', () => {
  const l = new AttemptLimiter(2, 15 * MIN, () => 0);
  l.fail('a'); l.fail('a');
  assert.ok(l.retryAfterMs('a') > 0);
  assert.equal(l.retryAfterMs('b'), 0);
  l.clear('a');
  assert.equal(l.retryAfterMs('a'), 0);
});

test('R3 the wait is the time until the oldest counted failure expires', () => {
  let t = 0;
  const l = new AttemptLimiter(3, 10 * MIN, () => t);
  l.fail('k'); t = 2 * MIN; l.fail('k'); t = 4 * MIN; l.fail('k');
  assert.equal(l.retryAfterMs('k'), 6 * MIN);
});

test('R4 the 429 says how long to wait', () => {
  const e = tooManyAttempts(6 * MIN);
  assert.equal(e.getStatus(), 429);
  assert.equal(e.message, 'Too many failed sign-in attempts. Try again in 6 minutes.');
  assert.equal(tooManyAttempts(1).message, 'Too many failed sign-in attempts. Try again in 1 minute.');
});
