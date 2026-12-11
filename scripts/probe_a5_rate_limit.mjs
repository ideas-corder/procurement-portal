// Audit A5 probe: repeated failed sign-ins and set-password tries get a 429.
//   node scripts/probe_a5_rate_limit.mjs     (API on :33001)
//
// Leaves THIS client blocked for set-password for 15 minutes (the limit is per
// client). Restart the API afterwards (it keeps the counts in memory), e.g.
// touch apps/api/src/main.ts while `npm run api:dev` is running.
import './lib/not-on-server.mjs';
const API = process.env.API || 'http://localhost:33001';
let fails = 0;
const check = (ok, name, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  - ' + info : ''}`); if (!ok) fails++; };
const post = async (p, body) => { const r = await fetch(API + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, data: await r.json().catch(() => ({})) }; };

const ghost = `nobody${Date.now()}@example.test`;
const statuses = [];
for (let i = 0; i < 6; i++) statuses.push((await post('/auth/login', { email: ghost, password: 'wrong' })).status);
check(statuses.slice(0, 5).every(s => s === 401), 'first 5 wrong sign-ins -> 401', statuses.join(','));
const sixth = await post('/auth/login', { email: ghost, password: 'wrong' });
check(sixth.status === 429 && /Try again in \d+ minute/.test(sixth.data.message ?? ''), 'next try -> 429 with a wait time', `${sixth.status} ${sixth.data.message}`);

const other = await post('/auth/login', { email: 'procurement@pakboxes.pk', password: 'demo' });
check(other.status === 201 && other.data.token, 'another account from the same client still signs in', String(other.status));
for (let i = 0; i < 3; i++) await post('/auth/login', { email: 'procurement@pakboxes.pk', password: 'demo' });
check((await post('/auth/login', { email: 'procurement@pakboxes.pk', password: 'demo' })).status === 201, 'successful sign-ins are never limited');

// An unknown link is answered 200 { valid: false } (the page shows the reason);
// each one still counts as a failed guess.
const setStatuses = [];
for (let i = 0; i < 21; i++) {
  const r = await fetch(`${API}/auth/set-password/${'x'.repeat(43)}${i}`);
  const d = await r.json().catch(() => ({}));
  setStatuses.push(r.status === 200 && d.valid === false ? 'invalid' : r.status);
}
check(setStatuses.slice(0, 20).every(s => s === 'invalid'), 'first 20 bad set-password links -> "not valid"', [...new Set(setStatuses.slice(0, 20))].join(','));
check(setStatuses[20] === 429, '21st -> 429', String(setStatuses[20]));

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
console.log('Reminder: restart the API to clear the in-memory counts before running e2e scripts.');
process.exitCode = fails ? 1 : 0;
