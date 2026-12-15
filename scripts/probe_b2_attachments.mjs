// Audit B2 probe: a file can be read only by people who may see its PR, and a
// supplier's bid document on a sealed tender stays closed until the deadline even
// before it is attached to a bid.
//   node scripts/probe_b2_attachments.mjs     (API on :33001)
//
// Creates one supplier and one tender (test data, like the e2e scripts).
import { applyVendor } from './lib/onboard.mjs';
import './lib/not-on-server.mjs';
import { spawnSync } from 'node:child_process';

const API = process.env.API || 'http://localhost:33001';
const sql = (q) => { const r = spawnSync('docker', ['exec', 'procurement-portal-db', 'psql', '-U', 'proc', '-d', 'procurementDB', '-X', '-A', '-t', '-c', q], { encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
async function api(path, { method = 'GET', token, body, raw, headers = {} } = {}) {
  const r = await fetch(API + path, { method, headers: { ...(raw ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
  const t = await r.text(); let d; try { d = t ? JSON.parse(t) : null; } catch { d = t; }
  return { status: r.status, data: d };
}
const login = async (e, p = 'demo') => (await api('/auth/login', { method: 'POST', body: { email: e, password: p } })).data?.token;
let fails = 0;
const check = (ok, name, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  - ' + info : ''}`); if (!ok) fails++; };
const dl = async (id, token) => (await fetch(`${API}/attachments/${id}/download`, { headers: { authorization: `Bearer ${token}` } })).status;

const T = {};
for (const e of ['requester@pakboxes.pk', 'hod.sales@pakboxes.pk', 'hod.finance@pakboxes.pk', 'procurement@pakboxes.pk', 'cs@pakboxes.pk']) T[e] = await login(e);

// 1. A PR file in the sales department, raised by requester@.
const [prFile, prId] = sql(`SELECT a.id || '|' || a.parent_id FROM core.attachment_registry a
  JOIN proc.purchase_requisitions pr ON pr.id = a.parent_id JOIN core.users u ON u.id = pr.requester_user_id
  WHERE a.parent_type='pr' AND a.status='ACTIVE' AND u.email='requester@pakboxes.pk'
    AND pr.department_id='00000000-0000-0000-0000-000000000001' ORDER BY a.uploaded_at DESC LIMIT 1`).split('|');
check(await dl(prFile, T['requester@pakboxes.pk']) === 200, 'requester downloads a file on their own PR');
check(await dl(prFile, T['hod.sales@pakboxes.pk']) === 200, 'HOD of the same department downloads it');
check(await dl(prFile, T['procurement@pakboxes.pk']) === 200, 'procurement downloads it');
check(await dl(prFile, T['hod.finance@pakboxes.pk']) === 404, 'HOD of another department -> 404', String(await dl(prFile, T['hod.finance@pakboxes.pk'])));
check((await api(`/pr/${prId}/attachments`, { token: T['hod.finance@pakboxes.pk'] })).status === 404, 'HOD of another department cannot list the PR files');
check((await api(`/pr/${prId}/attachments`, { token: T['hod.sales@pakboxes.pk'] })).status === 200, 'HOD of the same department lists them');

// 2. A published tender document: anyone allowed to read attachments.
const pub = sql(`SELECT d.attachment_id FROM proc.rfq_documents d JOIN core.attachment_registry a ON a.id=d.attachment_id WHERE a.status<>'VOID' LIMIT 1`);
check(await dl(pub, T['hod.finance@pakboxes.pk']) === 200, 'a published tender document is readable');

// 3. A supplier uploads a bid document to a SEALED tender but has not bid yet.
const run = Date.now() % 1e7;
const email = `docs${run}@example.test`;
const sub = await applyVendor(API, { method: 'POST', body: { legalName: `Doc Bidder ${run}`, ntn: `${run}-55`, contactName: 'Doc', contactEmail: email, categories: 'IT_HARDWARE' } });
const app = (await api('/vendors/applications', { token: T['procurement@pakboxes.pk'] })).data.applications.find(a => a.reference === sub.data.reference);
const ap = await api(`/vendors/applications/${app.id}/approve`, { method: 'POST', token: T['procurement@pakboxes.pk'], body: {} });
await api('/auth/set-password', { method: 'POST', body: { token: ap.data.passwordLink.url.split('/').pop(), password: `DocPw${run}` } });
const supplier = await login(email, `DocPw${run}`);
const t = await api('/tenders', { method: 'POST', token: T['procurement@pakboxes.pk'], body: {
  title: `Docs probe ${run}`, notes: 'audit B2 probe', deadlineAt: new Date(Date.now() + 2 * 86400e3).toISOString(),
  items: [{ description: 'Keyboard', quantity: 3, uom: 'EA', category: 'IT_HARDWARE' }] } });
await api(`/supplier/tenders/${t.data.id}/join`, { method: 'POST', token: supplier });
const up = await api(`/supplier/tenders/${t.data.id}/documents`, { method: 'POST', token: supplier, raw: Buffer.from('%PDF-1.4 price list: 999 per unit'), headers: { 'x-file-name': 'prices.pdf', 'content-type': 'application/pdf' } });
const docId = up.data?.id ?? up.data?.attachment?.id ?? up.data?.attachmentId;
check(up.status < 300 && docId, 'supplier uploads a bid document (not attached to any bid)', `${up.status} ${JSON.stringify(up.data).slice(0, 120)}`);
check(sql(`SELECT count(*) FROM proc.quotation_attachments WHERE attachment_id='${docId}'`) === '0', 'it is linked to no quotation');
check(await dl(docId, T['procurement@pakboxes.pk']) === 403, 'procurement cannot open it while the tender is sealed', String(await dl(docId, T['procurement@pakboxes.pk'])));
check(await dl(docId, T['cs@pakboxes.pk']) === 403, 'CS cannot open it either');

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exitCode = fails ? 1 : 0;
