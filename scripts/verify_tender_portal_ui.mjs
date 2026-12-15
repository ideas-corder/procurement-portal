// Browser check for the simple tender flow, every role, end to end.
//
//   node scripts/verify_tender_portal_ui.mjs [screenshot-dir]
//
// procurement creates and publishes a tender (no budget) on /tenders/new -> it
// is live on the public board with no budget shown -> a new supplier bids from
// its dashboard with a document and confirms the final bid -> procurement sees
// the bidder with the price sealed -> after the deadline procurement approves
// the supplier -> the tender shows Approved and the supplier sees Won.
//
// Each run creates one real supplier (vendors cannot be deleted by design).
// Needs the `playwright` package (like the other verify_*_ui scripts). If the
// installed browser build differs from the package's, point PW_CHROMIUM at a
// chrome.exe.
import { applyVendor } from './lib/onboard.mjs';
import './lib/not-on-server.mjs';
import { chromium } from 'playwright';
import { tmpdir } from 'node:os';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const API = process.env.API_BASE || 'http://127.0.0.1:33001';
const WEB = process.env.WEB_BASE || 'http://127.0.0.1:33002';
const CONTAINER = process.env.PG_CONTAINER || 'procurement-portal-db';
const SHOTS = process.argv[2] || tmpdir();
const EXE = process.env.PW_CHROMIUM || undefined;

let pass = 0, fail = 0;
const check = (c, l, d = '') => { if (c) { pass++; console.log(`  PASS  ${l}`); } else { fail++; console.log(`  FAIL  ${l}  ${String(d).slice(0, 300)}`); } };
const sql = (q) => {
  const r = spawnSync('docker', ['exec', CONTAINER, 'psql', '-U', 'proc', '-d', 'procurementDB', '-X', '-A', '-t', '-c', q], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim();
};
async function call(path, { method = 'GET', token, body } = {}) {
  const r = await fetch(API + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let d; try { d = t ? JSON.parse(t) : null; } catch { d = t; }
  return { status: r.status, data: d };
}
const session = async (email, password = 'demo') => (await call('/auth/login', { method: 'POST', body: { email, password } })).data;

const run = Date.now() % 1e7;
const TITLE = `Laptops for the audit team ${run}`;
const VENDOR = `UI Supplies ${run}`;

// A fresh supplier in IT hardware, through the real onboarding + approval path.
const proc = await session('procurement@pakboxes.pk');
const vEmail = `ui${run}@example.test`;
const sub = await applyVendor(API, { method: 'POST', body: {
  legalName: VENDOR, ntn: `${run}-77`, contactName: 'UI', contactEmail: vEmail, categories: 'IT_HARDWARE' } });
const app = (await call('/vendors/applications', { token: proc.token })).data.applications.find(a => a.reference === sub.data.reference);
const ap = await call(`/vendors/applications/${app.id}/approve`, { method: 'POST', token: proc.token, body: {} });
const vPw = `UiPass${run}`;
await call('/auth/set-password', { method: 'POST', body: { token: ap.data.passwordLink.url.split('/').pop(), password: vPw } });

const quote = join(tmpdir(), `my-quote-${run}.pdf`);
writeFileSync(quote, `%PDF-1.4 supplier quotation ${run}`);

const browser = await chromium.launch(EXE ? { executablePath: EXE } : {});
const errors = [];
async function as(email, password = 'demo') {
  const s = await session(email, password);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 } });
  if (s) await ctx.addInitScript((x) => localStorage.setItem('pk_session', JSON.stringify(x)), s);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => { if (!/Abort fetching component/.test(e.message)) errors.push(`${email}: ${e.message}`); });
  return p;
}
const navLabels = async (p) => (await p.locator('.sidebar a, .sidebar .nav-item').allTextContents()).join(' | ');

// ── 1. procurement creates and publishes ─────────────────────────────────────
console.log('\n== procurement: create and publish ==');
const pp = await as('procurement@pakboxes.pk');
await pp.goto(`${WEB}/tenders`, { waitUntil: 'networkidle' });
await pp.waitForSelector('[data-create-tender]', { timeout: 30000 });
check((await navLabels(pp)).includes('Tenders'), 'procurement sidebar has Tenders');
await pp.screenshot({ path: `${SHOTS}/d1-tenders.png` });
await pp.click('[data-create-tender]');
await pp.waitForSelector('[data-new-tender]', { timeout: 30000 });
await pp.fill('[data-nt-title]', TITLE);
await pp.selectOption('[data-nt-category]', 'IT_HARDWARE');
await pp.fill('[data-nt-notes]', 'Dell Latitude 5550 or equivalent. Delivery to Lahore within 14 days.');
await pp.fill('[data-nt-item-desc="0"]', 'Laptop, Core i5, 16 GB');
await pp.fill('[data-nt-item-qty="0"]', '2');
await pp.click('[data-nt-add-item]');
await pp.fill('[data-nt-item-desc="1"]', 'Laptop bag');
await pp.fill('[data-nt-item-qty="1"]', '2');
await pp.screenshot({ path: `${SHOTS}/d2-create.png`, fullPage: true });
await pp.click('[data-nt-publish]');
await pp.waitForURL(/\/tenders\/[0-9a-f-]{36}/, { timeout: 30000 });
const rfqId = pp.url().split('/').pop().split('?')[0];
await pp.waitForSelector('[data-td-msg]', { timeout: 30000 });
check(/live/.test(await pp.textContent('[data-td-msg]')), 'published: the tender is live');
check(await pp.waitForSelector('[data-td-stage="open"]', { timeout: 30000 }).then(() => true, () => false), 'tender page says it is open for bids');
const info = await pp.textContent('[data-tender-info]');
check(info.includes('Laptop bag') && !info.includes('Budget') && !info.includes('Security deposit'), 'tender info: items shown, no budget or deposit', info.slice(0, 300));
await pp.screenshot({ path: `${SHOTS}/d3-published.png`, fullPage: true });

// ── 2. public ────────────────────────────────────────────────────────────────
console.log('\n== public board ==');
const pubCtx = await browser.newContext({ viewport: { width: 1440, height: 950 } });
const pub = await pubCtx.newPage();
pub.on('pageerror', (e) => errors.push(`public: ${e.message}`));
await pub.goto(`${WEB}/open-tenders`, { waitUntil: 'networkidle' });
await pub.waitForSelector('[data-public-tenders]', { timeout: 30000 });
await pub.fill('[data-filter-q]', String(run));
const pcard = pub.locator('[data-tender-card]', { hasText: TITLE });
check(await pcard.count() === 1, 'tender on the public board, found by search');
check(!(await pcard.textContent()).includes('Not stated'), 'card shows no budget line');
await pcard.click();
await pub.waitForSelector('[data-public-bid-panel]');
const pubTxt = await pub.textContent('[data-tender-info]');
check(!pubTxt.includes('Budget') && !pubTxt.includes('Security deposit'), 'public detail: no budget, no deposit');
await pub.screenshot({ path: `${SHOTS}/d4-public-detail.png`, fullPage: true });

// ── 3. supplier ──────────────────────────────────────────────────────────────
console.log('\n== supplier: bid from the dashboard ==');
const vp = await as(vEmail, vPw);
await vp.goto(`${WEB}/supplier/tenders`, { waitUntil: 'networkidle' });
await vp.waitForSelector('[data-vendor-browse]', { timeout: 30000 });
await vp.locator('[data-tender-card]', { hasText: TITLE }).click();
await vp.waitForSelector('[data-prepare-bid]', { timeout: 30000 });
check(!(await vp.textContent('[data-tender-info]')).includes('Budget'), 'supplier sees no budget');
await vp.click('[data-prepare-bid]');
await vp.waitForSelector('[data-bid-form]', { timeout: 30000 });
// Excel-style sheet: one row per item, offer qty + unit price cells (2026-12-11).
check(await vp.locator('[data-bid-sheet] [data-bid-row]').count() === 2 && (await vp.inputValue('[data-bid-qty="1"]')) === '2', 'bid sheet: a row per item, offer qty starts at the full quantity');
// Paste two cells from Excel into the price column: fills down.
await vp.locator('[data-cell="price-0"]').evaluate((el, text) => {
  const dt = new DataTransfer(); dt.setData('text/plain', text);
  el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
}, '140,000\n3500\n');
check((await vp.inputValue('[data-bid-price="1"]')) === '140000' && (await vp.inputValue('[data-bid-price="2"]')) === '3500', 'pasting a column from Excel fills the prices down');
await vp.focus('[data-cell="price-0"]'); await vp.keyboard.press('Enter');
check(await vp.evaluate(() => document.activeElement?.getAttribute('data-cell')) === 'price-1', 'Enter moves down the column');
await vp.fill('[data-bid-qty="1"]', '3');
check((await vp.textContent('[data-bid-line-total="1"]')).includes('At most 2') && await vp.isDisabled('[data-review-bid]'), 'offering more than asked is flagged and blocks the bid');
await vp.fill('[data-bid-qty="1"]', '1');
check((await vp.textContent('[data-bid-total]')).includes('147,000'), 'partial quantity: total uses 1 laptop (140,000 + 2 bags 7,000)');
await vp.fill('[data-bid-qty="2"]', '0');
check((await vp.textContent('[data-bid-line-total="2"]')).includes('No bid') && (await vp.textContent('[data-bid-total]')).includes('140,000'), 'qty 0 skips the item');
await vp.fill('[data-bid-qty="1"]', '2');
await vp.fill('[data-bid-qty="2"]', '2');
await vp.fill('[data-bid-price="2"]', '3500');
await vp.screenshot({ path: `${SHOTS}/d4b-bid-sheet.png`, fullPage: true });
// Terms are dates: delivery in 12 days, warranty for 14 months, payment in 45 days.
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const inDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return ymd(d); };
const inMonths = (n) => { const d = new Date(); d.setMonth(d.getMonth() + n); return ymd(d); };
await vp.fill('[data-bid-delivery]', inDays(12));
await vp.fill('[data-bid-warranty]', inMonths(14));
await vp.fill('[data-bid-payment]', inDays(45));
check((await vp.textContent('[data-bid-form]')).includes('12 days from today') && (await vp.textContent('[data-bid-form]')).includes('14 months of warranty'), 'date pickers show the counted days and months');
await vp.fill('[data-bid-delivery]', inDays(-1));
check(await vp.locator('[data-bid-terms-err]').count() === 1 && await vp.isDisabled('[data-review-bid]'), 'a past delivery date blocks the bid');
await vp.fill('[data-bid-delivery]', inDays(12));
await vp.setInputFiles('[data-bid-file]', quote);
await vp.waitForSelector('[data-bid-doc]', { timeout: 30000 });
check((await vp.textContent('[data-bid-total]')).includes('287,000'), 'bid total computed');
await vp.click('[data-review-bid]');
await vp.waitForSelector('[data-confirm-bid]');
await vp.click('[data-submit-bid]');
await vp.waitForSelector('[data-my-bid-summary]', { timeout: 30000 });
check((await vp.textContent('[data-my-bid-summary]')).includes('287,000'), 'bid submitted');
await vp.screenshot({ path: `${SHOTS}/d5-bid-done.png`, fullPage: true });

// ── 4. procurement: sealed, then approve ─────────────────────────────────────
console.log('\n== procurement: bidders, then approve ==');
await pp.goto(`${WEB}/tenders/${rfqId}`, { waitUntil: 'networkidle' });
await pp.waitForSelector('[data-td-bidders]');
let bt = await pp.textContent('[data-td-bidders]');
// Audit B6: before the deadline the bidder is a stand-in ("Bidder 7F3A"), not a name.
check(!bt.includes(VENDOR) && /Bidder [0-9A-F]{4}/.test(bt) && bt.includes('Sealed') && !bt.includes('287,000'), 'bidder counted under a stand-in name, name and price sealed');
check(await pp.locator('[data-td-approve]').count() === 0, 'no Approve button before the deadline');
await pp.screenshot({ path: `${SHOTS}/d6-sealed.png`, fullPage: true });

sql(`UPDATE proc.rfq SET created_at=now()-interval '4 days', issued_at=now()-interval '4 days', initial_deadline_at=now()-interval '1 minute', deadline_at=now()-interval '1 minute' WHERE id='${rfqId}'`);
await pp.reload({ waitUntil: 'networkidle' });
await pp.waitForSelector('[data-td-stage="closed"]', { timeout: 30000 });
bt = await pp.textContent('[data-td-bidders]');
check(bt.includes('287,000') && bt.includes('12 days') && bt.includes('14 months') && bt.includes('45 days'), 'after the deadline the price and the chosen terms show', bt.slice(0, 300));
check(await pp.locator('[data-td-compare] [data-td-compare-row]').count() === 2 && (await pp.textContent('[data-td-compare]')).includes('140,000'), 'item-wise comparison sheet after the deadline');
await pp.screenshot({ path: `${SHOTS}/d7-closed.png`, fullPage: true });
await pp.click(`[data-td-approve="${VENDOR}"]`);
await pp.waitForSelector('[data-td-confirm]');
// The popup carries a short pre-written email to the bidder (2026-12-11).
const mailTo = await pp.inputValue('[data-td-mail-to]');
const mailBody = await pp.inputValue('[data-td-mail-body]');
check(/@/.test(mailTo) && /approved/i.test(await pp.inputValue('[data-td-mail-subject]')) && /48 hours/.test(mailBody) && mailBody.includes(VENDOR),
  'approve popup: pre-written email to the bidder', `${mailTo} | ${mailBody.slice(0, 80)}`);
await pp.screenshot({ path: `${SHOTS}/d7b-approve-email.png` });
await pp.click('[data-td-confirm-yes]');
await pp.waitForSelector('[data-td-approved]', { timeout: 30000 });
check(await pp.locator('[data-td-confirm]').count() === 0 && /Email sent to/.test(await pp.textContent('[data-td-msg]')), 'popup closes with "approved. Email sent to …"');
check((await pp.textContent('[data-td-approved]')).includes(VENDOR) && await pp.locator(`[data-td-approved-row="${VENDOR}"]`).count() === 1, 'tender and the bid row show Approved');
check(await pp.locator('[data-td-approve]').count() === 0, 'no Approve button left (the only bidder is approved)');
await pp.screenshot({ path: `${SHOTS}/d8-approved.png`, fullPage: true });
await pp.goto(`${WEB}/tenders?view=approved`, { waitUntil: 'networkidle' });
await pp.waitForSelector('[data-tm-list="approved"]', { timeout: 30000 });
check((await pp.textContent('[data-tm-list="approved"]')).includes(TITLE), 'listed under Approved');

// ── 5. supplier sees the result ──────────────────────────────────────────────
await vp.goto(`${WEB}/supplier/tenders?tab=mine`, { waitUntil: 'networkidle' });
await vp.waitForSelector('[data-vendor-mine]', { timeout: 30000 });
const mine = await vp.textContent('[data-vendor-mine]');
check(mine.includes(TITLE) && mine.includes('Won'), 'supplier sees Won', mine.slice(0, 300));
await vp.screenshot({ path: `${SHOTS}/d9-supplier-won.png`, fullPage: true });

// ── 6. the old request screens are gone ──────────────────────────────────────
const rq = await as('requester@pakboxes.pk');
await rq.goto(`${WEB}/dashboard`, { waitUntil: 'networkidle' }).catch(() => {});
check(!/Tender Request/.test(await navLabels(rq)), 'requester has no tender request screens');

check(errors.length === 0, 'no page errors', errors.join(' | '));
await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
