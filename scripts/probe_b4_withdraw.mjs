// Audit B4 probe: procurement cannot withdraw a tender bid, must give a reason,
// and a withdrawal leaves an audit row with that reason.
//   node scripts/probe_b4_withdraw.mjs     (API on :33001; run e2e_quotations.mjs first for the audit check)
import './lib/not-on-server.mjs';
import { spawnSync } from 'node:child_process';

const API = process.env.API || 'http://localhost:33001';
const sql = (q) => { const r = spawnSync('docker', ['exec', 'procurement-portal-db', 'psql', '-U', 'proc', '-d', 'procurementDB', '-X', '-A', '-t', '-c', q], { encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
const login = async (e) => (await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: e, password: 'demo' }) })).json()).token;
const post = async (path, token, body) => { const r = await fetch(API + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) }); return { status: r.status, data: await r.json().catch(() => ({})) }; };
let fails = 0;
const check = (ok, name, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  - ' + info : ''}`); if (!ok) fails++; };
const proc = await login('procurement@pakboxes.pk');

// A live bid on an open tender (sealed or closed – both refused).
const tenderBid = sql(`SELECT q.id FROM proc.quotations q JOIN proc.rfq rf ON rf.id=q.rfq_id
  WHERE rf.sourcing_mode='open_tender' AND q.state='Submitted' ORDER BY q.submitted_at DESC LIMIT 1`);
const a = await post(`/quotations/${tenderBid}/withdraw`, proc, { reason: 'probe' });
check(a.status === 400 && /open tender/i.test(a.data.message), 'tender bid -> 400', `${a.status} ${a.data.message}`);
check(sql(`SELECT state FROM proc.quotations WHERE id='${tenderBid}'`) === 'Submitted', 'the tender bid is still Submitted');

// An invited quote: no reason -> 400, nothing changes.
const invited = sql(`SELECT q.id FROM proc.quotations q JOIN proc.rfq rf ON rf.id=q.rfq_id JOIN proc.purchase_requisitions pr ON pr.id=rf.pr_id
  WHERE rf.sourcing_mode='invited' AND rf.state='Open' AND pr.status='IN_PROCUREMENT_REVIEW' AND q.state='Submitted' ORDER BY q.submitted_at DESC LIMIT 1`);
for (const body of [{}, { reason: '   ' }]) {
  const r = await post(`/quotations/${invited}/withdraw`, proc, body);
  check(r.status === 400 && /reason is required/i.test(r.data.message), `no reason ${JSON.stringify(body)} -> 400`, `${r.status} ${r.data.message}`);
}
check(sql(`SELECT state FROM proc.quotations WHERE id='${invited}'`) === 'Submitted', 'that quote is still Submitted');

// The valid withdrawal from e2e_quotations left an audit row with its reason.
const audit = sql(`SELECT count(*) FROM audit.audit_log WHERE entity='proc.quotations' AND action='update'
  AND reason='Vendor withdrew after repricing' AND after->>'state'='Withdrawn' AND ts > now() - interval '30 minutes'`);
check(Number(audit) >= 1, 'a withdrawal is in the audit log with its reason (from e2e_quotations)', `${audit} row(s)`);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exitCode = fails ? 1 : 0;
