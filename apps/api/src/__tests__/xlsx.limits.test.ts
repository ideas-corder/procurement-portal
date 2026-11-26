/**
 * Reading an uploaded workbook cannot exhaust memory (audit A7: zip bomb).
 *
 *   npm run test:api
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildXlsx, readXlsx, unzip, zip, XlsxTooLargeError } from '../vendor-portal/xlsx';

const SMALL = { maxPartBytes: 1024 * 1024, maxTotalBytes: 2 * 1024 * 1024, maxEntries: 50 };

test('X1 a normal template still reads', () => {
  const buf = buildXlsx({ name: 'Quotation', rows: [['Line', 'Unit price'], [1, 1234.5]] });
  const sheet = readXlsx(buf);
  assert.equal(Number(sheet.rows[1][1]), 1234.5);
});

test('X2 a sheet that inflates to 50 MB is refused, not inflated', () => {
  // 50 MB of zeros deflates to ~50 KB – the classic bomb shape.
  const bomb = zip([{ name: 'xl/worksheets/sheet1.xml', data: Buffer.alloc(50 * 1024 * 1024) }]);
  assert.ok(bomb.length < 200 * 1024, `bomb is small on the wire (${bomb.length} bytes)`);
  assert.throws(() => readXlsx(bomb), XlsxTooLargeError);
});

test('X3 a lying declared size is still caught by the inflate cap', () => {
  const buf = zip([{ name: 'xl/worksheets/sheet1.xml', data: Buffer.alloc(5 * 1024 * 1024) }]);
  // Rewrite the central directory's uncompressed size to claim 100 bytes.
  const cd = buf.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  buf.writeUInt32LE(100, cd + 24);
  assert.throws(() => unzip(buf, undefined, SMALL), XlsxTooLargeError);
});

test('X4 entries nobody reads are never inflated', () => {
  const buf = zip([
    { name: 'xl/media/huge.bin', data: Buffer.alloc(5 * 1024 * 1024) },
    { name: 'xl/worksheets/sheet1.xml', data: Buffer.from('<worksheet/>') },
  ]);
  const parts = unzip(buf, new Set(['xl/worksheets/sheet1.xml']), SMALL);
  assert.equal(parts.size, 1);
  assert.ok(parts.has('xl/worksheets/sheet1.xml'));
});

test('X5 the total across wanted parts is capped too', () => {
  const part = Buffer.alloc(900 * 1024);
  const buf = zip([
    { name: 'a', data: part }, { name: 'b', data: part }, { name: 'c', data: part },
  ]);
  assert.throws(() => unzip(buf, undefined, SMALL), XlsxTooLargeError);
});
