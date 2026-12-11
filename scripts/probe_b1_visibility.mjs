// Audit B1 probe: every read that carries quote prices is limited to people who
// may see the PR (the DB's prs_visibility rule), and suppliers get none of them.
//   node scripts/probe_b1_visibility.mjs     (API on :33001)
//
// Read-only. Uses the newest PR that has a comparative statement, quotes and
// files; expectations are derived from that PR's requester and department.
import './lib/not-on-server.mjs';
import { spawnSync } from 'node:child_process';

const API = process.env.API || 'http://localhost:33001';
const sql = (q) => { const r = spawnSync('docker', ['exec', 'procurement-portal-db', 'psql', '-U', 'proc', '-d', 'procurementDB', '-X', '-A', '-t', '-c', q], { encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
const login = async (email, password = 'demo') => {
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
  const d = await r.json(); if (!d.token) throw new Error(`login ${email}: ${r.status} ${d.message}`); return d.token;
};

const [prId, csId, rfqId, requester, dept] = sql(`
  SELECT pr.id || '|' || c.id || '|' || rf.id || '|' || u.email || '|' || pr.department_id
    FROM proc.purchase_requisitions pr
    JOIN core.users u ON u.id = pr.requester_user_id
    JOIN proc.comparative_statements c ON c.pr_id = pr.id
    JOIN proc.rfq rf ON rf.id = c.rfq_id
   WHERE EXISTS (SELECT 1 FROM proc.quotations q WHERE q.rfq_id = rf.id)
   ORDER BY pr.created_at DESC LIMIT 1`).split('|');
const hodSame = sql(`SELECT email FROM core.users WHERE role='hod' AND active AND department_id='${dept}' LIMIT 1`);
const hodOther = sql(`SELECT email FROM core.users WHERE role='hod' AND active AND department_id<>'${dept}' ORDER BY email LIMIT 1`);
console.log(`PR ${prId} (dept ${dept}), requester ${requester}, hod same ${hodSame}, hod other ${hodOther}\n`);

const EP = {
  quotes: `/pr/${prId}/quotes`, rfq: `/rfq/${rfqId}`, sourcing: `/pr/${prId}/sourcing`, cs: `/pr/${prId}/cs`,
  review: `/pr/${prId}/cs/review`, matrix: `/cs/${csId}/matrix`, nego: `/rfq/${rfqId}/negotiations`,
};
// Y = must be 200, N = must be refused (403 or 404)
const USERS = [
  ['vendor', 'lay3121108@example.test', 'LayPw3121108', { quotes: 'N', rfq: 'N', sourcing: 'N', cs: 'N', review: 'N', matrix: 'N', nego: 'N' }],
  ['requester (own PR)', requester, 'demo', { quotes: 'N', rfq: 'N', sourcing: 'Y', cs: 'Y', review: 'Y', matrix: 'Y', nego: 'N' }],
  ['other staff (cost centre owner)', 'cost.center@pakboxes.pk', 'demo', { quotes: 'N', rfq: 'N', sourcing: 'N', cs: 'N', review: 'N', matrix: 'N', nego: 'N' }],
  ['warehouse', 'warehouse@pakboxes.pk', 'demo', { quotes: 'N', rfq: 'N', sourcing: 'N', cs: 'N', review: 'N', matrix: 'N', nego: 'N' }],
  ['hod same dept', hodSame, 'demo', { quotes: 'N', rfq: 'Y', sourcing: 'Y', cs: 'Y', review: 'Y', matrix: 'Y', nego: 'N' }],
  ['hod other dept', hodOther, 'demo', { quotes: 'N', rfq: 'N', sourcing: 'N', cs: 'N', review: 'N', matrix: 'N', nego: 'N' }],
  ['procurement', 'procurement@pakboxes.pk', 'demo', { quotes: 'Y', rfq: 'Y', sourcing: 'Y', cs: 'Y', review: 'Y', matrix: 'Y', nego: 'Y' }],
  ['cs', 'cs@pakboxes.pk', 'demo', { quotes: 'Y', rfq: 'Y', sourcing: 'Y', cs: 'Y', review: 'Y', matrix: 'Y', nego: 'Y' }],
  ['finance', 'finance@pakboxes.pk', 'demo', { quotes: 'N', rfq: 'N', sourcing: 'Y', cs: 'Y', review: 'Y', matrix: 'Y', nego: 'N' }],
];

let fails = 0;
for (const [label, email, pw, expect] of USERS) {
  const token = await login(email, pw);
  const got = {};
  for (const [k, path] of Object.entries(EP)) {
    const r = await fetch(API + path, { headers: { authorization: `Bearer ${token}` } });
    got[k] = r.status;
  }
  const bad = Object.keys(EP).filter(k => expect[k] === 'Y' ? got[k] !== 200 : ![403, 404].includes(got[k]));
  if (bad.length) fails++;
  console.log(`${bad.length ? 'FAIL' : 'PASS'}  ${label.padEnd(32)} ${Object.keys(EP).map(k => `${k}=${got[k]}`).join(' ')}${bad.length ? '   <- wrong: ' + bad.join(',') : ''}`);
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exitCode = fails ? 1 : 0;
