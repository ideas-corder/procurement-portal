// Audit A3 probe: a failing request no longer sends SQL or session data to the client.
//   node scripts/probe_a3_errors.mjs     (API on :33001)
import './lib/not-on-server.mjs';
import { readFileSync } from 'node:fs';

const API = process.env.API || 'http://localhost:33001';
const LOG = new URL('../apps/api/.api-crash.log', import.meta.url);
let fails = 0;
const check = (ok, name, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  - ' + info : ''}`); if (!ok) fails++; };

const login = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'procurement@pakboxes.pk', password: 'demo' }) }).then(r => r.json());
const auth = { authorization: `Bearer ${login.token}` };

// A malformed id reaches a `$1::uuid` cast, which the database refuses.
const r = await fetch(`${API}/pr/not-a-uuid`, { headers: auth });
const text = await r.text();
let body = {}; try { body = JSON.parse(text); } catch { /* not json */ }
console.log(`  GET /pr/not-a-uuid -> ${r.status} ${text.slice(0, 200)}`);
check(r.status >= 400, 'request fails', String(r.status));
for (const leak of ['SET LOCAL', 'SQL was', 'current_user_id', 'user_cost_centers', 'psql exited', 'SELECT ']) {
  check(!text.includes(leak), `response has no "${leak}"`);
}
if (r.status === 500) {
  check(typeof body.ref === 'string' && body.ref.length === 8, 'response carries a reference', body.ref);
  const log = readFileSync(LOG, 'utf8');
  const at = log.lastIndexOf(`ref=${body.ref}`);
  check(at >= 0 && log.slice(at).includes('SQL was'), 'crash log has the full SQL under that reference');
}

// A normal request is unaffected.
const ok = await fetch(`${API}/tenders/overview`, { headers: auth });
check(ok.status === 200, 'normal request still 200', String(ok.status));

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exitCode = fails ? 1 : 0;
