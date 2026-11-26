/**
 * Sealed tenders hide WHO bid, not only the prices (audit B6, 2026-11-26).
 *
 *   npm run test:api
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bidderAlias, maskBids } from '../sourcing/tender.seal';

const A = '11111111-aaaa-4aaa-8aaa-111111111111';
const B = '22222222-bbbb-4bbb-8bbb-222222222222';
const bids = [
  { vendorId: A, vendorName: 'Alpha Traders', vendorCode: 'V-001', submittedAt: '2026-11-26T09:00:00Z', total: 500, submitted: true },
  { vendorId: B, vendorName: 'Bravo Supplies', vendorCode: 'V-002', submittedAt: '2026-11-26T08:00:00Z', total: 480, submitted: true },
];

test('S1 names, codes and times are gone; prices too; the count stays', () => {
  const m = maskBids(bids, 'tender-1');
  assert.equal(m.length, 2);
  const text = JSON.stringify(m);
  for (const leak of ['Alpha', 'Bravo', 'V-001', 'V-002', '2026-11-26', A, B, '500', '480']) {
    assert.ok(!text.includes(leak), `masked payload must not contain ${leak}`);
  }
  assert.ok(m.every((b: any) => /^Bidder [0-9A-F]{4}$/.test(b.vendorName) && /^sealed-[0-9a-f]{6}$/.test(b.vendorId)));
  assert.ok(m.every((b: any) => b.submitted === true && b.sealed === true));
});

test('S2 the same bidder has the same alias across payloads (roster and quotes join)', () => {
  const roster = maskBids([{ vendor_id: A, vendor_name: 'Alpha Traders', versions: [{ vendor_id: A, total_amount: 1 }] }], 'tender-1');
  const quotes = maskBids([{ vendor_id: A, legal_name: 'Alpha Traders', total: 1 }], 'tender-1');
  assert.equal(roster[0].vendor_id, quotes[0].vendor_id);
  assert.equal(roster[0].versions[0].vendor_id, roster[0].vendor_id);
  assert.equal(roster[0].vendor_name, bidderAlias('tender-1', A).name);
});

test('S3 aliases differ between tenders, and list order no longer follows submission time', () => {
  assert.notEqual(bidderAlias('tender-1', A).id, bidderAlias('tender-2', A).id);
  const m = maskBids(bids, 'tender-1');
  const ids = m.map((b: any) => b.vendorId);
  assert.deepEqual(ids, [...ids].sort());
});
