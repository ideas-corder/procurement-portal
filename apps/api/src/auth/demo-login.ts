/**
 * "Demo login": signing in WITHOUT a password, as every staff account could
 * until audit C1 / PPAF-5 (2026-11-26).
 *
 * Decision (user): it stays only for a developer machine – the local app and
 * the e2e scripts sign in as the seeded accounts with "demo". It needs
 * DEMO_LOGIN=1 (on this machine: apps/api/.env, which git ignores) and is
 * impossible in production: the API refuses to start with DEMO_LOGIN=1 and
 * NODE_ENV=production, so it cannot be switched on there by accident.
 *
 * Even when it is on, it only applies to an account that has NO password yet;
 * an account with a password must always use it.
 */
export function demoLoginAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DEMO_LOGIN === '1' && env.NODE_ENV !== 'production';
}

/** Called once at startup (main.ts). */
export function assertDemoLoginSafe(env: NodeJS.ProcessEnv = process.env): void {
  if (env.DEMO_LOGIN === '1' && env.NODE_ENV === 'production') {
    throw new Error(
      'DEMO_LOGIN=1 is set in production. Refusing to start: it would let anyone sign in to accounts ' +
      'that have no password yet. Remove DEMO_LOGIN from the server environment.',
    );
  }
}
