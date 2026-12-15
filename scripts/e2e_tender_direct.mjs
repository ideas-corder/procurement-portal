// E2E — the direct tender flow: procurement creates and publishes, suppliers bid,
// procurement approves one supplier after the deadline. No PR, no HOD, no CS.
//
//   node scripts/e2e_tender_direct.mjs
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
  const email = `${tag.toLowerCase()}d${run}@example.test`;
  const sub = await applyVendor(API, { method: 'POST', body: { legalName: `${tag} Direct ${run}`, ntn: `${run}-${tag.length}${tag.charCodeAt(1)}9`, contactName: tag, contactEmail: email, categories: 'IT_HARDWARE' } });
  const app = (await api('/vendors/applications', { token: procurement })).data.applications.find(a => a.reference === sub.data.reference);
  const ap = await api(`/vendors/applications/${app.id}/approve`, { method: 'POST', token: procurement, body: {} });
  const pw = `${tag}Pw${run}`;
  await api('/auth/set-password', { method: 'POST', body: { token: ap.data.passwordLink.url.split('/').pop(), password: pw } });
  const vendorId = sql(`SELECT id FROM core.vendors WHERE legal_name = '${tag} Direct ${run}'`);
  return { name: `${tag} Direct ${run}`, vendorId, token: await login(email, pw) };
}

const deadline = new Date(Date.now() + 2 * 86400e3).toISOString();
const base = { title: `Laptops direct ${run}`, notes: 'Core i5, 16 GB', deadlineAt: deadline,
  items: [{ description: 'Laptop', quantity: 5, uom: 'EA', category: 'IT_HARDWARE' }] };

console.log('== create ==');
check((await api('/tenders', { method: 'POST', token: requester, body: base })).status === 403, 'a requester cannot create a tender');
check((await api('/tenders', { method: 'POST', token: procurement, body: { ...base, deadlineAt: new Date(Date.now() + 3600e3).toISOString() } })).status === 400, 'deadline under 24h is refused');
check((await api('/tenders', { method: 'POST', token: procurement, body: { ...base, items: [] } })).status === 400, 'no items is refused');
check((await api('/tenders', { method: 'POST', token: procurement, body: { ...base, items: [{ description: 'x', quantity: 1, category: 'NOPE' }] } })).status === 400, 'unknown category is refused');
check((await api('/tenders', { method: 'POST', token: procurement, body: { ...base, budgetMin: 900, budgetMax: 100 } })).status === 400, 'min budget above max is refused');

const c = await api('/tenders', { method: 'POST', token: procurement, body: base });
check(c.status === 201 && c.data.rfqNumber, 'procurement creates a tender (no budget)', c.data);
const id = c.data.id;
check(sql(`SELECT state || '|' || coalesce(pr_id::text,'none') || '|' || coalesce(budget_max::text,'none') FROM proc.rfq WHERE id='${id}'`) === 'Open|none|none', 'it is live at once, with no PR and no budget');

const pub = await api(`/public/tenders/${id}`);
check(pub.status === 200 && pub.data.budgetMin === null && pub.data.budgetMax === null && pub.data.securityDeposit === null, 'public page: no budget when none was set');
check((await api('/public/tenders')).data.tenders.some(t => t.id === id), 'listed on the public board');

const A = await supplier('Alpha');
const B = await supplier('Bravo');
const sup = await api('/supplier/tenders', { token: A.token });
check(sup.data.openTenders.some(t => t.rfqId === id), 'a supplier in the category sees it under open tenders');

async function bid(S, price) {
  const j = await api(`/supplier/tenders/${id}/join`, { method: 'POST', token: S.token });
  const f = await api(`/supplier/rfq/${j.data.invitationId}`, { token: S.token });
  return api(`/supplier/rfq/${j.data.invitationId}/quote`, { method: 'POST', token: S.token, body: { lines: [{ lineNo: f.data.lines[0].lineNo, unitPrice: price / 5 }], totalAmount: price, leadTime: '10 days', warranty: '1 yr', paymentTerms: '30 days' } });
}
const ba = await bid(A, 500000);
check(ba.status < 300, 'Alpha bids', ba.data);
const bb = await bid(B, 480000);
check(bb.status < 300, 'Bravo bids', bb.data);

console.log('\n== before the deadline ==');
let d = await api(`/tenders/${id}`, { token: procurement });
check(d.data.tender.direct === true && d.data.tender.sealed === true && d.data.tender.canApprove === false, 'detail: direct, sealed, cannot approve yet', d.data.tender);
check(d.data.bids.length === 2 && d.data.bids.every(b => b.total === null), 'both bidders counted, prices hidden');
// Audit B6: who bid stays hidden too, until the deadline.
const sealedText = JSON.stringify(d.data.bids);
check(![A.name, B.name, A.vendorId, B.vendorId].some(x => sealedText.includes(x)) && d.data.bids.every(b => /^Bidder [0-9A-F]{4}$/.test(b.vendorName) && b.vendorCode === null && b.submittedAt === null),
  'bidder names, codes, ids and times hidden while sealed', d.data.bids);
const MAIL = { emailSubject: 'Your bid is approved', emailBody: 'Your bid has been approved. We will contact you within 48 hours.' };
check((await api(`/tenders/${id}/approve`, { method: 'POST', token: procurement, body: { vendorId: A.vendorId, ...MAIL } })).status === 409, 'approve before the deadline is refused');

sql(`UPDATE proc.rfq SET created_at=now()-interval '4 days', issued_at=now()-interval '4 days', initial_deadline_at=now()-interval '1 minute', deadline_at=now()-interval '1 minute' WHERE id='${id}'`);

console.log('\n== after the deadline ==');
d = await api(`/tenders/${id}`, { token: procurement });
check(d.data.tender.canApprove === true && d.data.bids.some(b => b.total === 480000), 'prices visible, approve allowed', d.data);
check([A.name, B.name].every(n => d.data.bids.some(b => b.vendorName === n)), 'bidder names visible after the deadline', d.data.bids);
check((await api(`/tenders/${id}/approve`, { method: 'POST', token: requester, body: { vendorId: B.vendorId, ...MAIL } })).status === 403, 'a requester cannot approve');
check((await api(`/tenders/${id}/approve`, { method: 'POST', token: procurement, body: { vendorId: B.vendorId } })).status === 400, 'approve without the email is refused');
const ap = await api(`/tenders/${id}/approve`, { method: 'POST', token: procurement, body: { vendorId: B.vendorId, ...MAIL } });
check(ap.status === 201 && ap.data.approvedVendor === B.name && ap.data.email?.status === 'sent', 'procurement approves Bravo, email recorded as sent', ap.data);
check(sql(`SELECT state || '|' || template || '|' || (sent_at IS NOT NULL) FROM core.email_outbox WHERE rfq_id='${id}' AND template='tender_approved' ORDER BY id DESC LIMIT 1`) === 'sent|tender_approved|true', 'approval email in the outbox as sent (manual, no SMTP)');
check((await api(`/tenders/${id}/approve`, { method: 'POST', token: procurement, body: { vendorId: B.vendorId, ...MAIL } })).status === 409, 'the same supplier cannot be approved twice');
check(sql(`SELECT state FROM proc.rfq WHERE id='${id}'`) === 'Awarded', 'tender is Awarded');
check(sql(`SELECT string_agg(v.legal_name || '=' || q.state, ',' ORDER BY v.legal_name) FROM proc.quotations q JOIN core.vendors v ON v.id=q.vendor_id WHERE q.rfq_id='${id}'`) === `${A.name}=Submitted,${B.name}=Awarded`, 'Bravo Awarded, Alpha still open for approval');
d = await api(`/tenders/${id}`, { token: procurement });
check(d.data.tender.status === 'Awarded' && d.data.tender.approvals?.length === 1 && d.data.tender.canApprove === true, 'detail: one approval, approving another still allowed');
const midA = (await api('/supplier/tenders', { token: A.token })).data.myBids.find(b => b.rfqId === id);
check(midA && midA.status !== 'Not selected' && midA.status !== 'Won', 'Alpha is not told "Not selected" while it can still be approved', midA);
check(sql(`SELECT count(*) FROM core.email_outbox WHERE rfq_id='${id}' AND template='tender_approved'`) === '1', 'the refused second approval left no extra email');
check(sql(`SELECT count(*) FROM proc.rfq_approvals a JOIN core.email_outbox o ON o.id = a.email_outbox_id WHERE a.rfq_id='${id}'`) === '1', 'the approval is linked to its email');
const ap2 = await api(`/tenders/${id}/approve`, { method: 'POST', token: procurement, body: { vendorId: A.vendorId, ...MAIL } });
check(ap2.status === 201, 'procurement approves Alpha too (more than one approval)', ap2.data);
d = await api(`/tenders/${id}`, { token: procurement });
check(d.data.tender.approvals?.map(a => a.vendorName).join() === `${B.name},${A.name}` && d.data.bids.every(b => b.approved), 'both bidders approved, in order');
const ov = await api('/tenders/overview', { token: procurement });
check(ov.data.tenders.find(t => t.id === id)?.awardedTo === `${B.name}, ${A.name}`, 'overview lists both approved suppliers');

const myA = (await api('/supplier/tenders', { token: A.token })).data.myBids.find(b => b.rfqId === id);
const myB = (await api('/supplier/tenders', { token: B.token })).data.myBids.find(b => b.rfqId === id);
check(myB?.status === 'Won' && myA?.status === 'Won', 'both suppliers see Won', { myA, myB });
check(Number(sql(`SELECT count(*) FROM audit.audit_log WHERE entity_id='${id}' AND action IN ('create','approve')`)) === 3, 'create + two approvals in the audit log');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
