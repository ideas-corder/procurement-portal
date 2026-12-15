// Live auction, step 1 probe: settings, lower-bid rule, auto-extend (max N), closing.
//   node scripts/e2e_tender_auction.mjs     (API on :33001)
// Creates two suppliers and two tenders (test data, like the e2e scripts).
import { applyVendor } from './lib/onboard.mjs';
import './lib/not-on-server.mjs';
import { spawnSync } from 'node:child_process';

const API = process.env.API || 'http://127.0.0.1:33001';
const sql = (q) => { const r = spawnSync('docker', ['exec', '-i', 'procurement-portal-db', 'psql', '-U', 'proc', '-d', 'procurementDB', '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'], { input: q, encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
async function api(path, { method = 'GET', token, body } = {}) {
  const r = await fetch(API + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let d; try { d = t ? JSON.parse(t) : null; } catch { d = t; }
  return { status: r.status, data: d };
}
const login = async (e, p = 'demo') => (await api('/auth/login', { method: 'POST', body: { email: e, password: p } })).data?.token;
let fails = 0;
const check = (ok, name, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  - ' + info : ''}`); if (!ok) fails++; };
const run = Date.now() % 1e7;
const proc = await login('procurement@pakboxes.pk');

async function supplier(tag) {
  const email = `${tag.toLowerCase()}auc${run}@example.test`;
  const sub = await applyVendor(API, { method: 'POST', body: { legalName: `${tag} Auction ${run}`, ntn: `${run}-${tag.charCodeAt(0)}4`, contactName: tag, contactEmail: email, categories: 'IT_HARDWARE' } });
  const app = (await api('/vendors/applications', { token: proc })).data.applications.find(a => a.reference === sub.data.reference);
  const ap = await api(`/vendors/applications/${app.id}/approve`, { method: 'POST', token: proc, body: {} });
  await api('/auth/set-password', { method: 'POST', body: { token: ap.data.passwordLink.url.split('/').pop(), password: `${tag}Pw${run}x` } });
  return { name: `${tag} Auction ${run}`, token: await login(email, `${tag}Pw${run}x`) };
}
const deadline = new Date(Date.now() + 2 * 86400e3).toISOString();
const items = [{ description: 'Laptop', quantity: 10, uom: 'EA', category: 'IT_HARDWARE' }];

// ── settings ──
check((await api('/tenders', { method: 'POST', token: proc, body: { title: `Bad auction ${run}`, deadlineAt: deadline, items, biddingMode: 'auction', auction: { windowMinutes: 0, extendByMinutes: 10, maxExtensions: 2 } } })).status === 400, 'bad auction settings refused');
const t = await api('/tenders', { method: 'POST', token: proc, body: { title: `Auction probe ${run}`, deadlineAt: deadline, items, biddingMode: 'auction', auction: { windowMinutes: 10, extendByMinutes: 10, maxExtensions: 2, minDecrementPct: 1 } } });
check(t.status === 201, 'auction tender created', `${t.status}`);
const id = t.data.id;
const pub = (await api(`/public/tenders/${id}`)).data;
// Bidders and the public must not learn that the deadline can move (decision 2026-12-11).
check(pub.biddingMode === 'auction' && pub.auction?.minDecrementPct === 1
  && ['windowMinutes', 'extendByMinutes', 'maxExtensions', 'extensionsUsed', 'originalDeadlineAt'].every(k => !(k in pub.auction)),
  'public detail says "auction" + min drop, nothing about extensions', JSON.stringify(pub.auction));

const A = await supplier('Alpha'), B = await supplier('Bravo');
async function bid(S, total) {
  const j = await api(`/supplier/tenders/${id}/join`, { method: 'POST', token: S.token });
  const f = await api(`/supplier/rfq/${j.data.invitationId}`, { token: S.token });
  return api(`/supplier/rfq/${j.data.invitationId}/quote`, { method: 'POST', token: S.token,
    body: { lines: [{ lineNo: f.data.lines[0].lineNo, unitPrice: total / 10 }], totalAmount: total, leadTime: '10 days', warranty: '1 yr', paymentTerms: '30 days' } });
}
const state = () => sql(`SELECT auction_extend_count || '|' || round(extract(epoch from deadline_at - now())/60) FROM proc.rfq WHERE id='${id}'`).split('|').map(Number);

// ── the lower-bid rule (deadline far away: no extension) ──
check((await bid(A, 100000)).status === 201, 'Alpha first bid 100,000');
const higher = await bid(A, 105000);
check(higher.status === 400 && /lower than your current bid/.test(higher.data.message), 'a higher bid is refused', higher.data.message);
const tooSmall = await bid(A, 99500);
check(tooSmall.status === 400 && /at least 1% lower/.test(tooSmall.data.message), 'a drop under the 1% minimum is refused', tooSmall.data.message);
check((await bid(A, 98000)).status === 201, 'Alpha lowers to 98,000 (bids again – allowed in an auction)');
check((await bid(B, 97000)).status === 201, 'Bravo first bid 97,000');
check(state()[0] === 0, 'no extension while the deadline is far away');
check(sql(`SELECT count(*) FROM proc.quotations WHERE rfq_id='${id}' AND state='Submitted'`) === '2', 'one live bid per supplier (older versions superseded)');

// ── auto-extend: put the deadline 3 minutes away (inside the 10-minute window) ──
const near = () => sql(`UPDATE proc.rfq SET created_at=now()-interval '2 days', issued_at=now()-interval '2 days', deadline_at=now()+interval '3 minutes' WHERE id='${id}'`);
near();
const e1 = await bid(A, 96000);
let [n, mins] = state();
check(e1.status === 201 && n === 1 && mins >= 12 && mins <= 13, 'bid 3 min before the deadline extends it by 10 min (1/2)', `count ${n}, ${mins} min left`);
check(e1.data.auction && Object.keys(e1.data.auction).join() === 'deadlineAt', 'the bidder is told only the new deadline, not that it was extended', JSON.stringify(e1.data.auction));
near();
const e2 = await bid(B, 95000);
[n, mins] = state();
check(e2.status === 201 && n === 2, 'second late bid extends again (2/2)', `count ${n}, ${mins} min left`);
near();
const e3 = await bid(A, 94000);
[n, mins] = state();
check(e3.status === 201 && n === 2 && mins <= 3, 'third late bid is accepted but no more extension (max reached)', `count ${n}, ${mins} min left`);
const sdx = (await api(`/supplier/tenders/${id}`, { token: A.token })).data;
check(sdx.tender.auction && !('extensionsUsed' in sdx.tender.auction) && !('maxExtensions' in sdx.tender.auction), 'supplier tender page payload carries no extension info');
const staff = (await api(`/tenders/${id}`, { token: proc })).data;
check(staff.tender.auction?.extensionsUsed === 2 && staff.tender.auction?.maxExtensions === 2, 'procurement still sees extensions 2 of 2');
check(sql(`SELECT count(*) FROM proc.rfq_extensions WHERE rfq_id='${id}'`) === '2', '2 extensions recorded');
check(sql(`SELECT count(*) FROM audit.audit_log WHERE entity_id='${id}' AND reason LIKE 'live auction: bid in the last minutes%'`) === '2', '2 extensions in the audit log');

// ── supplier view and closing ──
const sd = (await api(`/supplier/tenders/${id}`, { token: A.token })).data;
check(sd.canBid === true && sd.myBid?.total === 94000, 'supplier can still bid (lower) while open', `canBid ${sd.canBid}, my ${sd.myBid?.total}`);
sql(`UPDATE proc.rfq SET deadline_at=now()-interval '1 second' WHERE id='${id}'`);
const late = await bid(B, 90000);
check(late.status === 400 && /closed/i.test(late.data.message), 'a bid after the deadline is refused', late.data.message);

// ── sealed tenders unchanged: one bid, final ──
const s = await api('/tenders', { method: 'POST', token: proc, body: { title: `Sealed check ${run}`, deadlineAt: deadline, items } });
const sealedPub = (await api(`/public/tenders/${s.data.id}`)).data;
check(sealedPub.biddingMode === 'sealed' && sealedPub.auction === null, 'a tender is sealed by default');
const j = await api(`/supplier/tenders/${s.data.id}/join`, { method: 'POST', token: A.token });
const f = await api(`/supplier/rfq/${j.data.invitationId}`, { token: A.token });
const sb = (total) => api(`/supplier/rfq/${j.data.invitationId}/quote`, { method: 'POST', token: A.token, body: { lines: [{ lineNo: f.data.lines[0].lineNo, unitPrice: total / 10 }], totalAmount: total, leadTime: '10 days', warranty: '1 yr', paymentTerms: '30 days' } });
check((await sb(50000)).status === 201, 'sealed: first bid accepted');
check((await sb(40000)).status === 409, 'sealed: second bid refused (one bid, final)');

// ── two bids from one supplier at the same time (audit 2026-12-11) ──
// A slower, HIGHER bid must never replace a newer, lower one.
{
  const r = await api('/tenders', { method: 'POST', token: proc, body: { title: `Race check ${run}`, deadlineAt: deadline, items,
    biddingMode: 'auction', auction: { windowMinutes: 10, extendByMinutes: 10, maxExtensions: 2 } } });
  const rj = await api(`/supplier/tenders/${r.data.id}/join`, { method: 'POST', token: B.token });
  const rf = await api(`/supplier/rfq/${rj.data.invitationId}`, { token: B.token });
  const rb = (total) => api(`/supplier/rfq/${rj.data.invitationId}/quote`, { method: 'POST', token: B.token,
    body: { lines: [{ lineNo: rf.data.lines[0].lineNo, unitPrice: total / 10 }], totalAmount: total, leadTime: '10 days', warranty: '1 yr', paymentTerms: '30 days' } });
  check((await rb(100000)).status === 201, 'race: first bid');
  let base = 100000, bad = [];
  for (const gap of [100, 300, 500, 700]) {
    const low = base - 10000, high = base - 5000;
    const pa = rb(low);
    await new Promise(res => setTimeout(res, gap));
    const [a, b] = await Promise.all([pa, rb(high)]);
    const live = Number(sql(`SELECT total_amount FROM proc.quotations WHERE rfq_id='${r.data.id}' AND state='Submitted'`));
    const lowest = Math.min(base, ...(a.status === 201 ? [low] : []), ...(b.status === 201 ? [high] : []));
    if (live !== lowest) bad.push(`gap ${gap}: live ${live}, lowest accepted ${lowest} (A ${a.status}, B ${b.status})`);
    base = live;
  }
  check(bad.length === 0, 'race: the live bid is always the lowest accepted one', bad.join('; '));
  check(sql(`SELECT count(*) FROM proc.quotations WHERE rfq_id='${r.data.id}' AND state='Submitted'`) === '1', 'race: exactly one live bid');
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exitCode = fails ? 1 : 0;
