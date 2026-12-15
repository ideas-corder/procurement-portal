// Browser check for the 2026-12-15 changes:
//   1. public onboarding form: phone / email checks, categories with search,
//      tick boxes and "Other" (+ name field), documents (1 to 10)
//   2. vendor applications: read-only category chips (no dropdown), documents
//      viewer, and the Copy link button working without navigator.clipboard
//      (plain HTTP)
//   3. staff invoices: accept / reject with a note
//   4. supplier: the decision on its dashboard, and fixing a rejected invoice
//
//   node scripts/verify_onboarding_invoice_review_ui.mjs [screenshot-dir]
import { applyVendor, TINY_PDF } from './lib/onboard.mjs';
import './lib/not-on-server.mjs';
import { chromium } from 'playwright';
import { tmpdir } from 'node:os';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const API = process.env.API_BASE || 'http://127.0.0.1:33001';
const WEB = process.env.WEB_BASE || 'http://localhost:33002';
const ONB = process.env.ONB_BASE || 'http://localhost:33004';
const SHOTS = process.argv[2] || tmpdir();
const EXE = process.env.PW_CHROMIUM || undefined;

let pass = 0, fail = 0;
const check = (c, l, d = '') => { if (c) { pass++; console.log(`  PASS  ${l}`); } else { fail++; console.log(`  FAIL  ${l}  ${typeof d === 'string' ? d : JSON.stringify(d)}`); } };
async function call(path, { method = 'GET', token, body, raw, headers = {} } = {}) {
  const r = await fetch(API + path, {
    method,
    headers: { ...(raw ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: raw ?? (body ? JSON.stringify(body) : undefined),
  });
  const t = await r.text(); let d; try { d = t ? JSON.parse(t) : null; } catch { d = t; }
  return { status: r.status, data: d };
}
const session = async (email, password = 'demo') => (await call('/auth/login', { method: 'POST', body: { email, password } })).data;

const run = Date.now() % 1e7;
const dir = join(tmpdir(), `onb-ui-${run}`);
mkdirSync(dir, { recursive: true });
const f1 = join(dir, 'registration.pdf'); writeFileSync(f1, TINY_PDF);
const f2 = join(dir, 'ntn-certificate.pdf'); writeFileSync(f2, Buffer.from('%PDF-1.4\n% ntn\n%%EOF\n'));

const browser = await chromium.launch(EXE ? { executablePath: EXE } : {});
const errors = [];
const watch = (p) => {
  p.on('pageerror', (e) => { if (!/Abort fetching component for route/.test(e.message)) errors.push(e.message); });
  p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|Abort fetching component for route/.test(m.text())) errors.push(m.text()); });
};

// ── 1. the public form ─────────────────────────────────────────────────────
console.log('== 1. onboarding form ==');
const NAME = `Sheet Form Co ${run}`;
const EMAIL = `sheet${run}@example.test`;
const pub = await (await browser.newContext({ viewport: { width: 1280, height: 1000 } })).newPage(); watch(pub);
await pub.goto(ONB, { waitUntil: 'networkidle' });
await pub.waitForSelector('[data-onb-form]', { timeout: 30000 });
await pub.click('[data-onb-submit]');
const errs = await pub.locator('.xl-err').allTextContents();
check(errs.length === 6, 'empty submit: 6 field errors', errs);
await pub.screenshot({ path: `${SHOTS}/o1-errors.png`, fullPage: true });

await pub.fill('[data-onb="legalName"]', NAME);
await pub.fill('[data-onb="ntn"]', `${run}-77`);
await pub.fill('[data-onb="contactEmail"]', 'not-an-email');
await pub.locator('[data-onb="contactPhone"]').pressSequentially('03a40-2093');
check(await pub.inputValue('[data-onb="contactPhone"]') === '03402093', 'phone keeps digits only', await pub.inputValue('[data-onb="contactPhone"]'));
await pub.waitForFunction(() => [...document.querySelectorAll('.xl-err')].some((e) => /11 digits/.test(e.textContent)), null, { timeout: 5000 }).catch(() => {});
check((await pub.locator('.xl-err').allTextContents()).some((t) => /11 digits/.test(t)), 'short phone shows the 11-digit message', await pub.locator('.xl-err').allTextContents());
check((await pub.locator('.xl-err').allTextContents()).some((t) => /valid email/.test(t)), 'bad email shows a message');
await pub.locator('[data-onb="contactPhone"]').pressSequentially('8831234');
check(await pub.inputValue('[data-onb="contactPhone"]') === '03402093883', 'phone stops at 11 digits', await pub.inputValue('[data-onb="contactPhone"]'));
await pub.fill('[data-onb="contactEmail"]', EMAIL);

await pub.click('[data-onb="categories"]');
await pub.waitForSelector('[data-onb-cat-pop]');
const listStyle = await pub.$eval('[data-onb-cat-list]', (e) => getComputedStyle(e).overflowY);
check(listStyle === 'auto', 'category list scrolls', listStyle);
const allCats = await pub.locator('[data-onb-cat]').count();
await pub.fill('[data-onb-cat-search]', 'hard');
const filtered = await pub.locator('[data-onb-cat]').count();
check(filtered < allCats && await pub.locator('[data-onb-cat="IT_HARDWARE"]').count() === 1, 'search narrows the list', `${allCats} -> ${filtered}`);
await pub.click('[data-onb-cat="IT_HARDWARE"] input');
await pub.fill('[data-onb-cat-search]', 'facil');
await pub.click('[data-onb-cat="FACILITIES"] input');
await pub.fill('[data-onb-cat-search]', '');
await pub.click('[data-onb-cat="OTHER"] input');
await pub.screenshot({ path: `${SHOTS}/o2-categories.png`, fullPage: true });
await pub.click('h1');
const boxText = await pub.textContent('[data-onb="categories"]');
check(['IT hardware', 'Facilities / FM', 'Other'].every((c) => boxText.includes(c)), 'chosen categories shown in the box', boxText);
await pub.locator('[data-onb="otherCategory"]').pressSequentially('Solar 2 & Panels!');
check(await pub.inputValue('[data-onb="otherCategory"]') === 'Solar   Panels', 'Other name drops digits and symbols', await pub.inputValue('[data-onb="otherCategory"]'));
await pub.fill('[data-onb="otherCategory"]', 'Solar panels');
check(await pub.getAttribute('[data-onb="otherCategory"]', 'maxlength') === '50', 'Other name max 50');

await pub.setInputFiles('[data-onb-docs]', [f1, f2]);
check(await pub.locator('[data-onb-doc]').count() === 2, 'two documents listed');
await pub.click('[data-onb-doc-remove="1"]');
check(await pub.locator('[data-onb-doc]').count() === 1, 'a document can be removed');
await pub.setInputFiles('[data-onb-docs]', [f2]);
check(await pub.locator('[data-onb-doc]').count() === 2, 'and added again');
check(await pub.locator('.xl-err').count() === 0, 'no errors left', await pub.locator('.xl-err').allTextContents());
await pub.screenshot({ path: `${SHOTS}/o3-filled.png`, fullPage: true });
await pub.click('[data-onb-submit]');
await pub.waitForSelector('[data-testid="reference"]', { timeout: 30000 });
const REF = (await pub.textContent('[data-testid="reference"]')).trim();
check(/^ONB-\d{4}-\d{5}$/.test(REF), 'submitted, reference shown', REF);

// ── 2. procurement: chips, documents, copy link ────────────────────────────
console.log('== 2. vendor applications ==');
const procS = await session('procurement@pakboxes.pk');
const sctx = await browser.newContext({ viewport: { width: 1500, height: 950 } });
await sctx.addInitScript((s) => {
  try { localStorage.setItem('pk_session', JSON.stringify(s)); } catch { /* blob frames */ }
  // Plain HTTP has no navigator.clipboard: copy must still work.
  try { Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true }); } catch { /* */ }
}, procS);
const sp = await sctx.newPage(); watch(sp);
await sp.goto(`${WEB}/vendor-applications`, { waitUntil: 'networkidle' });
const row = sp.locator(`[data-application="${REF}"]`);
await row.waitFor({ timeout: 30000 });
const rowText = await row.textContent();
check(rowText.includes('03402093883'), 'row shows the phone');
check(await row.locator('[data-cat-chip]').count() === 3 && /Other: Solar panels/.test(rowText), 'row shows 3 category chips incl. Other: Solar panels', rowText);
await row.locator(`[data-view-docs="${REF}"]`).click();
await sp.waitForSelector('[data-docs-viewer]');
check(await sp.locator('[data-doc-row]').count() === 2, 'documents viewer lists both files');
await sp.waitForSelector('[data-pdf-frame]', { timeout: 15000 });
check(true, 'first document opens in the viewer');
await sp.screenshot({ path: `${SHOTS}/o4-docs.png` });
await sp.click('[data-docs-close]');

await sp.click(`[data-approve="${REF}"]`);
await sp.waitForSelector('[data-decision-dialog]');
check(await sp.locator('[data-decision-dialog] select').count() === 0, 'approve dialog has no category dropdown');
check(await sp.locator('[data-approve-categories] [data-cat-chip]').count() === 3, 'approve dialog shows the vendor categories as chips');
await sp.screenshot({ path: `${SHOTS}/o5-approve.png` });
await sp.click('[data-confirm-approve]');
await sp.waitForSelector('[data-approval-outcome]', { timeout: 30000 });
check(await sp.evaluate(() => navigator.clipboard === undefined), 'page has no navigator.clipboard (as on HTTP)');
await sp.click('[data-copy-link]');
check(/Copied/.test(await sp.textContent('[data-copy-link]')), 'Copy link works without navigator.clipboard', await sp.textContent('[data-copy-link]'));
await sp.screenshot({ path: `${SHOTS}/o6-copied.png` });
const link = await sp.inputValue('[data-password-link]');

// ── 3. invoices: the new supplier uploads two, finance decides ─────────────
console.log('== 3. invoice review ==');
const token = link.split('/').pop();
const PW = `Sheet${run}pw`;
await call('/auth/set-password', { method: 'POST', body: { token, password: PW } });
const vS = await session(EMAIL, PW);
const PO = `PO-${String(run).padStart(9, '0')}`;
const PO_PDF = Buffer.from('%PDF-1.4\n% po\n%%EOF\n');
const up = (no, amount) => call('/supplier/invoices', {
  method: 'POST', token: vS.token, raw: Buffer.concat([TINY_PDF, PO_PDF]),
  headers: { 'content-type': 'application/pdf', 'x-file-name': 'invoice.pdf', 'x-po-number': PO, 'x-invoice-number': no,
             'x-invoice-amount': amount, 'x-invoice-bytes': String(TINY_PDF.length), 'x-po-file-name': 'po.pdf' },
});
const NO_A = `UI-${run}-A`, NO_R = `UI-${run}-R`;
check((await up(NO_A, '1000')).status === 201 && (await up(NO_R, '2500')).status === 201, 'supplier uploaded two invoices');

const finS = await session('finance@pakboxes.pk');
const fctx = await browser.newContext({ viewport: { width: 1500, height: 950 } });
await fctx.addInitScript((s) => { try { localStorage.setItem('pk_session', JSON.stringify(s)); } catch { /* */ } }, finS);
const fp = await fctx.newPage(); watch(fp);
await fp.goto(`${WEB}/invoices`, { waitUntil: 'networkidle' });
await fp.fill('[data-inv-search]', PO);
await fp.waitForSelector(`[data-inv-accept="${NO_A}"]`, { timeout: 30000 });
check(/Under review/.test(await fp.textContent(`[data-inv-row="${NO_A}"]`)), 'new invoice shows Under review');
await fp.click(`[data-inv-accept="${NO_A}"]`);
await fp.waitForSelector('[data-inv-review]');
await fp.click('[data-inv-review-confirm]');
await fp.waitForSelector('[data-inv-review-done]', { timeout: 15000 });
await fp.waitForSelector(`[data-inv-row="${NO_A}"] [data-inv-status="Accepted"]`, { timeout: 15000 });
check(true, 'finance accepts: row shows Accepted');
await fp.click(`[data-inv-reject="${NO_R}"]`);
await fp.click('[data-inv-review-confirm]');
check(/why it is rejected/.test(await fp.textContent('[data-inv-review]')), 'reject without a note is stopped');
const NOTE = 'PO amount is 2,000 not 2,500. Please correct.';
await fp.fill('[data-inv-review-note]', NOTE);
await fp.screenshot({ path: `${SHOTS}/o7-reject.png` });
await fp.click('[data-inv-review-confirm]');
await fp.waitForSelector(`[data-inv-row="${NO_R}"] [data-inv-status="Rejected"]`, { timeout: 15000 });
check((await fp.textContent(`[data-inv-row="${NO_R}"]`)).includes(NOTE), 'rejected row shows the note');
check(await fp.locator(`[data-inv-accept="${NO_A}"]`).count() === 0, 'decided invoices have no buttons');
await fp.screenshot({ path: `${SHOTS}/o8-staff-list.png` });

// ── 4. the supplier sees it and fixes the rejected one ─────────────────────
console.log('== 4. supplier ==');
const vctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
await vctx.addInitScript((s) => { try { localStorage.setItem('pk_session', JSON.stringify(s)); } catch { /* */ } }, vS);
const vp = await vctx.newPage(); watch(vp);
await vp.goto(`${WEB}/supplier/tenders`, { waitUntil: 'networkidle' });
await vp.waitForSelector('[data-inv-updates]', { timeout: 30000 });
const upd = await vp.textContent('[data-inv-updates]');
check(upd.includes(NO_A) && upd.includes(NO_R) && upd.includes('Accepted') && upd.includes('Rejected') && upd.includes(NOTE),
  'dashboard shows both decisions and the note', upd.slice(0, 200));
const firstRow = await vp.locator('[data-inv-update]').first().getAttribute('data-inv-update');
check(firstRow === NO_R, 'the rejected one (action needed) is on top', firstRow);
await vp.screenshot({ path: `${SHOTS}/o9-dashboard.png` });

await vp.goto(`${WEB}/supplier/invoices`, { waitUntil: 'networkidle' });
await vp.waitForSelector(`[data-inv-fix="${NO_R}"]`, { timeout: 30000 });
check(await vp.locator(`[data-inv-fix="${NO_A}"]`).count() === 0, 'only the rejected invoice can be fixed');
await vp.click(`[data-inv-fix="${NO_R}"]`);
await vp.waitForSelector('[data-inv-fixing]');
check((await vp.textContent('[data-inv-fixing]')).includes(NOTE), 'fix form shows why it was rejected');
check(await vp.inputValue('[data-inv-no]') === NO_R && await vp.inputValue('[data-inv-po]') === PO, 'fix form is filled with the invoice');
await vp.fill('[data-inv-amount]', '2000');
await vp.setInputFiles('[data-inv-file]', f1);
await vp.setInputFiles('[data-inv-po-file]', f2);
await vp.screenshot({ path: `${SHOTS}/o10-fix.png`, fullPage: true });
await vp.click('[data-inv-submit]');
await vp.waitForSelector('[data-inv-ok]', { timeout: 30000 });
check(/uploaded again/.test(await vp.textContent('[data-inv-ok]')), 'uploaded again');
await vp.waitForSelector(`[data-inv-row="${NO_R}"] [data-inv-status="Submitted"]`, { timeout: 15000 });
check((await vp.textContent(`[data-inv-row="${NO_R}"]`)).includes('2,000.00'), 'row is back under review with the new amount');

// ── 5. a rejected applicant checks its status later ────────────────────────
console.log('== 5. status check ==');
const RJ_EMAIL = `rejected${run}@example.test`;
const rj = await applyVendor(API, { body: { legalName: `Rejected Co ${run}`, ntn: `${run}-RJ`, contactEmail: RJ_EMAIL, categories: ['IT_HARDWARE'] } });
const RJ_REF = rj.data?.reference;
const rjApp = (await call('/vendors/applications', { token: procS.token })).data.applications.find((a) => a.reference === RJ_REF);
const REASON = 'NTN certificate is not readable. Please upload a clear copy.';
await call(`/vendors/applications/${rjApp.id}/reject`, { method: 'POST', token: procS.token, body: { reason: REASON } });
const sp2 = await (await browser.newContext({ viewport: { width: 1280, height: 1100 } })).newPage(); watch(sp2);
await sp2.goto(ONB, { waitUntil: 'networkidle' });
await sp2.waitForSelector('[data-status-card]', { timeout: 30000 });
check(true, 'status check box is on the form page');
await sp2.fill('[data-status-ref]', RJ_REF);
await sp2.fill('[data-status-email]', 'someone.else@example.test');
await sp2.click('[data-status-check]');
await sp2.waitForSelector('[data-status-error]', { timeout: 15000 });
check(/No application matches/.test(await sp2.textContent('[data-status-error]')), 'wrong email: nothing is shown');
await sp2.fill('[data-status-ref]', RJ_REF.toLowerCase());
await sp2.fill('[data-status-email]', RJ_EMAIL);
await sp2.click('[data-status-check]');
await sp2.waitForSelector('[data-status-result]', { timeout: 15000 });
check(await sp2.getAttribute('[data-status-state]', 'data-status-state') === 'Rejected', 'status shows Rejected');
check((await sp2.textContent('[data-status-note]')).includes(REASON), 'and the reason procurement wrote');
await sp2.screenshot({ path: `${SHOTS}/o11-status.png`, fullPage: true });

check(errors.length === 0, 'no page errors', errors.slice(0, 3));
await browser.close();
console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'}  pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
