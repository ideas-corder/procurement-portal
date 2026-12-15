// Live auction, step 2 probe: the polled live view (no names, lowest, my own total – never a rank).
//   node scripts/e2e_tender_auction_live.mjs     (API on :33001)
import { applyVendor } from './lib/onboard.mjs';
import './lib/not-on-server.mjs';
import { spawnSync } from 'node:child_process';

const API = process.env.API || 'http://127.0.0.1:33001';
const sql = (q) => { const r = spawnSync('docker', ['exec', '-i', 'procurement-portal-db', 'psql', '-U', 'proc', '-d', 'procurementDB', '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'], { input: q, encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
async function api(path, { method = 'GET', token, body } = {}) {
  const r = await fetch(API + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let d; try { d = t ? JSON.parse(t) : null; } catch { d = t; }
  return { status: r.status, data: d, text: t };
}
const login = async (e, p = 'demo') => (await api('/auth/login', { method: 'POST', body: { email: e, password: p } })).data?.token;
let fails = 0;
const check = (ok, name, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  - ' + info : ''}`); if (!ok) fails++; };
const run = Date.now() % 1e7;
const proc = await login('procurement@pakboxes.pk');
const requester = await login('requester@pakboxes.pk');

async function supplier(tag, cat = 'IT_HARDWARE') {
  const email = `${tag.toLowerCase()}live${run}@example.test`;
  const sub = await applyVendor(API, { method: 'POST', body: { legalName: `${tag} Live ${run}`, ntn: `${run}-${tag.charCodeAt(0)}5`, contactName: tag, contactEmail: email, categories: cat } });
  const app = (await api('/vendors/applications', { token: proc })).data.applications.find(a => a.reference === sub.data.reference);
  const ap = await api(`/vendors/applications/${app.id}/approve`, { method: 'POST', token: proc, body: {} });
  await api('/auth/set-password', { method: 'POST', body: { token: ap.data.passwordLink.url.split('/').pop(), password: `${tag}Pw${run}x` } });
  return { name: `${tag} Live ${run}`, token: await login(email, `${tag}Pw${run}x`) };
}
const deadline = new Date(Date.now() + 2 * 86400e3).toISOString();
const items = [{ description: 'Monitor', quantity: 5, uom: 'EA', category: 'IT_HARDWARE' }];
const t = await api('/tenders', { method: 'POST', token: proc, body: { title: `Live view probe ${run}`, deadlineAt: deadline, items, biddingMode: 'auction', auction: { windowMinutes: 5, extendByMinutes: 5, maxExtensions: 3 } } });
const id = t.data.id;
const A = await supplier('Alpha'), B = await supplier('Bravo'), C = await supplier('Charlie', 'OFFICE_SUPPLIES');
async function bid(S, total) {
  const j = await api(`/supplier/tenders/${id}/join`, { method: 'POST', token: S.token });
  const f = await api(`/supplier/rfq/${j.data.invitationId}`, { token: S.token });
  return api(`/supplier/rfq/${j.data.invitationId}/quote`, { method: 'POST', token: S.token, body: { lines: [{ lineNo: f.data.lines[0].lineNo, unitPrice: total / 5 }], totalAmount: total, leadTime: '10 days', warranty: '1 yr', paymentTerms: '30 days' } });
}

const before = await api(`/supplier/tenders/${id}/live`, { token: A.token });
check(before.status === 200 && before.data.bidders === 0 && before.data.lowestTotal === null && before.data.me === null, 'before any bid: 0 bidders, no lowest, no bid of mine');
await bid(A, 100000); await bid(B, 95000);
const la = await api(`/supplier/tenders/${id}/live`, { token: A.token });
const lb = await api(`/supplier/tenders/${id}/live`, { token: B.token });
check(la.data.lowestTotal === null && la.data.me?.total === 100000, 'Alpha sees only its own 100,000 – never the lowest bid (decision 2026-12-11)', JSON.stringify(la.data));
check(lb.data.lowestTotal === null && lb.data.me?.total === 95000 && !la.text.includes('95000') && !lb.text.includes('100000'), "no bidder's live view carries the other bidder's price");
check(!('rank' in (la.data.me ?? {})) && !('rank' in (lb.data.me ?? {})), 'no rank is ever sent to a bidder (decision 2026-12-11)');
check(la.data.bidders === 2 && la.data.biddingMode === 'auction', 'bidders 2, auction mode');
check(la.data.originalDeadlineAt === null && la.data.auction && Object.keys(la.data.auction).join() === 'minDecrementPct',
  'supplier live view says nothing about extensions', JSON.stringify(la.data.auction));
check(typeof la.data.serverNow === 'string' && Math.abs(new Date(la.data.serverNow) - Date.now()) < 120000, 'carries the server time', la.data.serverNow);
for (const [who, r] of [['Alpha', la], ['Bravo', lb]]) check(![A.name, B.name].some(n => r.text.includes(n)), `${who}'s live view names no supplier`);
await bid(A, 90000);
const la2 = await api(`/supplier/tenders/${id}/live`, { token: A.token });
check(la2.data.me?.total === 90000 && la2.data.lowestTotal === null, 'after Alpha lowers to 90,000 it sees its own 90,000 only');

const m = await api(`/tenders/${id}/live`, { token: proc });
check(m.status === 200 && m.data.lowestTotal === 90000 && m.data.bidders === 2 && Array.isArray(m.data.extensions) && !('me' in m.data), 'procurement: lowest, bidders, extensions list, no "me"');
check(m.data.auction?.maxExtensions === 3 && m.data.auction?.windowMinutes === 5, 'procurement live view keeps the extension rules');
check(![A.name, B.name].some(n => m.text.includes(n)), "procurement's live view names no supplier while live");
check((await api(`/tenders/${id}/live`, { token: requester })).status === 403, 'requester cannot read the procurement live view (403)');
check((await api(`/supplier/tenders/${id}/live`, { token: C.token })).status === 404, 'a supplier outside the category gets 404');

const s = await api('/tenders', { method: 'POST', token: proc, body: { title: `Sealed live probe ${run}`, deadlineAt: deadline, items } });
const sj = await api(`/supplier/tenders/${s.data.id}/join`, { method: 'POST', token: A.token });
const sf = await api(`/supplier/rfq/${sj.data.invitationId}`, { token: A.token });
await api(`/supplier/rfq/${sj.data.invitationId}/quote`, { method: 'POST', token: A.token, body: { lines: [{ lineNo: sf.data.lines[0].lineNo, unitPrice: 1000 }], totalAmount: 5000, leadTime: '10 days', warranty: '1 yr', paymentTerms: '30 days' } });
const sl = await api(`/tenders/${s.data.id}/live`, { token: proc });
check(sl.data.biddingMode === 'sealed' && sl.data.lowestTotal === null && sl.data.bidders === 1, 'sealed tender: live view shows the count but no price');

const t0 = Date.now(); for (let i = 0; i < 10; i++) await api(`/supplier/tenders/${id}/live`, { token: A.token });
const avg = (Date.now() - t0) / 10;
check(avg < 800, 'fast enough to poll every 5 s', `${Math.round(avg)} ms per call`);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exitCode = fails ? 1 : 0;
