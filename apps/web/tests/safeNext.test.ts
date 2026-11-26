// Where sign-in sends the user from `?next=` (audit A6: open redirect).
//
//   npm run test:web
//
// Inputs are what router.query.next holds, i.e. ALREADY URL-decoded once by Next.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { safeNext } from '../lib/safeNext';

test('N1 in-app paths are kept, with query and hash', () => {
  assert.equal(safeNext('/supplier/tenders'), '/supplier/tenders');
  assert.equal(safeNext('/supplier/tenders/abc?tab=mine#bid'), '/supplier/tenders/abc?tab=mine#bid');
  assert.equal(safeNext('/tenders?layout=table'), '/tenders?layout=table');
});

test('N2 anything that leaves the site falls back to the dashboard', () => {
  for (const bad of [
    '//evil.example',
    '/\\evil.example',
    '\\\\evil.example',
    '/\t/evil.example',          // what ?next=/%09/evil.example decodes to
    '/%09/evil.example',         // encoded twice in the link
    '/%5Cevil.example',          // encoded backslash
    '/%2F%2Fevil.example',       // decodes to ///evil.example
    '/\n/evil.example',
    'https://evil.example',
    'javascript:alert(1)',
    'evil.example',
    '',
    '%E0%A4%A',                  // malformed encoding
  ]) {
    assert.equal(safeNext(bad), '/dashboard', JSON.stringify(bad));
  }
});

test('N3 non-strings fall back (array from ?next=a&next=b, missing)', () => {
  assert.equal(safeNext(['/a', '/b']), '/dashboard');
  assert.equal(safeNext(undefined), '/dashboard');
  assert.equal(safeNext(undefined, '/supplier/tenders'), '/supplier/tenders');
});
