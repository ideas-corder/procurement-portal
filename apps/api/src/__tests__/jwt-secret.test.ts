/**
 * The session signing key (audit A2): production refuses to start without a
 * proper one; local development keeps working with the dev key.
 *
 *   npm run test:api
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEV_JWT_SECRET, jwtSecret } from '../auth/jwt-secret';

const quiet = { warn: () => undefined };
const STRONG = 'k3Jx9pQ2vR8sT1uW4yZ6aB0cD5eF7gH9iJ2kL4mN6oP8qR0s';

test('J1 production with a strong key uses it', () => {
  assert.equal(jwtSecret({ NODE_ENV: 'production', API_JWT_SECRET: STRONG }, quiet), STRONG);
});

test('J2 production refuses a missing, dev, placeholder or short key', () => {
  for (const API_JWT_SECRET of [undefined, '', '   ', DEV_JWT_SECRET, 'CHANGE_ME_openssl_rand_base64_48', 'short-but-real']) {
    assert.throws(() => jwtSecret({ NODE_ENV: 'production', API_JWT_SECRET }, quiet), /Refusing to start/, String(API_JWT_SECRET));
  }
});

test('J3 local development still runs, with a warning', () => {
  const warnings: string[] = [];
  const log = { warn: (m: string) => { warnings.push(m); } };
  assert.equal(jwtSecret({}, log), DEV_JWT_SECRET);
  assert.equal(jwtSecret({ API_JWT_SECRET: 'short-local' }, log), 'short-local');
  assert.equal(warnings.length, 2);
  assert.equal(jwtSecret({ API_JWT_SECRET: STRONG }, log), STRONG);
  assert.equal(warnings.length, 2, 'a strong key gives no warning');
});
