// Browser check for supplier invoices (F2).
//
//   node scripts/verify_supplier_invoices_ui.mjs [screenshot-dir]
//
// A new supplier opens My invoices -> the form refuses a bad PO, a non-PDF and
// an empty form -> uploads an invoice -> a second invoice on the same PO with
// the same amount shows a warning and is still uploaded -> a used invoice
// number is refused -> finance sees both on Supplier invoices and opens a PDF
// -> a requester has no invoices screen.
//
// Each run creates one real supplier (vendors cannot be deleted by design).
// Needs the `playwright` package; PW_CHROMIUM may point at a chrome.exe.
import './lib/not-on-server.mjs';
import { chromium } from 'playwright';
import { tmpdir } from 'node:os';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const API = process.env.API_BASE || 'http://127.0.0.1:33001';
const WEB = process.env.WEB_BASE || 'http://127.0.0.1:33002';
const SHOTS = process.argv[2] || tmpdir();
const EXE = process.env.PW_CHROMIUM || undefined;

let pass = 0, fail = 0;
const check = (c, l, d = '') => { if (c) { pass++; console.log(`  PASS  ${l}`); } else { fail++; console.log(`  FAIL  ${l}  ${String(d).slice(0, 300)}`); } };
async function call(path, { method = 'GET', token, body } = {}) {
  const r = await fetch(API + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let d; try { d = t ? JSON.parse(t) : null; } catch { d = t; }
  return { status: r.status, data: d };
}
const session = async (email, password = 'demo') => (await call('/auth/login', { method: 'POST', body: { email, password } })).data;

const run = Date.now() % 1e7;
const VENDOR = `Invoice UI ${run}`;
const PO = `PO-${String(run).padStart(9, '0')}`;

const proc = await session('procurement@pakboxes.pk');
const vEmail = `invui${run}@example.test`;
const sub = await call('/onboarding/applications', { method: 'POST', body: {
  legalName: VENDOR, ntn: `${run}-66`, contactName: 'UI', contactEmail: vEmail, categories: 'IT_HARDWARE' } });
const app = (await call('/vendors/applications', { token: proc.token })).data.applications.find(a => a.reference === sub.data.reference);
const ap = await call(`/vendors/applications/${app.id}/approve`, { method: 'POST', token: proc.token, body: {} });
const vPw = `InvUi${run}`;
await call('/auth/set-password', { method: 'POST', body: { token: ap.data.passwordLink.url.split('/').pop(), password: vPw } });

const pdf1 = join(tmpdir(), `inv1-${run}.pdf`);
const pdf2 = join(tmpdir(), `inv2-${run}.pdf`);
const txt = join(tmpdir(), `inv-${run}.txt`);
writeFileSync(pdf1, `%PDF-1.4 invoice one ${run}\n%%EOF\n`);
writeFileSync(pdf2, `%PDF-1.4 invoice two ${run}\n%%EOF\n`);
writeFileSync(txt, 'not a pdf');

const browser = await chromium.launch(EXE ? { executablePath: EXE } : {});
const errors = [];
async function as(email, password = 'demo') {
  const s = await session(email, password);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 }, acceptDownloads: true });
  if (s) await ctx.addInitScript((x) => localStorage.setItem('pk_session', JSON.stringify(x)), s);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => { if (!/Abort fetching component/.test(e.message)) errors.push(`${email}: ${e.message}`); });
  return p;
}
const navLabels = async (p) => (await p.locator('.sidebar a, .sidebar .nav-item').allTextContents()).join(' | ');

console.log('\n== supplier: My invoices ==');
const vp = await as(vEmail, vPw);
await vp.goto(`${WEB}/supplier/invoices`, { waitUntil: 'networkidle' });
await vp.waitForSelector('[data-inv-form]', { timeout: 30000 });
check((await navLabels(vp)).includes('My invoices'), 'supplier sidebar has My invoices');
await vp.waitForSelector('[data-inv-empty]', { timeout: 15000 });
check(true, 'empty list shows "No invoices yet"');

await vp.click('[data-inv-submit]');
check(await vp.locator('[data-inv-err]').count() === 4, 'empty form: 4 field errors, nothing sent');

await vp.fill('[data-inv-po]', 'PO-12345');
await vp.fill('[data-inv-no]', `INV-${run}-1`);
await vp.fill('[data-inv-amount]', '25,000');
await vp.setInputFiles('[data-inv-file]', txt);
await vp.click('[data-inv-submit]');
check((await vp.textContent('[data-inv-err="po"]'))?.includes('PO-000155563'), 'bad PO shows the format');
check((await vp.textContent('[data-inv-err="file"]'))?.includes('PDF only'), 'a text file: PDF only');

await vp.fill('[data-inv-po]', PO.toLowerCase());
await vp.setInputFiles('[data-inv-file]', pdf1);
await vp.click('[data-inv-submit]');
await vp.waitForSelector('[data-inv-ok]', { timeout: 20000 });
check((await vp.textContent('[data-inv-ok]')).includes(`INV-${run}-1`), 'first invoice uploaded (lower-case PO accepted as upper case)');
await vp.waitForSelector(`[data-inv-row="INV-${run}-1"]`, { timeout: 15000 });
check((await vp.textContent(`[data-inv-row="INV-${run}-1"]`)).includes(PO), 'it is listed with its PO');
check((await vp.inputValue('[data-inv-po]')) === '', 'the form is cleared');

// Same PO + same amount: warning, still uploads.
await vp.fill('[data-inv-po]', PO);
await vp.fill('[data-inv-no]', `INV-${run}-2`);
await vp.fill('[data-inv-amount]', '25000');
await vp.setInputFiles('[data-inv-file]', pdf2);
await vp.waitForSelector('[data-inv-warn]', { timeout: 5000 });
check((await vp.textContent('[data-inv-warn]')).includes(`INV-${run}-1`), 'same PO + same amount: a warning before upload');
await vp.screenshot({ path: `${SHOTS}/inv1-warning.png`, fullPage: true });
await vp.click('[data-inv-submit]');
await vp.waitForSelector(`[data-inv-row="INV-${run}-2"]`, { timeout: 20000 });
check(true, 'the warning does not block: second invoice uploaded');
check(await vp.locator('[data-inv-server-warn]').count() === 1, 'the upload result repeats the warning');

// Used invoice number.
await vp.fill('[data-inv-po]', PO);
await vp.fill('[data-inv-no]', `inv-${run}-1`);
await vp.fill('[data-inv-amount]', '10');
await vp.setInputFiles('[data-inv-file]', pdf2);
await vp.click('[data-inv-submit]');
check((await vp.textContent('[data-inv-err="no"]'))?.includes('already used'), 'a used invoice number is refused');
check(await vp.locator('[data-inv-list] tbody tr').count() === 2, 'still 2 invoices');
await vp.screenshot({ path: `${SHOTS}/inv2-supplier.png`, fullPage: true });

const dl = vp.waitForEvent('download', { timeout: 15000 });
await vp.locator(`[data-inv-row="INV-${run}-1"] [data-inv-pdf]`).click();
check((await dl).suggestedFilename().endsWith('.pdf'), 'supplier downloads its PDF');

console.log('\n== finance: Supplier invoices ==');
const fp = await as('finance@pakboxes.pk');
await fp.goto(`${WEB}/invoices`, { waitUntil: 'networkidle' });
check((await navLabels(fp)).includes('Supplier invoices'), 'finance sidebar has Supplier invoices');
await fp.fill('[data-inv-search]', VENDOR);
await fp.waitForSelector(`[data-inv-row="INV-${run}-2"]`, { timeout: 20000 });
const two = await fp.waitForFunction(() => document.querySelectorAll('[data-inv-list] tbody tr').length === 2, null, { timeout: 15000 }).then(() => true, () => false);
check(two, 'search by supplier: finance sees both invoices of the supplier');
check((await fp.textContent('[data-inv-list]')).includes(VENDOR), 'with the supplier name');
const dl2 = fp.waitForEvent('download', { timeout: 15000 });
await fp.locator(`[data-inv-row="INV-${run}-2"] [data-inv-pdf]`).click();
check((await dl2).suggestedFilename().endsWith('.pdf'), 'finance downloads the PDF');
await fp.screenshot({ path: `${SHOTS}/inv3-finance.png`, fullPage: true });

console.log('\n== no permission ==');
const rq = await as('requester@pakboxes.pk');
await rq.goto(`${WEB}/dashboard`, { waitUntil: 'networkidle' }).catch(() => {});
check(!/invoices/i.test(await navLabels(rq)), 'requester has no invoices screen');
await rq.goto(`${WEB}/invoices`, { waitUntil: 'networkidle' });
await rq.waitForTimeout(1500);
check(await rq.locator('[data-inv-list]').count() === 0, 'requester opening /invoices sees no invoices');

check(errors.length === 0, 'no page errors', errors.join(' | '));
await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
