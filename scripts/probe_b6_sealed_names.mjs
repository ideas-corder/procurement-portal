// Audit B6 probe: while a tender is sealed, no buyer-side payload names a bidder.
//   node scripts/probe_b6_sealed_names.mjs     (API on :33001)   read-only
import './lib/not-on-server.mjs';
import { spawnSync } from 'node:child_process';

const API = process.env.API || 'http://localhost:33001';
const sql = (q) => { const r = spawnSync('docker', ['exec', 'procurement-portal-db', 'psql', '-U', 'proc', '-d', 'procurementDB', '-X', '-A', '-t', '-c', q], { encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
const login = async (e) => (await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: e, password: 'demo' }) })).json()).token;
const get = async (p, t) => { const r = await fetch(API + p, { headers: { authorization: `Bearer ${t}` } }); return { status: r.status, text: await r.text() }; };
let fails = 0;
const check = (ok, name, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  - ' + info : ''}`); if (!ok) fails++; };
const proc = await login('procurement@pakboxes.pk');

// Sealed tenders that have bids: one PR-based, one direct.
for (const [label, where] of [['PR-based', 'rf.pr_id IS NOT NULL'], ['direct', 'rf.pr_id IS NULL']]) {
  const row = sql(`SELECT rf.id || '|' || coalesce(rf.pr_id::text, '') FROM proc.rfq rf
    WHERE rf.sourcing_mode='open_tender' AND rf.state='Open' AND rf.deadline_at > now() AND ${where}
      AND EXISTS (SELECT 1 FROM proc.quotations q WHERE q.rfq_id = rf.id AND q.state='Submitted')
    ORDER BY rf.created_at DESC LIMIT 1`);
  if (!row) { console.log(`SKIP  no sealed ${label} tender with bids`); continue; }
  const [rfqId, prId] = row.split('|');
  const names = sql(`SELECT string_agg(DISTINCT v.legal_name || '|' || v.vendor_code || '|' || v.id, '|') FROM proc.rfq_invitations i JOIN core.vendors v ON v.id=i.vendor_id WHERE i.rfq_id='${rfqId}'`).split('|').filter(Boolean);
  const paths = prId ? [`/rfq/${rfqId}`, `/pr/${prId}/sourcing`, `/pr/${prId}/quotes`] : [`/tenders/${rfqId}`];
  for (const p of paths) {
    const r = await get(p, proc);
    const leaked = names.filter(n => r.text.includes(n));
    check(r.status === 200 && leaked.length === 0, `${label} ${p.split('/').slice(0, 2).join('/')}/… names no bidder`, r.status !== 200 ? `status ${r.status}` : leaked.length ? `leaked: ${leaked.slice(0, 3).join(', ')}` : `${names.length / 3} bidder(s) checked`);
  }
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exitCode = fails ? 1 : 0;
