// Audit A8 probe: two bids sent at the same moment by one supplier leave exactly
// one bid. The loser gets 409 (lost the race at the database) or 400 ("already
// submitted", lost it at the check) – never a second row.
//   node scripts/probe_a8_double_bid.mjs     (API on :33001)
//
// Creates one supplier and ROUNDS tenders (test data, like the e2e scripts).
import { applyVendor } from './lib/onboard.mjs';
import './lib/not-on-server.mjs';
import { spawnSync } from 'node:child_process';

const API = process.env.API_BASE || 'http://127.0.0.1:33001';
const ROUNDS = Number(process.env.ROUNDS || 5);
let fails = 0;
const check = (ok, name, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  - ' + info : ''}`); if (!ok) fails++; };
const sql = (q) => {
  const r = spawnSync('docker', ['exec', 'procurement-portal-db', 'psql', '-U', 'proc', '-d', 'procurementDB', '-X', '-A', '-t', '-c', q], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim();
};
async function api(path, { method = 'GET', token, body } = {}) {
  const r = await fetch(API + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let d; try { d = t ? JSON.parse(t) : null; } catch { d = t; }
  return { status: r.status, data: d };
}
const login = async (e, p = 'demo') => (await api('/auth/login', { method: 'POST', body: { email: e, password: p } })).data?.token;

const run = Date.now() % 1e7;
const procurement = await login('procurement@pakboxes.pk');

// One supplier in IT_HARDWARE, created through the real onboarding path.
const email = `race${run}@example.test`;
const sub = await applyVendor(API, { method: 'POST', body: { legalName: `Race Bidder ${run}`, ntn: `${run}-77`, contactName: 'Race', contactEmail: email, categories: 'IT_HARDWARE' } });
const app = (await api('/vendors/applications', { token: procurement })).data.applications.find(a => a.reference === sub.data.reference);
const ap = await api(`/vendors/applications/${app.id}/approve`, { method: 'POST', token: procurement, body: {} });
const pw = `RacePw${run}`;
await api('/auth/set-password', { method: 'POST', body: { token: ap.data.passwordLink.url.split('/').pop(), password: pw } });
const supplier = await login(email, pw);
const vendorId = sql(`SELECT id FROM core.vendors WHERE legal_name = 'Race Bidder ${run}'`);

for (let i = 1; i <= ROUNDS; i++) {
  const t = await api('/tenders', { method: 'POST', token: procurement, body: {
    title: `Race probe ${run}-${i}`, notes: 'audit A8 probe', deadlineAt: new Date(Date.now() + 2 * 86400e3).toISOString(),
    items: [{ description: 'Mouse', quantity: 2, uom: 'EA', category: 'IT_HARDWARE' }] } });
  const id = t.data.id;
  const j = await api(`/supplier/tenders/${id}/join`, { method: 'POST', token: supplier });
  const f = await api(`/supplier/rfq/${j.data.invitationId}`, { token: supplier });
  const quote = (price) => api(`/supplier/rfq/${j.data.invitationId}/quote`, { method: 'POST', token: supplier,
    body: { lines: [{ lineNo: f.data.lines[0].lineNo, unitPrice: price / 2 }], totalAmount: price, leadTime: '10 days', warranty: '1 yr', paymentTerms: '30 days' } });

  const [a, b] = await Promise.all([quote(1000), quote(900)]);
  const statuses = [a.status, b.status].sort().join('+');
  const rows = sql(`SELECT count(*) FROM proc.quotations WHERE rfq_id='${id}' AND vendor_id='${vendorId}'`);
  const loser = [a, b].find(x => x.status >= 400);
  check(rows === '1' && [a, b].filter(x => x.status < 300).length === 1,
    `round ${i}: exactly one bid stored`, `${statuses}, rows=${rows}, loser says: ${String(loser?.data?.message ?? '').slice(0, 90)}`);
  check(!loser || loser.status === 409 || loser.status === 400, `round ${i}: loser gets 409/400, not 500`, String(loser?.status));
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exitCode = fails ? 1 : 0;
