// Audit A1 probe: a NUL character can no longer reach psql.
//   node scripts/probe_a1_nul.mjs        (API on :33001, dist built by `npm run test:api` / api:build)
import './lib/not-on-server.mjs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { DbService } = require('../apps/api/dist/db/db.service.js');

const API = process.env.API || 'http://localhost:33001';
let fails = 0;
const check = (ok, name, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  - ' + info : ''}`); if (!ok) fails++; };

// 1. Through HTTP, no login needed: the request guard refuses it.
const r = await fetch(`${API}/auth/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: "a\u0000'; SELECT 1; \\! echo PWNED\n'@x.pk", password: 'x' }),
});
const body = await r.json().catch(() => ({}));
check(r.status === 400 && /invalid character/.test(body.message ?? ''), 'POST /auth/login with NUL -> 400', `${r.status} ${body.message}`);

// 2. Straight into DbService (as if a route had no guard): refused before psql runs.
const db = new DbService();
let threw = null;
try { await db.query('SELECT $1::text AS v', ["x\u0000'; SELECT current_user; \\! echo PWNED\n'"]); }
catch (e) { threw = e; }
check(threw && /invalid character/.test(threw.message), 'DbService refuses a NUL parameter', threw?.message);

// 3. A quote inside an array element round-trips as data.
const a = await db.query('SELECT ($1::text[])[1] AS first, array_length($1::text[], 1) AS n', [["O'Brien", 'plain']]);
check(a.rows[0]?.first === "O'Brien" && String(a.rows[0]?.n) === '2', "array element with ' is stored as data", JSON.stringify(a.rows[0]));

// 4. Ordinary text with quotes and backslashes still round-trips.
const t = await db.query('SELECT $1::text AS v', ["it's a \\ test"]);
check(t.rows[0]?.v === "it's a \\ test", 'plain text with quote and backslash unchanged', t.rows[0]?.v);

// 5. A normal login still works.
const ok = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'procurement@pakboxes.pk', password: 'demo' }) });
check(ok.status === 201 || ok.status === 200, 'normal login still works', String(ok.status));

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
// exitCode, not process.exit(): exiting while the last psql child is still
// closing trips a libuv assertion on Windows.
process.exitCode = fails ? 1 : 0;
