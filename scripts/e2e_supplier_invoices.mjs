// E2E — supplier invoices (F2): a supplier uploads invoices against a PO number;
// staff with view_invoices see them all.
//
//   node scripts/e2e_supplier_invoices.mjs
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
async function api(path, { method = 'GET', token, body, headers = {}, raw } = {}) {
  const r = await fetch(API + path, {
    method,
    headers: { ...(raw ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: raw ?? (body ? JSON.stringify(body) : undefined),
  });
  const buf = Buffer.from(await r.arrayBuffer());
  const t = buf.toString('utf8'); let d; try { d = t ? JSON.parse(t) : null; } catch { d = t; }
  return { status: r.status, data: d, buf, type: r.headers.get('content-type') };
}
const login = async (e, p = 'demo') => (await api('/auth/login', { method: 'POST', body: { email: e, password: p } })).data?.token;

const run = Date.now() % 1e7;
const procurement = await login('procurement@pakboxes.pk');

async function supplier(tag) {
  const email = `${tag.toLowerCase()}i${run}@example.test`;
  const sub = await applyVendor(API, { method: 'POST', body: { legalName: `${tag} Invoices ${run}`, ntn: `${run}-${tag.length}${tag.charCodeAt(1)}7`, contactName: tag, contactEmail: email, categories: 'IT_HARDWARE' } });
  const app = (await api('/vendors/applications', { token: procurement })).data.applications.find(a => a.reference === sub.data.reference);
  const ap = await api(`/vendors/applications/${app.id}/approve`, { method: 'POST', token: procurement, body: {} });
  const pw = `${tag}Pw${run}`;
  await api('/auth/set-password', { method: 'POST', body: { token: ap.data.passwordLink.url.split('/').pop(), password: pw } });
  return { name: `${tag} Invoices ${run}`, token: await login(email, pw) };
}

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const po1 = `PO-${String(run).padStart(9, '0')}`;
const po2 = `PO-${String(run + 1).padStart(9, '0')}`;

const PO_PDF = Buffer.from('%PDF-1.4\n% purchase order\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
// Body = the invoice PDF then the PO PDF (mandatory since migration 088); x-invoice-bytes splits them.
const upload = (token, { po = po1, no, amount = '1500.50', file = PDF, name = 'invoice.pdf', type = 'application/pdf',
                         poFile = PO_PDF, poName = 'po.pdf', replace } = {}) =>
  api(replace ? `/supplier/invoices/${replace}` : '/supplier/invoices', {
    method: replace ? 'PUT' : 'POST', token, raw: poFile ? Buffer.concat([file, poFile]) : file,
    headers: { 'content-type': type, 'x-file-name': encodeURIComponent(name), 'x-po-number': po, 'x-invoice-number': no, 'x-invoice-amount': amount,
               ...(poFile ? { 'x-invoice-bytes': String(file.length), 'x-po-file-name': encodeURIComponent(poName) } : {}) },
  });

const a = await supplier('Alpha');
const b = await supplier('Bravo');

console.log('== validation ==');
for (const bad of ['PO-12345', 'PO-0001555630', 'po_000155563', '000155563', 'PO-00015556A']) {
  const r = await upload(a.token, { po: bad, no: `INV-${run}-x` });
  check(r.status === 400, `bad PO "${bad}" is refused (400)`, r.data);
}
check((await upload(a.token, { no: '' })).status === 400, 'empty invoice number is refused');
check((await upload(a.token, { no: '<script>' })).status === 400, 'invoice number with odd characters is refused');
for (const amt of ['0', '-5', 'abc', '12.345', '']) {
  check((await upload(a.token, { no: `INV-${run}-amt`, amount: amt })).status === 400, `amount "${amt}" is refused`);
}
check((await upload(a.token, { no: `INV-${run}-png`, file: PNG, name: 'x.png', type: 'image/png' })).status === 400, 'a PNG is refused (PDF only)');
const fake = await upload(a.token, { no: `INV-${run}-fake`, file: PNG, name: 'fake.pdf' });
check(fake.status === 400 && /PDF/.test(fake.data?.message ?? ''), 'a non-PDF renamed to .pdf is refused (content check)', fake.data);
const noPo = await upload(a.token, { no: `INV-${run}-nopo`, poFile: null });
check(noPo.status === 400 && /purchase order/i.test(noPo.data?.message ?? ''), 'an invoice without the PO PDF is refused', noPo.data);
const pngPo = await upload(a.token, { no: `INV-${run}-pngpo`, poFile: PNG, poName: 'po.pdf' });
check(pngPo.status === 400 && /purchase order/i.test(pngPo.data?.message ?? ''), 'a PO file that is not a PDF is refused', pngPo.data);
check((await upload(a.token, { no: `INV-${run}-popng`, poName: 'po.png' })).status === 400, 'a PO file not named .pdf is refused');
check(sql(`SELECT count(*) FROM proc.supplier_invoices WHERE invoice_number LIKE 'INV-${run}-%'`) === '0', 'no invoice row is left behind by a refused upload');

console.log('== upload ==');
const i1 = await upload(a.token, { no: `INV-${run}-1` });
check(i1.status === 201 && i1.data.id && i1.data.duplicateAmountWarning === null, 'first invoice is accepted, no warning', i1.data);
const i2 = await upload(a.token, { no: `INV-${run}-2`, amount: '700' });
check(i2.status === 201 && i2.data.duplicateAmountWarning === null, 'same PO, another invoice, different amount: accepted', i2.data);
const i3 = await upload(a.token, { no: `INV-${run}-3`, amount: '1,500.50' });
check(i3.status === 201 && /same amount/.test(i3.data.duplicateAmountWarning ?? ''), 'same PO + same amount: accepted WITH a warning', i3.data);
const i4 = await upload(a.token, { po: po2, no: `INV-${run}-4` });
check(i4.status === 201 && i4.data.duplicateAmountWarning === null, 'same amount on another PO: no warning', i4.data);
const dup = await upload(a.token, { po: po2, no: `INV-${run}-1` });
check(dup.status === 409, 'the same invoice number again is refused (409)', dup.data);
check((await upload(a.token, { no: ` inv-${run}-1 ` })).status === 409, 'same invoice number in other case / spaces is refused');
check(sql(`SELECT count(*) FROM proc.supplier_invoices WHERE invoice_number ILIKE 'INV-${run}-1'`) === '1', 'only one row for that invoice number');

const mine = await api('/supplier/invoices', { token: a.token });
check(mine.status === 200 && mine.data.invoices.length === 4, 'supplier sees its 4 invoices', mine.data);
check(mine.data.invoices.every(x => x.hasPdf && x.fileName), 'each has its PDF');
check(mine.data.invoices.every(x => x.hasPoPdf && x.poFileName === 'po.pdf'), 'each has its PO PDF too');
const popdf = await api(`/supplier/invoices/${i1.data.id}/pdf?which=po`, { token: a.token });
check(popdf.status === 200 && popdf.buf.equals(PO_PDF), 'supplier opens the PO PDF (the right bytes)');
check((await api(`/supplier/invoices/${i1.data.id}/pdf`, { token: a.token })).buf.equals(PDF), 'the invoice PDF is the invoice bytes');
const pdf = await api(`/supplier/invoices/${i1.data.id}/pdf`, { token: a.token });
check(pdf.status === 200 && pdf.type === 'application/pdf' && pdf.buf.subarray(0, 5).toString() === '%PDF-', 'supplier opens its own PDF');

console.log('== isolation ==');
check((await api('/supplier/invoices', { token: b.token })).data.invoices.length === 0, 'another supplier sees none of them');
check((await api(`/supplier/invoices/${i1.data.id}/pdf`, { token: b.token })).status === 404, "another supplier cannot open the PDF");
const bSame = await upload(b.token, { no: `INV-${run}-1` });
check(bSame.status === 201 && bSame.data.duplicateAmountWarning === null, 'another supplier may use the same invoice number (unique per supplier)', bSame.data);
check((await api('/supplier/invoices', { token: procurement })).status === 403, 'staff cannot use the supplier endpoint');

console.log('== view_invoices ==');
for (const [who, email] of [['procurement', 'procurement@pakboxes.pk'], ['finance', 'finance@pakboxes.pk'], ['cfo', 'cfo@pakboxes.pk'], ['audit', 'audit@pakboxes.pk'], ['admin', 'admin@pakboxes.pk']]) {
  const t = await login(email);
  const r = await api(`/invoices?q=${encodeURIComponent(a.name)}`, { token: t });
  check(r.status === 200 && r.data.invoices.length === 4 && r.data.invoices[0].supplier === a.name, `${who} sees all of the supplier's invoices`, r.data);
}
for (const [who, email] of [['requester', 'requester@pakboxes.pk'], ['hod', 'hod.finance@pakboxes.pk'], ['cs', 'cs@pakboxes.pk']]) {
  const t = await login(email);
  check((await api('/invoices', { token: t })).status === 403, `${who} cannot (no view_invoices)`);
  check((await api(`/invoices/${i1.data.id}/pdf`, { token: t })).status === 403, `${who} cannot open a PDF`);
}
check((await api('/invoices', { token: a.token })).status === 403, 'a supplier cannot list all invoices');
const fin = await login('finance@pakboxes.pk');
const fpdf = await api(`/invoices/${i3.data.id}/pdf`, { token: fin });
check(fpdf.status === 200 && fpdf.buf.subarray(0, 5).toString() === '%PDF-', 'finance opens a supplier PDF');
check((await api(`/invoices/${i3.data.id}/pdf?which=po`, { token: fin })).buf?.equals(PO_PDF), 'finance opens the PO PDF');
const same = await upload(a.token, { po: po2, no: `INV-${run}-samename`, amount: '77', poName: 'invoice.pdf' });
check(same.status === 201, 'both files named invoice.pdf: accepted', same.data);
check(sql(`SELECT a.name || '|' || p.name FROM proc.supplier_invoices i JOIN core.attachment_registry a ON a.id=i.attachment_id JOIN core.attachment_registry p ON p.id=i.po_attachment_id WHERE i.id='${same.data.id}'`) === 'invoice.pdf|PO_invoice.pdf', 'same names kept apart (PO_ prefix), neither replaced');
check((await api(`/invoices?q=${po2}`, { token: fin })).data.invoices.length >= 1, 'search by PO number works');
check(sql(`SELECT count(*) FROM audit.audit_log WHERE entity='proc.supplier_invoices' AND action='create' AND after->>'invoice_number' LIKE 'INV-${run}-%'`) === '6', 'every upload is audited');

console.log('== accept / reject (user request 2026-12-15) ==');
const st = (id) => sql(`SELECT status || '|' || coalesce(review_note, '') FROM proc.supplier_invoices WHERE id='${id}'`);
check(st(i1.data.id) === 'Submitted|', 'a new invoice is Submitted (under review)', st(i1.data.id));
check((await api('/supplier/invoices', { token: a.token })).data.invoices.every(x => x.status === 'Submitted'), 'the supplier sees the status');
const aud = await login('audit@pakboxes.pk');
check((await api(`/invoices/${i1.data.id}/accept`, { method: 'POST', token: aud, body: {} })).status === 403, 'audit can view but not accept');
check((await api(`/invoices/${i1.data.id}/accept`, { method: 'POST', token: a.token, body: {} })).status === 403, 'a supplier cannot accept its own invoice');
const noNote = await api(`/invoices/${i2.data.id}/reject`, { method: 'POST', token: fin, body: { note: '  ' } });
check(noNote.status === 400 && /note/i.test(noNote.data?.message ?? ''), 'reject without a note is refused', noNote.data);
const acc = await api(`/invoices/${i1.data.id}/accept`, { method: 'POST', token: fin, body: {} });
check(acc.status === 201 && st(i1.data.id) === 'Accepted|', 'finance accepts (note optional)', [acc.status, st(i1.data.id)]);
check((await api(`/invoices/${i1.data.id}/reject`, { method: 'POST', token: procurement, body: { note: 'x' } })).status === 409, 'a decided invoice cannot be decided again');
const NOTE = 'Amount does not match the PO. Please correct it.';
const rej = await api(`/invoices/${i2.data.id}/reject`, { method: 'POST', token: procurement, body: { note: NOTE } });
check(rej.status === 201 && st(i2.data.id) === `Rejected|${NOTE}`, 'procurement rejects with a note', [rej.status, st(i2.data.id)]);
const seen = (await api('/supplier/invoices', { token: a.token })).data.invoices.find(x => x.id === i2.data.id);
check(seen?.status === 'Rejected' && seen?.reviewNote === NOTE && seen?.reviewedAt, 'the supplier sees Rejected and the note', seen);
check((await api('/invoices', { token: fin })).data.invoices.find(x => x.id === i2.data.id)?.status === 'Rejected', 'staff list shows the status');
check(sql(`SELECT count(*) FROM audit.audit_log WHERE entity='proc.supplier_invoices' AND entity_id='${i2.data.id}' AND action='reject' AND reason='${NOTE}'`) === '1', 'the rejection is audited with its note');

console.log('== upload a rejected invoice again ==');
check((await upload(a.token, { replace: i1.data.id, no: `INV-${run}-1` })).status === 409, 'an accepted invoice cannot be replaced');
check((await upload(a.token, { replace: i3.data.id, no: `INV-${run}-3` })).status === 409, 'an invoice under review cannot be replaced');
check((await upload(b.token, { replace: i2.data.id, no: `INV-${run}-2` })).status === 404, "another supplier cannot replace it");
check((await upload(a.token, { replace: i2.data.id, no: `INV-${run}-3` })).status === 409, "it cannot take another invoice's number");
check((await upload(a.token, { replace: i2.data.id, no: `INV-${run}-2`, poFile: null })).status === 400, 'both PDFs are needed again');
const NEW_PDF = Buffer.from('%PDF-1.4\n% corrected invoice\n%%EOF\n');
const fix = await upload(a.token, { replace: i2.data.id, no: `INV-${run}-2b`, amount: '750', file: NEW_PDF, name: 'invoice-fixed.pdf' });
check(fix.status === 200 && fix.data.status === 'Submitted', 'the supplier uploads it again with fixes', fix.data);
const after = (await api('/supplier/invoices', { token: a.token })).data.invoices.find(x => x.id === i2.data.id);
check(after?.status === 'Submitted' && after?.reviewNote === null && after?.invoiceNumber === `INV-${run}-2b` && after?.amount === '750.00',
  'back under review, new number and amount, old note cleared', after);
check((await api(`/supplier/invoices/${i2.data.id}/pdf`, { token: a.token })).buf.equals(NEW_PDF), 'the new invoice PDF is served');
check(sql(`SELECT count(*) FROM audit.audit_log WHERE entity='proc.supplier_invoices' AND entity_id='${i2.data.id}' AND action='update' AND before->>'status'='Rejected'`) === '1', 'the re-upload is audited');
check((await upload(a.token, { replace: i2.data.id, no: `INV-${run}-2c` })).status === 409, 'once re-uploaded it cannot be replaced again until rejected');
const acc2 = await api(`/invoices/${i2.data.id}/accept`, { method: 'POST', token: fin, body: { note: 'OK now' } });
check(acc2.status === 201 && st(i2.data.id) === 'Accepted|OK now', 'the fixed invoice can then be accepted', st(i2.data.id));

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'}  pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
