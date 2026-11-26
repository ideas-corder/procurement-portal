import { Logger } from '@nestjs/common';

/** Local development only. Anyone who has read this repository knows it. */
export const DEV_JWT_SECRET = 'dev-only-jwt-secret-change-me';
const MIN_LENGTH = 32;

/**
 * The key every session token is signed and checked with (audit A2).
 *
 * Whoever knows it can mint a token for any user, admin included, so in
 * production it must be set, long, and not a value written down anywhere:
 * the API refuses to start otherwise, rather than quietly running on the dev
 * key. `CHANGE_ME…` is refused by name because deploy/env.vps.example ships
 * a 32-character placeholder that a length check alone would accept.
 *
 * Outside production the dev key is still allowed, with a warning, so a local
 * checkout runs without any setup.
 */
export function jwtSecret(env: NodeJS.ProcessEnv = process.env, log: Pick<Logger, 'warn'> = Logger): string {
  const value = (env.API_JWT_SECRET ?? '').trim();
  const production = env.NODE_ENV === 'production';

  const problem =
    !value ? 'API_JWT_SECRET is not set'
    : value === DEV_JWT_SECRET ? 'API_JWT_SECRET is the public development value'
    : /CHANGE_ME/i.test(value) ? 'API_JWT_SECRET is still the CHANGE_ME placeholder'
    : value.length < MIN_LENGTH ? `API_JWT_SECRET is shorter than ${MIN_LENGTH} characters`
    : null;

  if (!problem) return value;
  if (production) {
    throw new Error(
      `${problem}. Refusing to start: anyone who knows the key can sign in as any user. ` +
      'Set a long random value (openssl rand -base64 48) in deploy/env.vps.',
    );
  }
  log.warn(`${problem}. Allowed only because NODE_ENV is not production.`, 'Auth');
  return value || DEV_JWT_SECRET;
}
