// Onboarding intake test suite — the pure, testable half of step 3.
//
// The submission and lookup paths are covered by the live probe (they need a
// database and the unique index to mean anything). What is tested HERE is the
// part that can be wrong without a database: the copy, the form metadata, and
// the category normaliser that decides what may be stored.
//
// Run with: node --test dist/__tests__/onboarding.test.js (after build)

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  OnboardingService,
  ONBOARDING_TITLE,
  ONBOARDING_SUBTITLE,
  ONBOARDING_PUBLIC_NOTICE,
  ONBOARDING_SUBMIT_SUCCESS,
  ONBOARDING_FIELDS,
  MAX_DOCUMENTS,
} from '../onboarding/onboarding.service';
import { DbService } from '../db/db.service';
import { LIGHT_ITEM_CATEGORY_IDS } from '@procurement/workflow-engine';

/** A DbService stand-in: records the query, returns whatever the test says. */
function dbReturning(rows: any[], rowCount = rows.length) {
  return {
    query: async () => ({ rows, rowCount }),
  } as unknown as DbService;
}

/**
 * A DbService stand-in that answers BOTH vocabularies correctly.
 *
 * The simple `dbReturning` returns one row set for every query, which is fine
 * until a test needs to distinguish them — and since migration 051 the
 * normaliser reads core.categories AND core.dimension_values in the same call,
 * so a test about "this is an item group, not a category" cannot be expressed
 * with a single-row-set mock. Returning the right rows per query is what lets
 * the rejection message be asserted honestly.
 */
function dbWithVocabularies(categories: any[], itemGroups: any[]) {
  return {
    query: async (sql: string) => {
      if (/FROM core\.categories/.test(sql)) {
        return { rows: categories, rowCount: categories.length };
      }
      if (/dimension_values/.test(sql)) {
        return { rows: itemGroups, rowCount: itemGroups.length };
      }
      return {
        rows: [{ id: 'i', reference: 'ONB-2026-00001', state: 'Submitted', submitted_at: 'n' }],
        rowCount: 1,
      };
    },
  } as unknown as DbService;
}

/** Stores nothing: the document upload itself is covered by the live e2e. */
const uploads: any[] = [];
const fakeAttachments = {
  uploadToParent: async (...args: any[]) => { uploads.push(args); return { attachment_id: 'a' }; },
} as any;

const svc = (rows: any[] = [], rowCount?: number) =>
  new OnboardingService(dbReturning(rows, rowCount), fakeAttachments);
const make = (db: DbService) => new OnboardingService(db, fakeAttachments);

/** One small valid PDF, the minimum the form needs. */
const PDF = { name: 'registration.pdf', type: '', data: Buffer.from('%PDF-1.4\n%%EOF\n', 'latin1') };
const DOCS = [PDF];
/** Everything a valid application needs; each test overrides what it probes. */
const VALID = {
  legalName: 'Acme', ntn: '1-1', contactEmail: 'a@b.co', contactPhone: '03001234567', categories: 'IT_HARDWARE',
};
/** A db that knows the categories and accepts the insert. */
const okDb = () => dbWithVocabularies(CATEGORY_ROWS, ITEM_GROUP_ROWS);

/**
 * What core.categories returns.
 *
 * Since migration 051 a vendor is mapped to a LINE category — the same
 * vocabulary the PR form and the admin categories screen use — not to a D365
 * item group. Fixtured rather than read live so the assertion is about the
 * service's behaviour, not about whatever the database currently contains.
 */
const CATEGORY_ROWS = [
  { code: 'IT_HARDWARE', name: 'IT hardware' },
  { code: 'OTHER', name: 'Other' },
  { code: 'OFFICE_SUPPLIES', name: 'Office supplies' },
  { code: 'PROFESSIONAL_SERVICES', name: 'Professional services' },
  { code: 'FACILITIES', name: 'Facilities / FM' },
];

/** The OTHER vocabulary, which must still be refused by name. */
const ITEM_GROUP_ROWS = [
  { code: 'IG-LAPTOP', name: 'Laptops & PCs' },
  { code: 'IG-OFC', name: 'Office Supplies' },
];

// ─── Copy ───────────────────────────────────────────────────────────────────

test('O1 the screen copy is the prototype\'s, verbatim', () => {
  assert.equal(ONBOARDING_TITLE, 'Vendor Onboarding');
  assert.equal(ONBOARDING_SUBTITLE, 'Apply to become an approved vendor');
  assert.equal(ONBOARDING_SUBMIT_SUCCESS, 'Vendor application submitted to Procurement for review.');
});

test('O2 the public-form notice keeps both of its claims', () => {
  // "no login required" is the load-bearing half: it is why this controller is
  // the only unguarded one. "validated by Procurement before vendor master
  // creation" is the promise that makes an application worth submitting at all.
  assert.match(ONBOARDING_PUBLIC_NOTICE, /public form/);
  assert.match(ONBOARDING_PUBLIC_NOTICE, /no login required/);
  assert.match(ONBOARDING_PUBLIC_NOTICE, /validated by Procurement before vendor master creation/);
});

test('O3 required: company, NTN, email, phone, categories and documents (user request 2026-12-15)', () => {
  const required = ONBOARDING_FIELDS.filter((f) => f.required).map((f) => f.key);
  assert.deepEqual(required, ['legalName', 'ntn', 'contactEmail', 'contactPhone', 'categories', 'documents']);
});

test('O4 the NTN field keeps the prototype\'s own label', () => {
  // "NTN / Tax ID", not "ntn" and not "NTN (tax ID)".
  assert.equal(ONBOARDING_FIELDS.find((f) => f.key === 'ntn')?.label, 'NTN / Tax ID');
  assert.equal(ONBOARDING_FIELDS.find((f) => f.key === 'legalName')?.label, 'Company name');
});

test('O5 the form exposes the REAL category vocabulary, not the prototype 3', async () => {
  // The vocabulary is the LINE CATEGORIES in core.categories — the same set the
  // admin categories screen edits and the same set a vendor is mapped to since
  // migration 051. Offering a different vocabulary here would let an applicant
  // apply with a value the vendor master could not store.
  const form = await svc(CATEGORY_ROWS).form();
  // "Other" is its own tick box with a name field, not a row in the list.
  assert.equal(form.categoryOptions.length, CATEGORY_ROWS.length - 1);
  assert.ok(!form.categoryOptions.some((o: any) => o.id === 'OTHER'));
  assert.equal(form.otherCode, 'OTHER');
  assert.equal(form.maxDocuments, 10);
  // The prototype offered "Office equipment", which is not a value anything in
  // this system recognises.
  assert.ok(!form.categoryOptions.some((o: any) => o.id === 'Office equipment'));
  assert.ok(form.categoryOptions.some((o: any) => o.id === 'OFFICE_SUPPLIES'));
  assert.ok(form.categoryOptions.every((o: any) => o.id && o.label && o.desc));
  // The trap that caused the original bug is now INVERTED. It used to be "a line
  // category must never appear in the vendor vocabulary", because the vendor
  // vocabulary was the D365 ItemGroup library. Migration 051 made the LINE
  // categories the vendor vocabulary — the original mismatch was that the public
  // form and the vendor master disagreed — so the guard is now that no D365 ITEM
  // GROUP leaks in, which is the mistake an operator would make next.
  assert.ok(
    !form.categoryOptions.some((o: any) => /^IG-/.test(String(o.id))),
    'a D365 item group leaked into the vendor line-category vocabulary',
  );
  assert.ok(
    form.categoryOptions.every((o: any) => LIGHT_ITEM_CATEGORY_IDS.includes(o.id)),
    'the public form and the vendor master must offer the SAME vocabulary — '
    + 'that mismatch is the bug this whole wave exists to close',
  );
});

// ─── Submission ─────────────────────────────────────────────────────────────

test('O6 a missing company name is refused with the prototype\'s wording', async () => {
  // NOT "legalName should be a string" — the applicant sees a form labelled
  // "Company name", so that is the word the error must use.
  await assert.rejects(() => make(okDb()).submit({ ...VALID, legalName: undefined }, DOCS), /Company name is required/);
});

test('O7 a missing NTN is refused with the prototype\'s wording', async () => {
  await assert.rejects(() => make(okDb()).submit({ ...VALID, ntn: undefined }, DOCS), /NTN \/ Tax ID is required/);
});

test('O8 whitespace-only input counts as missing, not as a value', async () => {
  // Without this, "   " would pass the truthiness check and be stored as a
  // company name of three spaces, which the unique index would never catch.
  await assert.rejects(() => make(okDb()).submit({ ...VALID, legalName: '   ' }, DOCS), /Company name is required/);
  await assert.rejects(() => make(okDb()).submit({ ...VALID, ntn: '\t\n ' }, DOCS), /NTN \/ Tax ID is required/);
});

test('O9 email is required, and a malformed one is refused', async () => {
  await assert.rejects(() => make(okDb()).submit({ ...VALID, contactEmail: '' }, DOCS), /Email is required/);
  for (const bad of ['not-an-email', 'a@b', 'a b@c.com', '@nope.pk', 'two@@at.pk']) {
    await assert.rejects(
      () => make(okDb()).submit({ ...VALID, contactEmail: bad }, DOCS),
      /Email is not a valid address/,
      `should refuse ${bad}`,
    );
  }
});

test('O10 an ordinary address is accepted, including the shapes a strict parser would miss', async () => {
  // Over-strict validation on a PUBLIC form rejects real applicants, which is
  // worse than accepting an odd-but-legal address.
  for (const good of ['a@b.co', 'first.last@sub.domain.pk', "o'brien@x.pk", 'a+tag@b.pk']) {
    await make(okDb()).submit({ ...VALID, contactEmail: good }, DOCS);
  }
});

test('O10b phone: required, exactly 11 digits starting 03', async () => {
  await assert.rejects(() => make(okDb()).submit({ ...VALID, contactPhone: '' }, DOCS), /Phone is required/);
  for (const bad of ['3402093883', '034020938831', '04402093883', '0340209388a', '+923402093883', '0340-209388']) {
    await assert.rejects(
      () => make(okDb()).submit({ ...VALID, contactPhone: bad }, DOCS),
      /Phone must be 11 digits/,
      `should refuse ${bad}`,
    );
  }
  await make(okDb()).submit({ ...VALID, contactPhone: '03402093883' }, DOCS);
});

test('O11 an unknown category is refused, and the message lists what is allowed', async () => {
  await assert.rejects(
    () => make(okDb()).submit({ ...VALID, categories: 'Underwater Basket Weaving' }, DOCS),
    /not a known line category/,
  );
  await assert.rejects(
    () => make(okDb()).submit({ ...VALID, categories: 'Nonsense' }, DOCS),
    /Allowed: IT_HARDWARE, OTHER, OFFICE_SUPPLIES, PROFESSIONAL_SERVICES, FACILITIES/,
  );
});

test('O11b a D365 item group is refused with the reason, not a bare "unknown"', async () => {
  await assert.rejects(
    () => make(okDb()).submit({ ...VALID, categories: 'IG-OFC' }, DOCS),
    /is a D365 item group, not a line category/,
  );
});

/** A db that records every query, so the INSERT's parameters can be read. */
function recordingDb() {
  const calls: any[] = [];
  const db = {
    query: async (sql: string, params?: any[]) => {
      calls.push({ sql, params });
      if (/FROM core\.categories/.test(sql)) return { rows: CATEGORY_ROWS, rowCount: CATEGORY_ROWS.length };
      if (/dimension_values/.test(sql)) return { rows: ITEM_GROUP_ROWS, rowCount: ITEM_GROUP_ROWS.length };
      return { rows: [{ id: 'i', reference: 'ONB-2026-00001', state: 'Submitted', submitted_at: 'n' }], rowCount: 1 };
    },
  } as unknown as DbService;
  const inserted = () => calls.filter((c) => /INSERT INTO core\.vendor_applications/.test(c.sql)).pop()?.params;
  return { db, calls, inserted };
}

test('O12 categories are stored as their real codes, not the labels typed', async () => {
  const r = recordingDb();
  await make(r.db).submit({ ...VALID, categories: 'Office supplies' }, DOCS);
  assert.equal(r.inserted()?.[5], 'OFFICE_SUPPLIES');
});

test('O13 several categories, as a list or comma separated, any case; duplicates dropped', async () => {
  const r = recordingDb();
  const s = make(r.db);
  await s.submit({ ...VALID, categories: ['it hardware', 'FACILITIES', 'IT_HARDWARE'] }, DOCS);
  assert.equal(r.inserted()?.[5], 'IT_HARDWARE,FACILITIES');
  await s.submit({ ...VALID, ntn: '1-2', categories: 'office_supplies, facilities' }, DOCS);
  assert.equal(r.inserted()?.[5], 'OFFICE_SUPPLIES,FACILITIES');
});

test('O13b at least one category is required', async () => {
  await assert.rejects(() => make(okDb()).submit({ ...VALID, categories: '' }, DOCS), /Select at least one category/);
  await assert.rejects(() => make(okDb()).submit({ ...VALID, categories: [] }, DOCS), /Select at least one category/);
});

test('O13c "Other": needs a name, letters and spaces only, max 50; stored beside the OTHER code', async () => {
  await assert.rejects(() => make(okDb()).submit({ ...VALID, categories: ['OTHER'] }, DOCS), /Write the name of your "Other" category/);
  for (const bad of ['Solar 2', 'Solar & Wind', '-Solar', 'x'.repeat(51)]) {
    await assert.rejects(
      () => make(okDb()).submit({ ...VALID, categories: ['OTHER'], otherCategory: bad }, DOCS),
      /letters and spaces only, max 50/,
      `should refuse ${bad}`,
    );
  }
  const r = recordingDb();
  await make(r.db).submit({ ...VALID, categories: ['IT_HARDWARE', 'OTHER'], otherCategory: 'Solar panels' }, DOCS);
  assert.equal(r.inserted()?.[5], 'IT_HARDWARE,OTHER');
  assert.equal(r.inserted()?.[6], 'Solar panels');
  // A name without ticking Other still counts as Other.
  await make(r.db).submit({ ...VALID, ntn: '1-3', categories: [], otherCategory: 'Catering' }, DOCS);
  assert.equal(r.inserted()?.[5], 'OTHER');
  // No Other: the typed name is not stored.
  await make(r.db).submit({ ...VALID, ntn: '1-4' }, DOCS);
  assert.equal(r.inserted()?.[6], null);
});

test('O13d documents: 1 to 10, PDF / JPG / PNG by their own bytes', async () => {
  await assert.rejects(() => make(okDb()).submit(VALID, []), /Upload at least one document/);
  await assert.rejects(
    () => make(okDb()).submit(VALID, Array.from({ length: MAX_DOCUMENTS + 1 }, (_, i) => ({ ...PDF, name: `d${i}.pdf` }))),
    /at most 10 documents/,
  );
  // A .pdf name on non-PDF bytes, and a type that is not allowed.
  await assert.rejects(() => make(okDb()).submit(VALID, [{ ...PDF, data: Buffer.from('MZ not a pdf') }]), /only PDF, JPG or PNG/);
  await assert.rejects(() => make(okDb()).submit(VALID, [{ ...PDF, name: 'x.exe' }]), /only PDF, JPG or PNG/);
  const png = { name: 'logo.png', type: '', data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]) };
  const jpg = { name: 'card.JPG', type: '', data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0]) };
  uploads.length = 0;
  await make(okDb()).submit(VALID, [PDF, png, jpg, { ...PDF }]);
  assert.equal(uploads.length, 4, 'every document is stored');
  assert.deepEqual(uploads.map((u) => u[0]), ['vendor_app', 'vendor_app', 'vendor_app', 'vendor_app']);
  assert.deepEqual(uploads.map((u) => u[7]), ['application/pdf', 'image/png', 'image/jpeg', 'application/pdf']);
  // Two files of the same name must not replace each other.
  assert.deepEqual(uploads.map((u) => u[6]), ['registration.pdf', 'logo.png', 'card.JPG', '2_registration.pdf']);
});

test('O13e a document that cannot be stored removes the application again', async () => {
  const r = recordingDb();
  const failing = { uploadToParent: async () => { throw new Error('disk full'); } } as any;
  await assert.rejects(() => new OnboardingService(r.db, failing).submit(VALID, DOCS), /disk full/);
  assert.ok(r.calls.some((c) => /DELETE FROM core\.vendor_applications/.test(c.sql)), 'the half-made application is deleted');
});

test('O14 the reference in the response is the ONE the database assigned', async () => {
  // The whole point of W4 §7. If this service ever generated a reference, the
  // applicant would be handed something that is not in the database.
  const db = {
    query: async (sql: string) => {
      if (/FROM core\.categories/.test(sql)) return { rows: CATEGORY_ROWS, rowCount: CATEGORY_ROWS.length };
      return { rows: [{ id: 'i', reference: 'ONB-2026-00442', state: 'Submitted', submitted_at: 'n' }], rowCount: 1 };
    },
  } as unknown as DbService;
  const r = await make(db).submit(VALID, DOCS);
  assert.equal(r.reference, 'ONB-2026-00442');
  assert.equal(r.state, 'Submitted');
  assert.equal(r.message, ONBOARDING_SUBMIT_SUCCESS);
  assert.equal(r.statusUrl, '/onboarding/applications/ONB-2026-00442');
});

test('O15 a duplicate LIVE NTN becomes a 409 that leaks nothing', async () => {
  // rowCount 0 with ON CONFLICT DO NOTHING is the duplicate signal. The message
  // must not include the reference or anything about the existing application:
  // this endpoint is public.
  const db = {
    query: async (sql: string) => {
      if (/FROM core\.categories/.test(sql)) return { rows: CATEGORY_ROWS, rowCount: CATEGORY_ROWS.length };
      return { rows: [], rowCount: 0 };
    },
  } as unknown as DbService;
  await assert.rejects(
    () => make(db).submit(VALID, DOCS),
    (e: any) => {
      assert.equal(e.constructor.name, 'ConflictException');
      assert.match(e.message, /already under review/i);
      assert.doesNotMatch(e.message, /ONB-/);
      return true;
    },
  );
});

// ─── Status lookup ──────────────────────────────────────────────────────────

test('O16 a reference alone is refused — the second factor is not optional', async () => {
  // core.seq_vendor_app_ref is SEQUENTIAL by design, so every reference is
  // guessable. Without the email check, ONB-2026-00001..N is a directory of
  // every applicant's company name, NTN and contact email.
  await assert.rejects(
    () => svc([]).status('ONB-2026-00001', null),
    /email address you applied with/i,
  );
  await assert.rejects(
    () => svc([]).status('ONB-2026-00001', '   '),
    /email address you applied with/i,
  );
});

test('O17 a reference with no email match is a 404, not a 403', async () => {
  // A 403 would confirm the reference exists, which is the leak the email check
  // exists to prevent.
  await assert.rejects(
    () => svc([]).status('ONB-2026-00001', 'attacker@evil.test'),
    (e: any) => {
      assert.equal(e.constructor.name, 'NotFoundException');
      assert.doesNotMatch(e.message, /exists|forbidden|unauthor/i);
      return true;
    },
  );
});

test('O18 the status response is a SUBSET — no PII is echoed back', async () => {
  const r = await svc([{
    reference: 'ONB-2026-00001', state: 'Submitted', submitted_at: 'n', reviewed_at: null,
    decision_note: null, reference_note: null,
  }]).status('ONB-2026-00001', 'a@b.co');
  const body = JSON.stringify(r);
  // If these ever come back, the email check is protecting nothing.
  for (const pii of ['legal_name', 'legalName', 'ntn', 'contact_email', 'contactEmail', 'contact_name']) {
    assert.ok(!(pii in r), `${pii} must not be in the status response`);
    assert.doesNotMatch(body, new RegExp(pii), `${pii} leaked into the response body`);
  }
  assert.equal(r.reference, 'ONB-2026-00001');
  assert.equal(r.state, 'Submitted');
  assert.equal(r.pending, true);
});

test('O19 decision_note IS returned — it is the note written FOR the applicant', async () => {
  const r = await svc([{
    reference: 'ONB-2026-00001', state: 'Rejected', submitted_at: 'n', reviewed_at: 'later',
    decision_note: 'Tax registration could not be verified', reference_note: null,
  }]).status('ONB-2026-00001', 'a@b.co');
  assert.equal(r.decisionNote, 'Tax registration could not be verified');
  assert.equal(r.pending, false, 'Rejected is not pending');
});

test('O20 pending tracks the two live states', async () => {
  for (const [state, pending] of [['Submitted', true], ['Under_Review', true], ['Approved', false], ['Rejected', false]] as const) {
    const r = await svc([{
      reference: 'ONB-2026-00001', state, submitted_at: 'n', reviewed_at: null,
      decision_note: null, reference_note: null,
    }]).status('ONB-2026-00001', 'a@b.co');
    assert.equal(r.pending, pending, `${state} -> pending ${pending}`);
  }
});
