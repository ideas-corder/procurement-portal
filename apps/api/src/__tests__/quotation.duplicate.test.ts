/**
 * A second simultaneous write of the same bid version becomes a 409 (audit A8).
 *
 *   npm run test:api
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConflictException } from '@nestjs/common';
import { DbError } from '../db/db.service';
import { duplicateVersionTo409 } from '../sourcing/quotation.service';

test('D1 the unique-version refusal becomes a 409 with a plain message', () => {
  const e = DbError.fromPsql(3,
    'ERROR:  duplicate key value violates unique constraint "uq_quotations_rfq_vendor_version"\nDETAIL:  Key (...) already exists.',
    'INSERT ...');
  assert.throws(() => duplicateVersionTo409(e), (x: any) => x instanceof ConflictException && /just submitted/.test(x.message));
});

test('D2 any other failure passes through unchanged', () => {
  const other = DbError.fromPsql(3, 'ERROR:  numeric field overflow', 'INSERT ...');
  assert.throws(() => duplicateVersionTo409(other), (x: any) => x === other);
});
