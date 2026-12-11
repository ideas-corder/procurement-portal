// Audit C1 / PPAF-5 probe: staff passwords.
//   node scripts/probe_c1_passwords.mjs     (API on :33001 with DEMO_LOGIN=1; dist built by `npm run test:api`)
//
// Works on a NEW test staff account (never the seeded ones – the e2e scripts sign
// in as those with "demo"). Also starts the compiled API on :33098 / :33097 with
// NODE_ENV=production to prove the production behaviour.
import './lib/not-on-server.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const API = process.env.API || 'http://localhost:33001';
const sql = (q) => { const r = spawnSync('docker', ['exec', '-i', 'procurement-portal-db', 'psql', '-U', 'proc', '-d', 'procurementDB', '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], { input: q, encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
const post = async (base, path, body, token) => { const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }); return { status: r.status, data: await r.json().catch(() => ({})) }; };
const get = async (base, path, token) => { const r = await fetch(base + path, { headers: { authorization: `Bearer ${token}` } }); return { status: r.status, data: await r.json().catch(() => ({})) }; };
let fails = 0;
const check = (ok, name, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  - ' + info : ''}`); if (!ok) fails++; };

const run = Date.now() % 1e7;
const email = `c1probe${run}@pakboxes.test`;
// Same department AND cost centres as requester@ (a DB gate requires them to match).
const uid = sql(`INSERT INTO core.users (email, display_name, role, department_id, cost_center_ids)
  SELECT '${email}', 'C1 Probe ${run}', 'requester', department_id, cost_center_ids FROM core.users WHERE email='requester@pakboxes.pk'
  RETURNING id;`).split('\n')[0].trim(); // psql also prints the "INSERT 0 1" tag
console.log(`test account ${email} (${uid})\n`);

// 1. Local dev (DEMO_LOGIN=1): an account WITHOUT a password still signs in.
check((await post(API, '/auth/login', { email, password: 'anything' })).status === 201, 'dev, no password yet: signs in (demo login)');

// 2. Production build: no demo login.
function startProd(port, extra = {}) {
  return spawn(process.execPath, ['dist/main.js'], {
    cwd: new URL('../apps/api/', import.meta.url),
    env: { ...process.env, NODE_ENV: 'production', API_PORT: String(port), API_JWT_SECRET: 'k3Jx9pQ2vR8sT1uW4yZ6aB0cD5eF7gH9iJ2kL4mN6oP8qR0s', DEMO_LOGIN: '', ...extra },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}
const prod = startProd(33098);
let up = false;
for (let i = 0; i < 40 && !up; i++) { await sleep(500); up = await fetch('http://localhost:33098/health').then(r => r.ok).catch(() => false); }
check(up, 'production build started on :33098');
const P = 'http://localhost:33098';
const noPw = await post(P, '/auth/login', { email, password: 'anything' });
check(noPw.status === 401 && /no password yet/i.test(noPw.data.message), 'production, no password: 401 "ask an administrator"', `${noPw.status} ${noPw.data.message}`);
const seeded = await post(P, '/auth/login', { email: 'procurement@pakboxes.pk', password: 'demo' });
check(seeded.status === 401, 'production: seeded procurement@ with "demo" -> 401 (the old any-password hole)', String(seeded.status));
prod.kill();

// 3. DEMO_LOGIN=1 with NODE_ENV=production refuses to start.
const bad = startProd(33097, { DEMO_LOGIN: '1' });
const exit = await Promise.race([new Promise(r => bad.on('exit', code => r(code))), sleep(20000).then(() => 'still running')]);
let errText = ''; bad.stderr?.on('data', d => { errText += d; });
if (exit === 'still running') bad.kill();
check(exit !== 'still running', 'production + DEMO_LOGIN=1 refuses to start', `exit ${exit}`);

// 4. Admin creates a link; the user sets a password; then only that password works.
const admin = (await post(API, '/auth/login', { email: 'admin@pakboxes.pk', password: 'demo' })).data.token;
const proc = (await post(API, '/auth/login', { email: 'procurement@pakboxes.pk', password: 'demo' })).data.token;
check((await get(API, '/admin/users', proc)).status === 403, 'procurement cannot list users (403)');
check((await post(API, `/admin/users/${uid}/password-link`, {}, proc)).status === 403, 'procurement cannot create a link (403)');
const list = await get(API, '/admin/users', admin);
const me = list.data.users?.find(u => u.email === email);
check(list.status === 200 && me && me.hasPassword === false, 'admin sees the account, no password yet');
const link = await post(API, `/admin/users/${uid}/password-link`, {}, admin);
check(link.status === 201 && /\/set-password\//.test(link.data.url), 'admin creates a one-time link', `${link.status}`);
const token = String(link.data.url).split('/').pop();
check((await post(API, '/auth/set-password', { token, password: 'weak' })).status === 400, 'weak password refused');
const set = await post(API, '/auth/set-password', { token, password: `Strong${run}x` });
check(set.status === 201, 'password set through the link', `${set.status} ${set.data.message ?? ''}`);
check((await post(API, '/auth/set-password', { token, password: `Other${run}x` })).status === 400, 'the link works only once');
check((await post(API, '/auth/login', { email, password: `Strong${run}x` })).status === 201, 'right password -> signs in');
check((await post(API, '/auth/login', { email, password: 'wrong-pass1' })).status === 401, 'wrong password -> 401');
check((await post(API, '/auth/login', { email, password: 'demo' })).status === 401, '"demo" -> 401 even with DEMO_LOGIN=1 (has a password now)');
check(sql(`SELECT count(*) FROM audit.audit_log WHERE entity='core.users' AND entity_id='${uid}' AND after->>'password_link_issued'='true'`) === '1', 'link issue recorded in the audit log');
check((await post(API, '/auth/login', { email: 'procurement@pakboxes.pk', password: 'demo' })).status === 201, 'seeded accounts still sign in locally with "demo" (e2e scripts)');

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exitCode = fails ? 1 : 0;
