/**
 * Demo login (no password) is a developer-machine switch only (audit C1 / PPAF-5).
 *
 *   npm run test:api
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertDemoLoginSafe, demoLoginAllowed } from '../auth/demo-login';

test('P1 demo login needs DEMO_LOGIN=1 and is never on in production', () => {
  assert.equal(demoLoginAllowed({}), false);
  assert.equal(demoLoginAllowed({ DEMO_LOGIN: '1' }), true);
  assert.equal(demoLoginAllowed({ DEMO_LOGIN: 'true' }), false);
  assert.equal(demoLoginAllowed({ DEMO_LOGIN: '1', NODE_ENV: 'production' }), false);
});

test('P2 the API refuses to start with DEMO_LOGIN=1 in production', () => {
  assert.throws(() => assertDemoLoginSafe({ DEMO_LOGIN: '1', NODE_ENV: 'production' }), /Refusing to start/);
  assert.doesNotThrow(() => assertDemoLoginSafe({ NODE_ENV: 'production' }));
  assert.doesNotThrow(() => assertDemoLoginSafe({ DEMO_LOGIN: '1' }));
});
