// E2E — partial quantity: a bidder may offer part of an item (50 of 100) or skip one.
// Only on a sealed direct tender; an auction needs the full quantity.
//
//   node scripts/e2e_tender_partial.mjs
//
// Each run creates two real suppliers (vendors cannot be deleted by design).

import { applyVendor } from './lib/onboard.mjs';
import './lib/not-on-server.mjs';
import { spawnSync } from 'node:child_process';

const API = process.env.API_BASE || 'http://127.0.0.1:33001';
const CONTAINER = process.env.PG_CONTAINER || 'procurement-portal-db';

let pass = 0, fail = 0;
const check = (c, l, d = '') => { if (c) { pass++; console.log(`  PASS  ${l}`); } else { fail++; console.log(`  FAIL  ${l}\n        ${String(typeof d === 'string' ? d : JSON.stringify(d)).slice(0, 400)}`); } };
const sql = (q) => {
  const r = spawnSync('docker', ['exec', CONTAINER, 'psql', '-U', 'proc', '-d', 'procurementDB', '-X', '-A', '-t', '-c', q], { encoding: 'utf8' });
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
const requester = await login('requester@pakboxes.pk');

async function supplier(tag) {
  const email = `${tag.toLowerCase()}p${run}@example.test`;
  const sub = await applyVendor(API, { method: 'POST', body: { legalName: `${tag} Partial ${run}`, ntn: `${run}-${tag.length}${tag.charCodeAt(1)}9`, contactName: tag, contactEmail: email, categories: 'IT_HARDWARE' } });
  const app = (await api('/vendors/applications', { token: procurement })).data.applications.find(a => a.reference === sub.data.reference);
  const ap = await api(`/vendors/applications/${app.id}/approve`, { method: 'POST', token: procurement, body: {} });
  const pw = `${tag}Pw${run}`;
  await api('/auth/set-password', { method: 'POST', body: { token: ap.data.passwordLink.url.split('/').pop(), password: pw } });
  const vendorId = sql(`SELECT id FROM core.vendors WHERE legal_name = '${tag} Partial ${run}'`);
  return { name: `${tag} Partial ${run}`, vendorId, token: await login(email, pw) };
}


const deadline = new Date(Date.now() + 2 * 86400e3).toISOString();
const items = [
  { description: 'Laptop', quantity: 100, uom: 'EA', category: 'IT_HARDWARE' },
  { description: 'Mouse', quantity: 40, uom: 'EA', category: 'IT_HARDWARE' },
  { description: 'Bag', quantity: 10, uom: 'EA', category: 'IT_HARDWARE' },
];
const terms = { leadTime: '10 days', warranty: '12 months', paymentTerms: '30 days' };

const c = await api('/tenders', { method: 'POST', token: procurement, body: { title: `Partial qty ${run}`, deadlineAt: deadline, items } });
check(c.status === 201, 'procurement creates a 3-item sealed tender', c.data);
const id = c.data.id;
const A = await supplier('Alpha');
const B = await supplier('Bravo');

async function form(S, rfqId) {
  const j = await api(`/supplier/tenders/${rfqId}/join`, { method: 'POST', token: S.token });
  const f = await api(`/supplier/rfq/${j.data.invitationId}`, { token: S.token });
  return { inv: j.data.invitationId, lines: f.data.lines };
}
const quote = (S, inv, lines, totalAmount) =>
  api(`/supplier/rfq/${inv}/quote`, { method: 'POST', token: S.token, body: { lines, totalAmount, ...terms } });

console.log('== sealed direct tender ==');
const pub = await api(`/public/tenders/${id}`);
check(pub.data.partialQty === true, 'tender says partial quantity is allowed');
const fa = await form(A, id);
const [l1, l2, l3] = fa.lines.map(l => l.lineNo);
let r = await quote(A, fa.inv, [{ lineNo: l1, unitPrice: 1000, qty: 150 }, { lineNo: l2, unitPrice: 10 }, { lineNo: l3, unitPrice: 50 }], 150000 + 400 + 500);
check(r.status === 400 && /at most 100/.test(JSON.stringify(r.data)), 'offering more than asked is refused', r.data);
r = await quote(A, fa.inv, [{ lineNo: l1, unitPrice: 1000, qty: -1 }, { lineNo: l2, unitPrice: 10 }, { lineNo: l3, unitPrice: 50 }], 0);
check(r.status === 400, 'negative quantity is refused', r.data);
r = await quote(A, fa.inv, [{ lineNo: l1, unitPrice: null, qty: 0 }, { lineNo: l2, unitPrice: null, qty: 0 }, { lineNo: l3, unitPrice: null, qty: 0 }], 0);
check(r.status === 400, 'skipping every item is refused', r.data);
// 50 laptops x 1000 + 40 mice x 10 + no bags = 50,400
r = await quote(A, fa.inv, [{ lineNo: l1, unitPrice: 1000, qty: 50 }, { lineNo: l2, unitPrice: 10 }, { lineNo: l3, unitPrice: null, qty: 0 }], 50400);
check(r.status < 300, 'Alpha bids 50 of 100 laptops, all mice, no bags', r.data);
check(sql(`SELECT q.total_amount::numeric(18,2)::text FROM proc.quotations q WHERE q.rfq_id='${id}' AND q.vendor_id='${A.vendorId}' ORDER BY version DESC LIMIT 1`) === '50400.00', 'total uses the offered quantity (50,400)');
check(sql(`SELECT string_agg(rfq_line_no || ':' || coalesce(offered_qty::numeric(18,0)::text,'full') || ':' || declined, ',' ORDER BY rfq_line_no) FROM proc.quotation_lines ql JOIN proc.quotations q ON q.id=ql.quotation_id WHERE q.rfq_id='${id}' AND q.vendor_id='${A.vendorId}'`) === `${l1}:50:false,${l2}:full:false,${l3}:full:true`, 'stored: 50 offered, full, skipped');

const mine = await api(`/supplier/tenders/${id}`, { token: A.token });
const ml = mine.data.myBid?.lines ?? [];
check(ml.find(l => l.lineNo === l1)?.offeredQty === 50 && ml.find(l => l.lineNo === l3)?.declined === true, 'supplier sees own bid: 50 laptops, bags not bid', ml);

const fb = await form(B, id);
r = await quote(B, fb.inv, fb.lines.map(l => ({ lineNo: l.lineNo, unitPrice: 900 })), 900 * 150);
check(r.status < 300, 'Bravo bids full quantity without sending qty', r.data);

let d = await api(`/tenders/${id}`, { token: procurement });
check(d.data.bids.every(b => (b.lines ?? []).length === 0), 'sealed: procurement gets no line prices');
sql(`UPDATE proc.rfq SET created_at=now()-interval '4 days', issued_at=now()-interval '4 days', initial_deadline_at=now()-interval '1 minute', deadline_at=now()-interval '1 minute' WHERE id='${id}'`);
d = await api(`/tenders/${id}`, { token: procurement });
const ba = d.data.bids.find(b => b.vendorName === A.name);
check(ba?.lines?.find(l => l.lineNo === l1)?.offeredQty === 50 && ba.total === 50400, 'after the deadline procurement sees 50 of 100 and the total', ba);

console.log('\n== auction: full quantity only ==');
const t2 = await api('/tenders', { method: 'POST', token: procurement, body: { title: `Partial auction ${run}`, deadlineAt: deadline, items, biddingMode: 'auction', auction: { windowMinutes: 10, extendByMinutes: 10, maxExtensions: 2 } } });
check(t2.status === 201, 'auction tender created', t2.data);
check((await api(`/public/tenders/${t2.data.id}`)).data.partialQty === false, 'auction says no partial quantity');
const fa2 = await form(A, t2.data.id);
r = await quote(A, fa2.inv, fa2.lines.map((l, i) => ({ lineNo: l.lineNo, unitPrice: 100, ...(i === 0 ? { qty: 50 } : {}) })), 100 * 100);
check(r.status === 400 && /full quantity/.test(JSON.stringify(r.data)), 'partial bid on an auction is refused', r.data);
r = await quote(A, fa2.inv, fa2.lines.map(l => ({ lineNo: l.lineNo, unitPrice: 100, qty: l.qty })), 100 * 150);
check(r.status < 300, 'full quantity sent explicitly is accepted', r.data);
sql(`UPDATE proc.rfq SET state='Cancelled' WHERE id='${t2.data.id}'`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
