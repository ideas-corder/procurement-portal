// Guard for test / proof scripts (audit D2).
//
// These scripts create suppliers, tenders and bids, move deadlines, and some
// delete rows (prove_wave5e_attachments wipes core.files). They talk to the
// API at API_BASE and straight to the database through `docker exec` on the
// container named procurement-portal-db – which is ALSO the container's name on
// the server. Run there, they would write test data into the real database.
//
// So they refuse to run when:
//   * deploy/env.vps exists (it only exists on the server), or NODE_ENV=production
//   * API_BASE / WEB_BASE point anywhere but this machine
// Override (deliberately awkward): ALLOW_TEST_SCRIPTS_ON_SERVER=yes-i-know
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const local = (u) => !u || /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(u);
const problems = [];
if (existsSync(join(root, 'deploy', 'env.vps'))) problems.push('deploy/env.vps exists (this looks like the server)');
if (process.env.NODE_ENV === 'production') problems.push('NODE_ENV=production');
for (const k of ['API_BASE', 'WEB_BASE']) if (!local(process.env[k])) problems.push(`${k}=${process.env[k]} is not this machine`);

if (problems.length && process.env.ALLOW_TEST_SCRIPTS_ON_SERVER !== 'yes-i-know') {
  console.error(`Refusing to run a test script: ${problems.join('; ')}.`);
  console.error('These scripts write test data (and some delete rows). Run them on a dev machine only.');
  process.exit(2);
}
