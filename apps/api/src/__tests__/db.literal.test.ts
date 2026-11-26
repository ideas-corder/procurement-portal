/**
 * How a parameter becomes SQL text (DbService sends statements to `psql -f -`).
 *
 *   npm run test:api
 *
 * Audit A1 (2026-11): a NUL byte ended psql's line inside a string literal, so
 * the rest of the value ran as SQL and psql commands; and a `'` inside an array
 * element ended the array literal early. Both are refused / escaped now.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BadRequestException } from '@nestjs/common';
import { literalize, sqlText } from '../db/db.service';
import { hasNul } from '../nul-guard.interceptor';

test('L1 ordinary values are unchanged', () => {
  assert.equal(literalize('hello'), `'hello'`);
  assert.equal(literalize(`it's`), `'it''s'`);
  assert.equal(literalize('back\\slash'), `'back\\slash'`);
  assert.equal(literalize(42), '42');
  assert.equal(literalize(true), 'true');
  assert.equal(literalize(null), 'NULL');
  assert.equal(literalize(undefined), 'NULL');
  assert.equal(literalize(new Date('2026-01-02T03:04:05.000Z')), `'2026-01-02T03:04:05.000Z'`);
});

test('L2 a NUL character is refused with a 400, never passed to psql', () => {
  assert.throws(() => literalize("x\0'; SELECT 1; \\! id\n'"), BadRequestException);
  assert.throws(() => sqlText('a\0b'), BadRequestException);
  assert.throws(() => literalize(['ok', 'bad\0']), BadRequestException);
});

test('L3 a quote inside an array element stays inside the literal', () => {
  assert.equal(literalize(["O'Brien", 'plain']), `'{"O''Brien","plain"}'`);
  assert.equal(literalize(['a"b', 'c\\d']), `'{"a\\"b","c\\\\d"}'`);
  assert.equal(literalize([1, null, true]), `'{1,NULL,true}'`);
  assert.equal(literalize([]), `'{}'`);
});

test('L4 the request guard finds a NUL anywhere in a body, but not in binary', () => {
  assert.equal(hasNul({ email: 'a@b.pk', lines: [{ remarks: 'fine' }] }), false);
  assert.equal(hasNul({ email: 'a\0@b.pk' }), true);
  assert.equal(hasNul({ lines: [{ remarks: 'x', notes: ['y', 'z\0'] }] }), true);
  assert.equal(hasNul({ ['k\0']: 1 }), true);
  assert.equal(hasNul(Buffer.from([0, 1, 2])), false);
  assert.equal(hasNul(undefined), false);
});
