/**
 * What a failed request tells the client (audit A3).
 *
 *   npm run test:api
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { DbError } from '../db/db.service';
import { errorResponse } from '../http-error';

const STDERR = 'psql:<stdin>:9: ERROR:  illegal PR status transition IN_HOD_REVIEW -> D365_PUSHED\n' +
  'CONTEXT:  PL/pgSQL function proc.fn_check_pr_transition() line 12 at RAISE\n';
const SQL = "BEGIN;\nSET LOCAL app.current_user_id = '11111111-1111-1111-1111-111111111111';\n" +
  "SET LOCAL app.user_role = 'procurement';\nUPDATE proc.purchase_requisitions SET status = 'D365_PUSHED';\nCOMMIT;";

test('E1 a database refusal shows only Postgres\' sentence', () => {
  const e = DbError.fromPsql(3, STDERR, SQL);
  const { status, body } = errorResponse(e, 'abcd1234');
  assert.equal(status, 500);
  assert.equal(body.message, 'illegal PR status transition IN_HOD_REVIEW -> D365_PUSHED');
  assert.equal(body.ref, 'abcd1234');
  const text = JSON.stringify(body);
  for (const leak of ['SET LOCAL', 'SQL was', 'current_user_id', 'psql', 'UPDATE proc', 'CONTEXT']) {
    assert.ok(!text.includes(leak), `response must not contain "${leak}"`);
  }
  // ...but the log still gets everything.
  assert.ok(e.detail.includes('SQL was') && e.detail.includes('SET LOCAL app.user_role'));
});

test('E2 a bug shows a fixed sentence and the reference', () => {
  const { status, body } = errorResponse(new Error('invalid uuid: x; secret internals'), 'ff00ff00');
  assert.equal(status, 500);
  assert.equal(body.message, 'Something went wrong on the server. Reference ff00ff00.');
  assert.ok(!JSON.stringify(body).includes('secret internals'));
});

test('E3 HttpExceptions pass through unchanged, structured bodies too', () => {
  const a = errorResponse(new BadRequestException('deadline must be 24 hours away'), 'r');
  assert.equal(a.status, 400);
  assert.equal(a.body.message, 'deadline must be 24 hours away');
  const b = errorResponse(new BadRequestException({ message: 'invalid config', errors: ['step x: bad'] }), 'r');
  assert.deepEqual(b.body.errors, ['step x: bad']);
  assert.equal(errorResponse(new ConflictException('already approved'), 'r').status, 409);
});

test('E4 express client errors keep their 4xx status', () => {
  const tooBig = Object.assign(new Error('request entity too large'), { status: 413, name: 'PayloadTooLargeError' });
  const r = errorResponse(tooBig, 'r');
  assert.equal(r.status, 413);
  assert.equal(r.body.message, 'request entity too large');
});

test('E5 psql output without an ERROR line still hides the SQL', () => {
  const e = DbError.fromPsql(2, 'could not connect to server', SQL);
  assert.equal(e.message, 'The database could not complete the request.');
});
