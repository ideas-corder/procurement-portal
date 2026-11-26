/**
 * A negotiated rate becomes the next quotation version (audit B3).
 *
 *   npm run test:api
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BadRequestException } from '@nestjs/common';
import { planNegotiation } from '../sourcing/negotiation';

const RFQ = [{ line_no: 1, quantity: 5 }, { line_no: 2, quantity: 2 }, { line_no: 3, quantity: 10 }];
// Live V1: 5 x 100 + 2 x 300 + 10 x 20 = 500 + 600 + 200 = 1300
const LIVE = [
  { rfq_line_no: 1, unit_price: 100, total_price: 500, line_total: 500, declined: false },
  { rfq_line_no: 2, unit_price: 300, total_price: 600, line_total: 600, declined: false },
  { rfq_line_no: 3, unit_price: 20, total_price: 200, line_total: 200, declined: false },
];

test('N1 negotiating one line keeps the others and multiplies by quantity', () => {
  const p = planNegotiation(RFQ, LIVE, 1300, [{ lineNo: 1, unitPrice: 90 }]);
  assert.deepEqual(p.lines.map(l => [l.lineNo, l.unitPrice, l.lineTotal, l.negotiated]), [
    [1, 90, 450, true], [2, 300, 600, false], [3, 20, 200, false],
  ]);
  assert.equal(p.total, 1250); // 1300 - 500 + 450
});

test('N2 the header keeps what it carried beyond the lines (e.g. tax)', () => {
  // Live header 1417 = 1300 of lines + 117 tax; negotiating line 2 to 250 moves it by -100.
  const p = planNegotiation(RFQ, LIVE, 1417, [{ lineNo: 2, unitPrice: 250 }]);
  assert.equal(p.total, 1317);
});

test('N3 a declined line can be priced by negotiation', () => {
  const live = LIVE.map(l => (l.rfq_line_no === 3 ? { ...l, unit_price: 0, total_price: 0, line_total: 0, declined: true } : l));
  const p = planNegotiation(RFQ, live, 1100, [{ lineNo: 3, unitPrice: 15 }]);
  assert.equal(p.lines.find(l => l.lineNo === 3)!.lineTotal, 150);
  assert.equal(p.total, 1250);
});

test('N4 bad input is refused before anything is written', () => {
  const bad = [
    [{ lineNo: 9, unitPrice: 1 }],                                   // not a line of the RFQ
    [{ lineNo: 1, unitPrice: 1 }, { lineNo: 1, unitPrice: 2 }],      // twice
    [{ lineNo: 1, unitPrice: -5 }],                                  // negative
    [{ lineNo: 1, unitPrice: 'abc' }],                               // not a number
    [{ lineNo: 1.5, unitPrice: 1 }],                                 // not a line number
    [{ lineNo: 1, unitPrice: 1e15 }],                                // absurd
  ];
  for (const input of bad) assert.throws(() => planNegotiation(RFQ, LIVE, 1300, input), BadRequestException, JSON.stringify(input));
});
