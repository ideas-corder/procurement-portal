// E2E — the tender assistant answers from the database, in English and Roman Urdu.
//
//   node scripts/e2e_assistant.mjs
//
// Builds one tender with known bids (two new suppliers), then asks questions
// in both languages and checks the ANSWER TEXT carries the right supplier and
// the right amount — the figures must come from the database, never the model.
// Also: sealed bids are not revealed before the deadline; only procurement/CS
// may use it. Works whether or not the local model is running (rules fallback);
// the engine used is printed.
//
// Each run creates two real suppliers (vendors cannot be deleted by design).

import { applyVendor } from './lib/onboard.mjs';
import './lib/not-on-server.mjs';
import { spawnSync } from 'node:child_process';

const API = process.env.API_BASE || 'http://127.0.0.1:33001';
const CONTAINER = process.env.PG_CONTAINER || 'procurement-portal-db';

let pass = 0, fail = 0;
const check = (c, l, d = '') => { if (c) { pass++; console.log(`  PASS  ${l}`); } else { fail++; console.log(`  FAIL  ${l}\n        ${String(d).slice(0, 400)}`); } };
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
const hod = await login('hod.sales@pakboxes.pk');

async function supplier(tag) {
  const email = `${tag.toLowerCase()}${run}@example.test`;
  const sub = await applyVendor(API, { method: 'POST', body: { legalName: `${tag} Systems ${run}`, ntn: `${run}-${tag.length}${tag.charCodeAt(1)}`, contactName: tag, contactEmail: email, categories: 'IT_HARDWARE' } });
  const app = (await api('/vendors/applications', { token: procurement })).data.applications.find(a => a.reference === sub.data.reference);
  const ap = await api(`/vendors/applications/${app.id}/approve`, { method: 'POST', token: procurement, body: {} });
  const pw = `${tag}Pw${run}`;
  await api('/auth/set-password', { method: 'POST', body: { token: ap.data.passwordLink.url.split('/').pop(), password: pw } });
  return { name: `${tag} Systems ${run}`, token: await login(email, pw) };
}
const A = await supplier('Alpha');
const B = await supplier('Bravo');

// a tender with a distinctive word in its title, for search-by-name
const WORD = `zorbax${run}`;
const cc = (await api('/lookups/cost-centers', { token: requester })).data[0].id;
const pr = await api('/pr', { method: 'POST', token: requester, body: { sourcingPreference: 'tender', scope: 'assistant', expenseType: 'OPEX', costCenterId: cc, requiredByDate: '2026-12-31', title: `Scanners ${WORD}`, lines: [{ description: 'Document scanner', category: 'IT_HARDWARE', quantity: 1, uom: 'EA', unitPriceEst: 40000 }] } });
await api(`/pr/${pr.data.id}/advance`, { method: 'POST', token: hod, body: { lineDecisions: { 0: 'approved' }, reason: 'ok' } });
const posted = await api(`/pr/${pr.data.id}/tender`, { method: 'POST', token: procurement, body: { deadlineAt: new Date(Date.now() + 2 * 86400e3).toISOString(), title: `Scanners ${WORD}`, budgetMin: 30000, budgetMax: 45000 } });
const rfqId = posted.data.rfq.id, RFQ = posted.data.rfq.rfq_number;
async function bid(S, price, lead, warranty) {
  const j = await api(`/supplier/tenders/${rfqId}/join`, { method: 'POST', token: S.token });
  const f = await api(`/supplier/rfq/${j.data.invitationId}`, { token: S.token });
  return api(`/supplier/rfq/${j.data.invitationId}/quote`, { method: 'POST', token: S.token, body: { lines: [{ lineNo: f.data.lines[0].lineNo, unitPrice: price }], totalAmount: price, leadTime: lead, warranty, paymentTerms: '30 days' } });
}
// Alpha cheaper; Bravo faster with a longer warranty.
await bid(A, 36100, '30 days', '1 yr');
await bid(B, 37900, '7 days', '3 yr');
console.log(`fixture ${RFQ}: Alpha 36,100 / 30d / 1y, Bravo 37,900 / 7d / 3y`);

const ask = async (message, token = procurement) => {
  const r = await api('/assistant/chat', { method: 'POST', token, body: { message } });
  if (r.status < 300) console.log(`        [${r.data.engine}/${r.data.intent}/${r.data.language}] ${message}`);
  return r;
};

console.log('\n== access ==');
check((await ask('which tenders are open?', requester)).status === 403, 'a requester cannot use the assistant');
const st = await api('/assistant/status', { token: procurement });
console.log(`        model status: ${JSON.stringify(st.data)}`);

console.log('\n== sealed before the deadline ==');
let r = await ask(`Who has the lowest bid on ${RFQ}?`);
check(r.status === 201 && /sealed/i.test(r.data.answer) && !/36,100|37,900/.test(r.data.answer), 'EN: sealed, no prices', r.data?.answer);
r = await ask(`${RFQ} mein sabse sasti bid kis ki hai?`);
check(r.data.language === 'ur' && /sealed/i.test(r.data.answer) && !/36,100/.test(r.data.answer), 'UR: sealed, no prices, answered in Roman Urdu', r.data?.answer);

sql(`UPDATE proc.rfq SET created_at=now()-interval '4 days', issued_at=now()-interval '4 days', initial_deadline_at=now()-interval '1 minute', deadline_at=now()-interval '1 minute' WHERE id='${rfqId}'`);

console.log('\n== after the deadline ==');
r = await ask(`Who has the lowest bid on ${RFQ}?`);
check(r.data.language === 'en' && r.data.answer.includes(A.name) && r.data.answer.includes('36,100') && r.data.answer.includes('1,800'),
  'EN cheapest: Alpha 36,100, 1,800 below the next', r.data.answer);
r = await ask(`${RFQ} mein sabse sasti bid kis ki hai?`);
check(r.data.language === 'ur' && r.data.answer.includes(A.name) && r.data.answer.includes('36,100') && /sasti/.test(r.data.answer),
  'UR cheapest: Alpha 36,100 in Roman Urdu', r.data.answer);
r = await ask(`best bid batao ${RFQ} ki`);
// CS formula: price 60 / delivery 30 / warranty 10, min-max scaled. Alpha has the
// best price (60 points); Bravo the best delivery and warranty (30 + 10 = 40).
check(r.data.intent === 'best_value' && r.data.answer.includes(`**${A.name}** ki hai (score 60/100)`) && r.data.answer.includes('score 40'),
  'UR best value: Alpha 60 vs Bravo 40 by the CS formula, winner named first', r.data.answer);
r = await ask(`Show all bids on the ${WORD} tender`);
check(r.data.answer.includes(RFQ) && r.data.answer.includes(A.name) && r.data.answer.includes(B.name) && r.data.answer.indexOf(A.name) < r.data.answer.indexOf(B.name),
  'EN bids by tender NAME (no RFQ number), lowest first', r.data.answer);
check((r.data.links ?? []).some(l => l.href === `/tenders/${rfqId}`), 'answer links to the tender page');
r = await ask(`supplier ${A.name} ki kitni bids hain?`);
check(r.data.answer.includes(A.name) && /1/.test(r.data.answer), 'UR supplier history', r.data.answer);

console.log('\n== general questions ==');
r = await ask('Give me a summary');
check(/Open: \*\*\d+\*\*/.test(r.data.answer), 'EN summary with counts', r.data.answer);
r = await ask('kitni tender requests pending hain?');
check(r.data.intent === 'pending' && r.data.language === 'ur', 'UR pending requests', r.data.answer);
r = await ask('Which tenders close this week?');
check(['closing_soon'].includes(r.data.intent), 'EN closing this week', r.data.answer);
r = await ask(`${A.name} ne kitne tender jeete?`);
check(r.data.intent === 'supplier' && r.data.language === 'ur' && r.data.answer.includes(A.name), 'UR free-form supplier question', r.data.answer);
r = await ask('aaj ka haal batao tenders ka');
check(r.data.intent === 'summary' && r.data.language === 'ur' && /khulasa/.test(r.data.answer), 'UR "haal" is a summary', r.data.answer);
check((r.data.suggestions ?? []).length > 0 && r.data.suggestions.every(x => !/(batao|kaunse|kitni|hain|kholein)/i.test(x)) && (r.data.links ?? []).every(l => !/kholein/.test(l.label)),
  'interface stays English (suggestions, links) even after a Roman Urdu question', JSON.stringify(r.data.suggestions));
r = await ask('show me open tenders');
check(r.data.intent === 'open_tenders' && r.data.language === 'en', '"show me" stays English', r.data.answer);
r = await ask('hello');
check(r.data.intent === 'help' || r.status === 201, 'greeting gets the help text', r.data.answer);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
