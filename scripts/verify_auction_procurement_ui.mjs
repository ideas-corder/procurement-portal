// Live auction step 4: procurement creates an auction in the UI, follows it live, approves after close.
//   PW_CHROMIUM=<chrome.exe> node scripts/verify_auction_procurement_ui.mjs <screenshot dir>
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
const TITLE = `Procurement auction ${run}`;
const proc = await login('procurement@pakboxes.pk');
async function supplier(tag) {
  const email = `${tag.toLowerCase()}pa${run}@example.test`, pw = `${tag}Pw${run}x`;
  const sub = await applyVendor(API, { method: 'POST', body: { legalName: `${tag} PA ${run}`, ntn: `${run}-${tag.charCodeAt(0)}7`, contactName: tag, contactEmail: email, categories: 'IT_HARDWARE' } });
  const app = (await api('/vendors/applications', { token: proc })).data.applications.find(a => a.reference === sub.data.reference);
  const ap = await api(`/vendors/applications/${app.id}/approve`, { method: 'POST', token: proc, body: {} });
  await api('/auth/set-password', { method: 'POST', body: { token: ap.data.passwordLink.url.split('/').pop(), password: pw } });
  return { name: `${tag} PA ${run}`, token: await login(email, pw) };
}

const b = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
const p = await (await b.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
const errs = []; p.on('pageerror', e => errs.push(e.message));
await p.goto(WEB + '/'); await p.fill('input[type=email]', 'procurement@pakboxes.pk'); await p.click('button[type=submit]'); await p.waitForTimeout(2500);

// 1. create in the UI
await p.goto(`${WEB}/tenders/new`, { waitUntil: 'networkidle' });
await p.fill('[data-nt-title]', TITLE);
await p.selectOption('[data-nt-category]', 'IT_HARDWARE');
await p.fill('[data-nt-item-desc="0"]', 'Laptop'); await p.fill('[data-nt-item-qty="0"]', '4');
await p.click('[data-nt-mode-auction]');
check(await p.locator('[data-nt-auction]').count() === 1, 'choosing "Live auction" shows the auction settings');
await p.fill('[data-nt-window]', '10'); await p.selectOption('[data-nt-extend]', '10'); await p.fill('[data-nt-max]', '3');
check(/latest possible close/.test(await p.textContent('[data-nt-auction-example]')), 'form explains the rule with an example');
await p.screenshot({ path: `${out}/au-create.png`, fullPage: true });
await p.click('[data-nt-publish]');
await p.waitForURL(/\/tenders\/[0-9a-f-]{36}/, { timeout: 20000 });
const id = p.url().split('/tenders/')[1].split('?')[0];
check(sql(`SELECT bidding_mode || '|' || auction_extend_window_minutes || '|' || auction_extend_by_minutes || '|' || auction_extend_max FROM proc.rfq WHERE id='${id}'`) === 'auction|10|10|3', 'saved as an auction with 10 / 10 / 3');
await p.waitForSelector('[data-auction-live]', { timeout: 20000 });
check(/Live auction in progress/.test(await p.textContent('[data-td-stage="open"]')), 'detail says "Live auction in progress"');

// 2. bids arrive (API) -> the panel updates, no names
const A = await supplier('Alpha'), B = await supplier('Bravo');
async function apiBid(S, total) {
  const j = await api(`/supplier/tenders/${id}/join`, { method: 'POST', token: S.token });
  const f = await api(`/supplier/rfq/${j.data.invitationId}`, { token: S.token });
  return api(`/supplier/rfq/${j.data.invitationId}/quote`, { method: 'POST', token: S.token, body: { lines: [{ lineNo: f.data.lines[0].lineNo, unitPrice: total / 4 }], totalAmount: total, leadTime: '10 days', warranty: '1 yr', paymentTerms: '30 days' } });
}
await apiBid(A, 100000); await apiBid(B, 97000);
await p.waitForFunction(() => /97,000/.test(document.querySelector('[data-auction-lowest]')?.textContent ?? ''), null, { timeout: 15000 }).catch(() => {});
check(/97,000/.test(await p.textContent('[data-auction-lowest]')), 'procurement panel shows the lowest bid 97,000');
check(![A.name, B.name].some(n => (document => true) && false) && !(await p.textContent('body')).includes(A.name) && !(await p.textContent('body')).includes(B.name), 'no supplier name on the page while live');

// 3. extension shows in the history
sql(`UPDATE proc.rfq SET created_at=now()-interval '2 days', issued_at=now()-interval '2 days', deadline_at=now()+interval '3 minutes' WHERE id='${id}'`);
await p.waitForTimeout(6000);
await apiBid(A, 95000);
await p.waitForSelector('[data-td-extensions]', { timeout: 15000 }).catch(() => {});
check(await p.locator('[data-td-extensions]').count() === 1 && /#1/.test(await p.textContent('[data-td-extensions]')), 'extension #1 listed with the original deadline');
await p.screenshot({ path: `${out}/au-procurement-live.png`, fullPage: true });

// 4. badges
await p.goto(`${WEB}/tenders?view=open&layout=cards`, { waitUntil: 'networkidle' });
await p.fill('[data-filter-q]', String(run)).catch(() => {});
await p.waitForTimeout(800);
check(await p.locator('[data-tender-card] [data-auction-chip]').count() >= 1, 'tenders list card shows the "Live auction" chip');
const pub = await (await b.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
await pub.goto(`${WEB}/open-tenders`, { waitUntil: 'networkidle' });
await pub.fill('[data-filter-q]', String(run)); await pub.waitForTimeout(800);
const pubText = await pub.textContent('[data-public-tenders]').catch(() => '');
check(/Live auction/.test(pubText) && !/extend/i.test(pubText), 'public board shows "Live auction" and nothing about extensions');

// 5. close and approve the lowest
sql(`UPDATE proc.rfq SET deadline_at=now()-interval '1 second' WHERE id='${id}'`);
await p.goto(`${WEB}/tenders/${id}`, { waitUntil: 'networkidle' });
await p.waitForSelector('[data-td-bidders]');
const bt = await p.textContent('[data-td-bidders]');
check(bt.includes(A.name) && bt.includes(B.name) && /95,000/.test(bt), 'after close: names and final prices shown');
await p.click(`[data-td-approve="${A.name}"]`); await p.click('[data-td-confirm-yes]');
await p.waitForSelector('[data-td-approved]', { timeout: 20000 });
check((await p.textContent('[data-td-approved]')).includes(A.name), 'procurement approves the lowest bidder');
check(errs.length === 0, 'no page errors', errs.join(' | '));
await b.close();
console.log(fails ? `${fails} FAILED` : 'ALL PASS');
process.exitCode = fails ? 1 : 0;
