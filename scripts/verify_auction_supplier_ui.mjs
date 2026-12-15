// Live auction step 3: the supplier page, end to end in a browser.
//   PW_CHROMIUM=<chrome.exe> node scripts/verify_auction_supplier_ui.mjs <screenshot dir>
// (needs the playwright package, like verify_tender_portal_ui.mjs)
import { applyVendor } from './lib/onboard.mjs';
import './lib/not-on-server.mjs';
import { chromium } from 'playwright';
import { spawnSync } from 'node:child_process';
const API = 'http://127.0.0.1:33001', WEB = 'http://localhost:33002';
const out = process.argv[2];
const sql = (q) => { const r = spawnSync('docker', ['exec', '-i', 'procurement-portal-db', 'psql', '-U', 'proc', '-d', 'procurementDB', '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'], { input: q, encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
async function api(path, { method = 'GET', token, body } = {}) {
  const r = await fetch(API + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let d; try { d = t ? JSON.parse(t) : null; } catch { d = t; } return { status: r.status, data: d };
}
const login = async (e, p = 'demo') => (await api('/auth/login', { method: 'POST', body: { email: e, password: p } })).data?.token;
let fails = 0;
const check = (ok, n, i = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${i ? '  - ' + i : ''}`); if (!ok) fails++; };
const run = Date.now() % 1e7;
const proc = await login('procurement@pakboxes.pk');
async function supplier(tag) {
  const email = `${tag.toLowerCase()}ui${run}@example.test`, pw = `${tag}Pw${run}x`;
  const sub = await applyVendor(API, { method: 'POST', body: { legalName: `${tag} UI Auction ${run}`, ntn: `${run}-${tag.charCodeAt(0)}6`, contactName: tag, contactEmail: email, categories: 'IT_HARDWARE' } });
  const app = (await api('/vendors/applications', { token: proc })).data.applications.find(a => a.reference === sub.data.reference);
  const ap = await api(`/vendors/applications/${app.id}/approve`, { method: 'POST', token: proc, body: {} });
  await api('/auth/set-password', { method: 'POST', body: { token: ap.data.passwordLink.url.split('/').pop(), password: pw } });
  return { email, pw, token: await login(email, pw) };
}
const t = await api('/tenders', { method: 'POST', token: proc, body: { title: `UI auction ${run}`, notes: 'Live auction UI check', deadlineAt: new Date(Date.now() + 2 * 86400e3).toISOString(),
  items: [{ description: 'Laptop', quantity: 4, uom: 'EA', category: 'IT_HARDWARE' }], biddingMode: 'auction', auction: { windowMinutes: 10, extendByMinutes: 10, maxExtensions: 3 } } });
const id = t.data.id;
const A = await supplier('Alpha'), B = await supplier('Bravo');
async function apiBid(S, total) {
  const j = await api(`/supplier/tenders/${id}/join`, { method: 'POST', token: S.token });
  const f = await api(`/supplier/rfq/${j.data.invitationId}`, { token: S.token });
  return api(`/supplier/rfq/${j.data.invitationId}/quote`, { method: 'POST', token: S.token, body: { lines: [{ lineNo: f.data.lines[0].lineNo, unitPrice: total / 4 }], totalAmount: total, leadTime: '10 days', warranty: '1 yr', paymentTerms: '30 days' } });
}

const b = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
const p = await (await b.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
const errs = []; p.on('pageerror', e => errs.push(e.message));
await p.goto(WEB + '/'); await p.fill('input[type=email]', A.email); await p.fill('input[type=password]', A.pw); await p.click('button[type=submit]'); await p.waitForTimeout(2500);
await p.goto(`${WEB}/supplier/tenders/${id}`, { waitUntil: 'networkidle' });
await p.waitForSelector('[data-auction-live]', { timeout: 20000 });
check(await p.locator('[data-auction-lowest]').count() === 0, 'live panel: no lowest bid for a bidder (decision 2026-12-11)');
check((await p.textContent('[data-auction-mine]')).trim() === '—', 'live panel: my bid — before bidding');
const c1 = await p.textContent('[data-auction-countdown]'); await p.waitForTimeout(2100);
check(c1 !== await p.textContent('[data-auction-countdown]'), 'countdown ticks', c1);

// Alpha bids through the UI: 4 x 25,000 = 100,000
await p.click('[data-prepare-bid]'); await p.waitForSelector('[data-bid-form]');
await p.fill('[data-bid-price="1"]', '25000');
await p.click('[data-review-bid]'); await p.click('[data-submit-bid]');
await p.waitForSelector('[data-lower-bid]', { timeout: 20000 });
await p.waitForFunction(() => /100,000/.test(document.querySelector('[data-auction-mine]')?.textContent ?? ''), null, { timeout: 15000 }).catch(() => {});
check(/100,000/.test(await p.textContent('[data-auction-mine]')), 'after bidding: my bid shows 100,000');

// Bravo undercuts through the API -> Alpha's page must NOT show Bravo's price.
await apiBid(B, 96000);
await p.waitForTimeout(6500); // one poll
check(!/96,000/.test(await p.textContent('[data-auction-live]')) && !/96,000/.test(await p.textContent('body')), "Bravo's 96,000 is never shown to Alpha");
await p.screenshot({ path: `${out}/au-supplier-2nd.png` });

// Alpha lowers through the UI: form starts from 25,000; a higher total is blocked.
await p.click('[data-lower-bid]'); await p.waitForSelector('[data-bid-form]');
check((await p.inputValue('[data-bid-price="1"]')) === '25000', 'lower-bid form starts from my current prices');
check(await p.locator('[data-bid-target]').count() === 0, 'no rule text in the form');
await p.fill('[data-bid-price="1"]', '26000');
check(await p.locator('[data-bid-too-high]').count() === 1 && await p.isDisabled('[data-review-bid]'), 'a higher price is blocked in the form');
await p.fill('[data-bid-price="1"]', '23500');
await p.click('[data-review-bid]'); await p.click('[data-submit-bid]');
await p.waitForSelector('[data-lower-bid]', { timeout: 20000 });
await p.waitForFunction(() => /94,000/.test(document.querySelector('[data-auction-mine]')?.textContent ?? ''), null, { timeout: 15000 }).catch(() => {});
check(/94,000/.test(await p.textContent('[data-auction-mine]')), 'Alpha lowers to 94,000 -> my bid shows 94,000');
const panel = (await p.textContent('[data-auction-live]')).toLowerCase();
check(await p.locator('[data-auction-rank]').count() === 0 && !/#\d|you are|rank|names are never|must be lower/.test(panel),
  'bidder panel: no rank, no rule text', panel.slice(0, 160));

// Extension: deadline 3 minutes away, Bravo bids -> Alpha sees the banner.
sql(`UPDATE proc.rfq SET created_at=now()-interval '2 days', issued_at=now()-interval '2 days', deadline_at=now()+interval '3 minutes' WHERE id='${id}'`);
await p.waitForTimeout(6000);                      // a poll sees the new (short) deadline
const clockMin = async () => { const [h, m] = (await p.textContent('[data-auction-countdown]')).split(':').map(Number); return h * 60 + m; };
check(await clockMin() <= 3, 'timer shows under 3 minutes before the late bid');
await apiBid(B, 93000);
// The timer simply jumps to the new deadline – no word about an extension (decision 2026-12-11).
await p.waitForFunction(() => { const t = document.querySelector('[data-auction-countdown]')?.textContent ?? ''; const [h, m] = t.split(':').map(Number); return h * 60 + m >= 10; }, null, { timeout: 15000 }).catch(() => {});
check(await clockMin() >= 10, 'after a late bid the timer quietly shows the new time', await p.textContent('[data-auction-countdown]'));
// The tender facts on the left must follow too, or "closes 12:21" next to a timer for 12:31 would give it away.
await p.waitForFunction(
  () => Number(((document.querySelector('[data-tender-info]')?.textContent ?? '').match(/(\d+)m left/) ?? [])[1] ?? -1) >= 10,
  null, { timeout: 15000 }).catch(() => {});
const info = await p.textContent('[data-tender-info]');
check(Number((info.match(/(\d+)m left/) ?? [])[1] ?? -1) >= 10, 'tender facts also show the new time (10+ min left)', (info.match(/\d+m left/) ?? ['?'])[0]);
const body = (await p.textContent('body')).toLowerCase();
check(await p.locator('[data-auction-banner], [data-auction-ext]').count() === 0 && !/extend|extension|added time|\+\s?\d+\s?min/.test(body),
  'bidder sees no "extended", no banner, no added-time text anywhere');
await p.screenshot({ path: `${out}/au-supplier-extended.png` });

// Close: deadline passes -> page switches to closed.
sql(`UPDATE proc.rfq SET deadline_at=now()+interval '3 seconds' WHERE id='${id}'`);
await p.waitForFunction(() => /Closed/.test(document.querySelector('[data-auction-countdown]')?.textContent ?? ''), null, { timeout: 20000 }).catch(() => {});
check(/Closed/.test(await p.textContent('[data-auction-countdown]')), 'countdown shows Closed after the deadline');
await p.waitForSelector('[data-lower-bid]', { state: 'detached', timeout: 15000 }).catch(() => {});
check(await p.locator('[data-lower-bid]').count() === 0, 'no "Place a lower bid" after close');
check(errs.length === 0, 'no page errors', errs.join(' | '));
await p.screenshot({ path: `${out}/au-supplier-closed.png` });
await b.close();
console.log(fails ? `${fails} FAILED` : 'ALL PASS');
process.exitCode = fails ? 1 : 0;
