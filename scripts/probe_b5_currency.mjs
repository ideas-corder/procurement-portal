// Audit B5 probe: a supplier cannot quote in another currency or set its own FX rate.
//   node scripts/probe_b5_currency.mjs     (API on :33001)
//
// Logged-in path: creates one supplier and one tender (test data, like the e2e scripts).
// Token path: borrows one open invitation's token hash and restores it in `finally`;
// the request is refused, so nothing is written there.
import { applyVendor } from './lib/onboard.mjs';
import './lib/not-on-server.mjs';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';

const API = process.env.API || 'http://localhost:33001';
const sql = (q) => { const r = spawnSync('docker', ['exec', '-i', 'procurement-portal-db', 'psql', '-U', 'proc', '-d', 'procurementDB', '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], { input: q, encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
async function api(path, { method = 'GET', token, body } = {}) {
  const r = await fetch(API + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let d; try { d = t ? JSON.parse(t) : null; } catch { d = t; }
  return { status: r.status, data: d };
}
const login = async (e, p = 'demo') => (await api('/auth/login', { method: 'POST', body: { email: e, password: p } })).data?.token;
let fails = 0;
const check = (ok, name, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  - ' + info : ''}`); if (!ok) fails++; };
const proc = await login('procurement@pakboxes.pk');

// ── logged-in supplier on a fresh PKR tender ──
const run = Date.now() % 1e7;
const email = `fx${run}@example.test`;
const sub = await applyVendor(API, { method: 'POST', body: { legalName: `FX Bidder ${run}`, ntn: `${run}-66`, contactName: 'FX', contactEmail: email, categories: 'IT_HARDWARE' } });
const app = (await api('/vendors/applications', { token: proc })).data.applications.find(a => a.reference === sub.data.reference);
const ap = await api(`/vendors/applications/${app.id}/approve`, { method: 'POST', token: proc, body: {} });
await api('/auth/set-password', { method: 'POST', body: { token: ap.data.passwordLink.url.split('/').pop(), password: `FxPw${run}` } });
const supplier = await login(email, `FxPw${run}`);
const t = await api('/tenders', { method: 'POST', token: proc, body: { title: `FX probe ${run}`, notes: 'audit B5 probe', deadlineAt: new Date(Date.now() + 2 * 86400e3).toISOString(), items: [{ description: 'Monitor', quantity: 4, uom: 'EA', category: 'IT_HARDWARE' }] } });
const j = await api(`/supplier/tenders/${t.data.id}/join`, { method: 'POST', token: supplier });
const f = await api(`/supplier/rfq/${j.data.invitationId}`, { token: supplier });
const quote = (extra) => api(`/supplier/rfq/${j.data.invitationId}/quote`, { method: 'POST', token: supplier,
  body: { lines: [{ lineNo: f.data.lines[0].lineNo, unitPrice: 250 }], totalAmount: 1000, leadTime: '10 days', warranty: '1 yr', paymentTerms: '30 days', ...extra } });

// The logged-in form never forwards currency or FX (supplier.service builds the
// quote itself), so a supplier who adds them is simply ignored – the bid is
// stored in the tender's currency at FX 1.
const ok = await quote({ currency: 'USD', fxRate: 0.001 });
check(ok.status < 300, 'logged-in bid sent with USD and fxRate 0.001 -> accepted', `${ok.status} ${ok.data?.message ?? ''}`);
const row = sql(`SELECT currency || '|' || fx_rate || '|' || total_amount || '|' || normalized_total_pkr FROM proc.quotations WHERE rfq_id='${t.data.id}'`);
const [cur, fx, total, norm] = row.split('|');
check(cur === 'PKR' && Number(fx) === 1 && Number(norm) === Number(total), 'stored in the tender currency with FX 1 (the supplier FX was ignored)', row);

// ── token link (vendor portal) ──
const inv = sql(`SELECT i.id || '|' || coalesce(i.token_hash,'') || '|' || coalesce(i.expires_at::text,'') || '|' || rf.currency
  FROM proc.rfq_invitations i JOIN proc.rfq rf ON rf.id = i.rfq_id JOIN proc.purchase_requisitions pr ON pr.id = rf.pr_id
 WHERE rf.state='Open' AND rf.sourcing_mode='invited' AND pr.status='IN_PROCUREMENT_REVIEW' AND i.submitted=false AND i.declined=false
 ORDER BY rf.created_at DESC LIMIT 1;`);
if (!inv) console.log('SKIP  token path: no open unsubmitted invitation to borrow');
else {
  const [invId, oldHash, oldExp, rfqCur] = inv.split('|');
  const other = rfqCur === 'USD' ? 'EUR' : 'USD';
  const token = randomBytes(32).toString('base64url');
  try {
    sql(`UPDATE proc.rfq_invitations SET token_hash='${createHash('sha256').update(token).digest('hex')}', expires_at=now()+interval '1 hour' WHERE id='${invId}';`);
    const before = sql(`SELECT count(*) FROM proc.quotations q JOIN proc.rfq_invitations i ON i.rfq_id=q.rfq_id AND i.vendor_id=q.vendor_id WHERE i.id='${invId}';`);
    const r = await api(`/vendor-portal/${token}/quote`, { method: 'POST', body: { lines: [{ rfqLineNo: 1, unitPrice: 1 }], totalAmount: 1, currency: other, leadTimeDays: 5 } });
    check(r.status === 400 && new RegExp(`quoted in ${rfqCur}`).test(r.data?.message ?? ''), `token link: quote in ${other} on a ${rfqCur} RFQ -> 400`, `${r.status} ${r.data?.message}`);
    check(sql(`SELECT count(*) FROM proc.quotations q JOIN proc.rfq_invitations i ON i.rfq_id=q.rfq_id AND i.vendor_id=q.vendor_id WHERE i.id='${invId}';`) === before, 'token link: nothing written');
  } finally {
    sql(`UPDATE proc.rfq_invitations SET token_hash=${oldHash ? `'${oldHash}'` : 'NULL'}, expires_at=${oldExp ? `'${oldExp}'` : 'NULL'} WHERE id='${invId}';`);
    check(sql(`SELECT coalesce(token_hash,'') || '|' || coalesce(expires_at::text,'') FROM proc.rfq_invitations WHERE id='${invId}';`) === `${oldHash}|${oldExp}`, 'borrowed invitation restored exactly');
  }
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exitCode = fails ? 1 : 0;
