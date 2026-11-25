/**
 * The psql --csv reader: a quoted cell may hold line breaks.
 *
 *   npm run test:api
 *
 * The reader used to split the output on '\n' before parsing, so a tender
 * whose description had several lines was cut into broken rows and every
 * later column landed in the wrong field (GET /tenders/overview and the public
 * board then failed with "json(...).map is not a function").
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv } from '../db/db.service';

test('C1 a quoted cell keeps its line breaks and the row stays whole', () => {
  const out = 'id,notes,lines\n1,"first line\nsecond, with comma\n\nafter a blank line","[{""a"":1}]"\n2,plain,[]\n';
  const r = parseCsv(out);
  assert.equal(r.length, 3); // header and two rows; the final newline adds nothing
  assert.deepEqual(r[0], ['id', 'notes', 'lines']);
  assert.deepEqual(r[1], ['1', 'first line\nsecond, with comma\n\nafter a blank line', '[{"a":1}]']);
  assert.deepEqual(r[2], ['2', 'plain', '[]']);
});

test('C2 doubled quotes and empty cells', () => {
  const r = parseCsv('a,b,c\n"say ""hi""",,""');
  assert.deepEqual(r[1], ['say "hi"', '', '']);
});

test('C3 empty output gives no records', () => {
  assert.deepEqual(parseCsv(''), []);
});
