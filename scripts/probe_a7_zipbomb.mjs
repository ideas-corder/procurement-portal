// Audit A7 probe: uploading a zip bomb to the vendor portal is refused with a
// 400 and the API stays up.
//   node scripts/probe_a7_zipbomb.mjs     (API on :33001, DB container procurement-portal-db)
//
// Borrows ONE open, unsubmitted invitation: its token hash is swapped for a
// known test token and restored in `finally`. No quotation is created (the
// bomb never parses).
import './lib/not-on-server.mjs';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';

const API = process.env.API || 'http://localhost:33001';
const psql = (sql) => {
  const r = spawnSync('docker', ['exec', '-i', 'procurement-portal-db', 'psql', '-U', 'proc', '-d', 'procurementDB', '-tA', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};
let fails = 0;
const check = (ok, name, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  - ' + info : ''}`); if (!ok) fails++; };

/** A one-entry ZIP whose sheet1.xml inflates to `size` zero bytes. */
function bomb(size) {
  const name = Buffer.from('xl/worksheets/sheet1.xml');
  const payload = deflateRawSync(Buffer.alloc(size));
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
  local.writeUInt32LE(payload.length, 18); local.writeUInt32LE(size, 22); local.writeUInt16LE(name.length, 26);
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(8, 10);
  cd.writeUInt32LE(payload.length, 20); cd.writeUInt32LE(size, 24); cd.writeUInt16LE(name.length, 28);
  cd.writeUInt32LE(0, 42);
  const cdStart = 30 + name.length + payload.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + name.length, 12); end.writeUInt32LE(cdStart, 16);
  return Buffer.concat([local, name, payload, cd, name, end]);
}

const row = psql(`SELECT i.id || '|' || coalesce(i.token_hash, '') || '|' || coalesce(i.expires_at::text, '')
  FROM proc.rfq_invitations i JOIN proc.rfq r ON r.id = i.rfq_id
 WHERE r.state = 'Open' AND r.sourcing_mode <> 'open_tender' AND i.submitted = false
 ORDER BY r.created_at DESC LIMIT 1;`);
if (!row) { console.log('SKIP  no open, unsubmitted invitation to borrow'); process.exit(0); }
const [invId, oldHash, oldExpiry] = row.split('|');
const token = randomBytes(32).toString('base64url');

try {
  psql(`UPDATE proc.rfq_invitations SET token_hash = '${createHash('sha256').update(token).digest('hex')}',
          expires_at = now() + interval '1 hour' WHERE id = '${invId}';`);

  const file = bomb(200 * 1024 * 1024); // 200 MB when inflated
  console.log(`  bomb is ${file.length} bytes on the wire, 200 MB inflated`);
  const t0 = Date.now();
  const r = await fetch(`${API}/vendor-portal/${token}/upload`, {
    method: 'POST',
    headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'x-file-name': 'quote.xlsx' },
    body: file,
  });
  const body = await r.json().catch(() => ({}));
  check(r.status === 400 && /too large/i.test(body.message ?? ''), 'bomb upload -> 400 "too large"', `${r.status} ${String(body.message).slice(0, 120)}`);
  check(Date.now() - t0 < 5000, 'refused quickly (no 200 MB inflate)', `${Date.now() - t0} ms`);
  const h = await fetch(`${API}/health`);
  check(h.status === 200, 'API still healthy afterwards', String(h.status));
  check(psql(`SELECT count(*) FROM proc.quotations q JOIN proc.rfq_invitations i ON i.rfq_id = q.rfq_id AND i.vendor_id = q.vendor_id
               WHERE i.id = '${invId}' AND q.submitted_at > now() - interval '1 minute';`) === '0', 'no quotation was created');
} finally {
  psql(`UPDATE proc.rfq_invitations SET token_hash = ${oldHash ? `'${oldHash}'` : 'NULL'},
          expires_at = ${oldExpiry ? `'${oldExpiry}'` : 'NULL'} WHERE id = '${invId}';`);
  const back = psql(`SELECT coalesce(token_hash, '') || '|' || coalesce(expires_at::text, '') FROM proc.rfq_invitations WHERE id = '${invId}';`);
  check(back === `${oldHash}|${oldExpiry}`, 'borrowed invitation restored exactly');
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exitCode = fails ? 1 : 0;
