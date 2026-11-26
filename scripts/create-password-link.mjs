// Create a one-time set-password link for ONE account, from the server itself.
//
//   node scripts/create-password-link.mjs admin@pakboxes.pk
//   PUBLIC_WEB_URL=https://portal.example.com PG_CONTAINER=procurement-portal-db node scripts/create-password-link.mjs admin@…
//
// Why it exists (audit C1 / PPAF-5): staff now need a real password, and links
// are normally created by an administrator in Admin → Users. On a fresh server
// no administrator has a password yet, so the FIRST one is created here, by
// someone with shell access to the server (the database container). Prints the
// link once; it works once and expires in 7 days. Any older open link for the
// account stops working.
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';

const email = (process.argv[2] || '').trim().toLowerCase();
if (!/^[^@\s]+@[^@\s]+$/.test(email)) {
  console.error('usage: node scripts/create-password-link.mjs <email>');
  process.exit(2);
}
const container = process.env.PG_CONTAINER || 'procurement-portal-db';
const dbUser = process.env.DB_USER || 'proc';
const dbName = process.env.DB_NAME || 'procurementDB';
const base = (process.env.PUBLIC_WEB_URL || 'http://localhost:33002').replace(/\/+$/, '');
const hours = Number(process.env.SUPPLIER_PASSWORD_LINK_HOURS) > 0 ? Number(process.env.SUPPLIER_PASSWORD_LINK_HOURS) : 168;

const psql = (sql) => {
  // -q: no "INSERT 0 1"-style command tags in the output, only the values.
  const r = spawnSync('docker', ['exec', '-i', container, 'psql', '-U', dbUser, '-d', dbName, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8' });
  if (r.status !== 0) { console.error(r.stderr || r.stdout); process.exit(1); }
  return r.stdout.trim();
};
// The email is only ever used inside a quoted literal after this check.
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;

const id = psql(`SELECT id FROM core.users WHERE lower(email) = ${lit(email)} AND active;`);
if (!id) { console.error(`No active account with email ${email}.`); process.exit(1); }

const raw = randomBytes(32).toString('base64url');
const hash = createHash('sha256').update(raw).digest('hex');
const expires = psql(`
  UPDATE core.password_set_tokens SET used_at = now() WHERE user_id = ${lit(id)}::uuid AND used_at IS NULL;
  INSERT INTO core.password_set_tokens (user_id, token_hash, expires_at, created_by_user_id)
  VALUES (${lit(id)}::uuid, ${lit(hash)}, now() + interval '${hours} hours', ${lit(id)}::uuid)
  RETURNING expires_at;`).split('\n').pop();

console.log(`Set-password link for ${email} (works once, expires ${expires}):\n\n  ${base}/set-password/${raw}\n`);
