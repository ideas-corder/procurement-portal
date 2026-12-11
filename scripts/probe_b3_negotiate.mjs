// Audit B3 probe: offline negotiation is refused on tenders, needs a live quote,
// validates lines before writing, and keeps every line with quantity-correct totals.
//   node scripts/probe_b3_negotiate.mjs     (API on :33001)
//
// Writes ONE new quotation version on the newest "Quote versioning fixture" RFQ
// (an e2e fixture), like the e2e scripts do.
import './lib/not-on-server.mjs';
import { spawnSync } from 'node:child_process';

const API = process.env.API || 'http://localhost:33001';
const sql = (q) => { const r = spawnSync('docker', ['exec', 'procurement-portal-db', 'psql', '-U', 'proc', '-d', 'procurementDB', '-X', '-A', '-t', '-c', q], { encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
const post = async (path, token, body) => { const r = await fetch(API + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) }); return { status: r.status, data: await r.json().catch(() => ({})) }; };
const login = async (e) => (await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: e, password: 'demo' }) })).json()).token;
let fails = 0;
const check = (ok, name, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  - ' + info : ''}`); if (!ok) fails++; };

const proc = await login('procurement@pakboxes.pk');
const requester = await login('requester@pakboxes.pk');
const N = (rfq, v) => ({ vendorId: v, justification: 'audit B3 probe', source: 'phone' });

// The fixture RFQ and its vendor's live quote.
const [rfqId, vendorId] = sql(`SELECT rf.id || '|' || q.vendor_id FROM proc.rfq rf JOIN proc.purchase_requisitions pr ON pr.id = rf.pr_id
  JOIN proc.quotations q ON q.rfq_id = rf.id AND q.state = 'Submitted'
  WHERE rf.sourcing_mode = 'invited' AND rf.state = 'Open' AND pr.status = 'IN_PROCUREMENT_REVIEW' AND pr.title = 'Quote versioning fixture'
    AND (SELECT count(*) FROM proc.quotation_lines ql WHERE ql.quotation_id = q.id) >= 2
  ORDER BY rf.created_at DESC LIMIT 1`).split('|');
const versions = () => sql(`SELECT count(*) FROM proc.quotations WHERE rfq_id='${rfqId}' AND vendor_id='${vendorId}'`);
const [liveId, liveV, liveTotal] = sql(`SELECT id || '|' || version || '|' || total_amount FROM proc.quotations WHERE rfq_id='${rfqId}' AND vendor_id='${vendorId}' AND state='Submitted'`).split('|');
const liveLines = sql(`SELECT ql.rfq_line_no || ':' || ql.unit_price || ':' || ql.total_price || ':' || rl.quantity FROM proc.quotation_lines ql
  JOIN proc.rfq_lines rl ON rl.rfq_id = ql.rfq_id AND rl.line_no = ql.rfq_line_no WHERE ql.quotation_id='${liveId}' ORDER BY 1`).split('\n')
  .map(s => { const [no, unit, tot, qty] = s.split(':').map(Number); return { no, unit, tot, qty }; });
console.log(`RFQ ${rfqId}, vendor ${vendorId}, live V${liveV} total ${liveTotal}, lines ${JSON.stringify(liveLines)}\n`);

// a. an open tender (a sealed probe tender with a bid)
const [tenderId, tenderVendor] = sql(`SELECT q.rfq_id || '|' || q.vendor_id FROM proc.quotations q JOIN proc.rfq rf ON rf.id = q.rfq_id
  WHERE rf.sourcing_mode='open_tender' AND rf.state='Open' AND q.state='Submitted' ORDER BY rf.created_at DESC LIMIT 1`).split('|');
const a = await post(`/rfq/${tenderId}/negotiate`, proc, { ...N(), vendorId: tenderVendor, lines: [{ lineNo: 1, unitPrice: 1 }] });
check(a.status === 400 && /open tender/i.test(a.data.message), 'open tender -> 400', `${a.status} ${String(a.data.message).slice(0, 80)}`);

// b. a requester
check((await post(`/rfq/${rfqId}/negotiate`, requester, { ...N(), vendorId, lines: [{ lineNo: liveLines[0].no, unitPrice: 1 }] })).status === 403, 'requester -> 403');

// c. a vendor with no quote on this RFQ
const other = sql(`SELECT id FROM core.vendors v WHERE NOT EXISTS (SELECT 1 FROM proc.quotations q WHERE q.rfq_id='${rfqId}' AND q.vendor_id=v.id) LIMIT 1`);
const c = await post(`/rfq/${rfqId}/negotiate`, proc, { ...N(), vendorId: other, lines: [{ lineNo: liveLines[0].no, unitPrice: 1 }] });
check(c.status === 400 && /no live quotation/i.test(c.data.message), 'vendor without a quote -> 400', `${c.status} ${c.data.message}`);

// d. bad input writes nothing
const before = versions();
for (const lines of [[{ lineNo: 99, unitPrice: 1 }], [{ lineNo: liveLines[0].no, unitPrice: -1 }], [{ lineNo: liveLines[0].no, unitPrice: 1 }, { lineNo: liveLines[0].no, unitPrice: 2 }]]) {
  const r = await post(`/rfq/${rfqId}/negotiate`, proc, { ...N(), vendorId, lines });
  check(r.status === 400, `bad lines ${JSON.stringify(lines)} -> 400`, `${r.status} ${r.data.message}`);
}
check(versions() === before, 'nothing was written by the refused calls', `${before} -> ${versions()}`);

// e. the real thing: negotiate the first line down 10%
const first = liveLines[0];
const newUnit = Math.round(first.unit * 0.9 * 100) / 100;
const e = await post(`/rfq/${rfqId}/negotiate`, proc, { ...N(), vendorId, lines: [{ lineNo: first.no, unitPrice: newUnit }] });
check(e.status === 201, 'valid negotiation -> 201', `${e.status} ${JSON.stringify(e.data).slice(0, 120)}`);
const states = sql(`SELECT string_agg('V' || version || '=' || state, ',' ORDER BY version) FROM proc.quotations WHERE rfq_id='${rfqId}' AND vendor_id='${vendorId}'`);
check(states.endsWith(`V${Number(liveV)}=Superseded,V${e.data.version}=Submitted`), 'old version superseded, new one live', states);
const newLines = sql(`SELECT rfq_line_no || ':' || unit_price || ':' || total_price FROM proc.quotation_lines WHERE quotation_id='${e.data.quotation_id}' ORDER BY 1`).split('\n')
  .map(s => { const [no, unit, tot] = s.split(':').map(Number); return { no, unit, tot }; });
check(newLines.length === liveLines.length, 'every line carried into the new version', `${liveLines.length} -> ${newLines.length}`);
const n1 = newLines.find(l => l.no === first.no);
check(n1.unit === newUnit && n1.tot === Math.round(newUnit * first.qty * 100) / 100, 'negotiated line total = unit x quantity', JSON.stringify(n1));
check(liveLines.slice(1).every(l => { const n = newLines.find(x => x.no === l.no); return n && n.unit === l.unit && n.tot === l.tot; }), 'the other lines are unchanged');
const newTotal = Number(sql(`SELECT total_amount FROM proc.quotations WHERE id='${e.data.quotation_id}'`));
const expected = Math.round((Number(liveTotal) - first.tot + newUnit * first.qty) * 100) / 100;
check(newTotal === expected, 'header total moved by exactly the change', `${liveTotal} -> ${newTotal} (expected ${expected})`);
check(JSON.stringify(e.data.rate_before) === JSON.stringify({ [first.no]: String(first.unit.toFixed(2)) }) || Number(Object.values(e.data.rate_before)[0]) === first.unit, 'trail records the negotiated line only', JSON.stringify(e.data.rate_before) + ' -> ' + JSON.stringify(e.data.rate_after));

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exitCode = fails ? 1 : 0;
