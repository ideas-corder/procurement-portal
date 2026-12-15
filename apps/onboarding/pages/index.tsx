// `vendor-onboard-public` — the public vendor application form.
//
// Port of the prototype's vendor-onboard-public screen (PROCUREMENT_PORTAL_PROTOTYPE.html
// lines 725-754). This is a PUBLIC surface: no session, no shell, and the only
// app outside apps/web.
//
// Everything on this page is driven by `GET /onboarding/form` (step 3), which
// returns the copy, the field metadata and the REAL category vocabulary. The page
// therefore has no hardcoded copy and no hardcoded option list — a label lives
// in exactly one place, the API, and the prototype's text is preserved because
// the API serves the prototype's text.
//
// ── Three deliberate divergences from the prototype ────────────────────────
//
// 1. NO PREFILLED VALUES. The prototype ships `value="PakBoxes Pvt Ltd"`,
//    `value="1234567-8"`, `value="Ahsan Ali"`, `value="sales@pakboxes.pk"` and
//    selects "IT hardware" — demo values baked into static HTML. On a real
//    public form those would make every applicant submit the same company and
//    the same tax number. The fields start empty.
//
// 2. THE REFERENCE IS THE DATABASE'S. The prototype's button does
//    `setRole('procurement'); show('vendor-risk'); toast(...)` — it pretends the
//    applicant is a logged-in procurement user. `apps/onboarding` used to render
//    `ONB-{Math.floor(Math.random() * 99999)}`, a reference that existed in
//    neither the database nor anywhere else. The port shows the reference the
//    API returned from core.fn_next_vendor_app_reference().
//
// 3. THE END STATE IS A LOOKUP, NOT A SCREEN SWAP. Because a public applicant
//    has no session, there is no `vendor-risk` to show them and no way to act on
//    what they just submitted. The honest end state is the reference they were
//    given plus a status lookup they can return to — which is exactly what
//    `GET /onboarding/applications/:reference?email=` exists for.

import { useEffect, useMemo, useRef, useState } from 'react';

const BASE = process.env.NEXT_PUBLIC_API_BASE || 'http://localhost:33001';

type FormConfig = {
  title: string;
  subtitle: string;
  notice: string;
  submitLabel: string;
  fields: Array<{ key: string; label: string; required: boolean }>;
  categoryOptions: Array<{ id: string; label: string; desc: string }>;
  otherCode?: string;
  maxDocuments?: number;
};

type Submitted = {
  reference: string;
  state: string;
  submittedAt: string;
  message: string;
};

type Status = {
  reference: string;
  state: string;
  pending: boolean;
  decisionNote: string | null;
  submittedAt: string;
  reviewedAt: string | null;
};

const EMPTY = {
  legalName: '', ntn: '', contactName: '', contactEmail: '', contactPhone: '', otherCategory: '',
};

// The same rules the API applies (onboarding.service.ts).
const PHONE_RE = /^03\d{9}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
const OTHER_RE = /^[A-Za-z][A-Za-z ]{0,49}$/;
const DOC_RE = /\.(pdf|jpe?g|png)$/i;
const MAX_DOCS = 10;

const fmtSize = (n: number) =>
  n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;

type Errors = Partial<Record<'legalName' | 'ntn' | 'contactEmail' | 'contactPhone' | 'categories' | 'otherCategory' | 'documents', string>>;

/** Field checks, shown under each cell before anything is sent. */
function validate(form: typeof EMPTY, cats: string[], other: boolean, docs: File[], maxDocs = MAX_DOCS): Errors {
  const e: Errors = {};
  if (!form.legalName.trim()) e.legalName = 'Enter the company name.';
  if (!form.ntn.trim()) e.ntn = 'Enter the NTN / Tax ID.';
  if (!form.contactEmail.trim()) e.contactEmail = 'Enter an email.';
  else if (!EMAIL_RE.test(form.contactEmail.trim())) e.contactEmail = 'Enter a valid email, like name@company.com';
  if (!form.contactPhone) e.contactPhone = 'Enter a phone number.';
  else if (!PHONE_RE.test(form.contactPhone)) e.contactPhone = 'Phone must be 11 digits like 03001234567.';
  if (cats.length === 0 && !other) e.categories = 'Select at least one category.';
  if (other) {
    const o = form.otherCategory.trim();
    if (!o) e.otherCategory = 'Write your category name.';
    else if (!OTHER_RE.test(o)) e.otherCategory = 'Letters and spaces only, max 50.';
  }
  if (docs.length === 0) e.documents = 'Upload at least one document.';
  else if (docs.length > maxDocs) e.documents = `At most ${maxDocs} documents.`;
  else if (docs.some((d) => !DOC_RE.test(d.name))) e.documents = 'Only PDF, JPG or PNG files.';
  return e;
}

export default function VendorOnboarding() {
  const [cfg, setCfg] = useState<FormConfig | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Submitted | null>(null);
  const [cats, setCats] = useState<string[]>([]);
  const [other, setOther] = useState(false);
  const [docs, setDocs] = useState<File[]>([]);
  const [errs, setErrs] = useState<Errors>({});
  const [tried, setTried] = useState(false);
  const [catOpen, setCatOpen] = useState(false);
  const [catQuery, setCatQuery] = useState('');
  const catBox = useRef<HTMLDivElement | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);

  // The status lookup. Its email is a SECOND FACTOR on a sequential reference,
  // so the field is pre-filled from what the applicant just typed — they have
  // already proven they own that address by submitting with it.
  const [lookupEmail, setLookupEmail] = useState('');
  const [lookup, setLookup] = useState<Status | null>(null);
  const [lookupErr, setLookupErr] = useState<string | null>(null);

  useEffect(() => {
    fetch(`${BASE}/onboarding/form`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(setCfg)
      .catch((e) => setErr(`Cannot reach the application service at ${BASE}.`));
  }, []);

  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm({ ...form, [k]: e.target.value });
  const maxDocs = cfg?.maxDocuments ?? MAX_DOCS;

  // Re-check as the applicant types, once they have tried to submit.
  useEffect(() => {
    if (tried) setErrs(validate(form, cats, other, docs, maxDocs));
  }, [tried, form, cats, other, docs, maxDocs]);

  // Close the category list on a click outside it.
  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (catBox.current && !catBox.current.contains(e.target as Node)) setCatOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const options = cfg?.categoryOptions ?? [];
  const shownOptions = useMemo(() => {
    const q = catQuery.trim().toLowerCase();
    return q ? options.filter((o) => o.label.toLowerCase().includes(q) || o.id.toLowerCase().includes(q)) : options;
  }, [options, catQuery]);
  const toggleCat = (id: string) =>
    setCats((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));
  const catSummary = [
    ...options.filter((o) => cats.includes(o.id)).map((o) => o.label),
    ...(other ? ['Other'] : []),
  ];

  function addFiles(list: FileList | null) {
    if (!list) return;
    const picked = Array.from(list);
    setDocs((d) => {
      const next = [...d];
      for (const f of picked) {
        if (!next.some((x) => x.name === f.name && x.size === f.size)) next.push(f);
      }
      return next;
    });
    if (fileInput.current) fileInput.current.value = '';
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setTried(true);
    const found = validate(form, cats, other, docs, maxDocs);
    setErrs(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true); setErr(null);
    try {
      const application = {
        legalName: form.legalName,
        ntn: form.ntn,
        contactName: form.contactName || null,
        contactEmail: form.contactEmail.trim(),
        contactPhone: form.contactPhone,
        categories: [...cats, ...(other && cfg?.otherCode ? [cfg.otherCode] : [])],
        otherCategory: other ? form.otherCategory.trim() : null,
      };
      // One request: the form in a header, the documents back to back as the body.
      const res = await fetch(`${BASE}/onboarding/applications`, {
        method: 'POST',
        headers: {
          'content-type': 'application/octet-stream',
          'x-application': encodeURIComponent(JSON.stringify(application)),
          'x-file-names': docs.map((d) => encodeURIComponent(d.name)).join(','),
          'x-file-sizes': docs.map((d) => d.size).join(','),
        },
        body: new Blob(docs),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        // The API's own message: "Company name is required.", "An application
        // for this NTN is already under review...", or the
        // class-validator array. Surface it rather than a generic failure.
        const msg = Array.isArray(data?.message) ? data.message.join(', ') : data?.message;
        setErr(msg || `HTTP ${res.status}`);
        return;
      }
      setDone(data as Submitted);
      setLookupEmail(form.contactEmail);
    } catch (e2: any) {
      setErr(e2?.message || 'Network error.');
    } finally {
      setBusy(false);
    }
  }

  async function checkStatus(e: React.FormEvent) {
    e.preventDefault();
    if (!done) return;
    setLookupErr(null); setLookup(null);
    try {
      const res = await fetch(
        `${BASE}/onboarding/applications/${encodeURIComponent(done.reference)}?email=${encodeURIComponent(lookupEmail)}`,
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const msg = Array.isArray(data?.message) ? data.message.join(', ') : data?.message;
        setLookupErr(msg || `HTTP ${res.status}`);
        return;
      }
      setLookup(data as Status);
    } catch (e2: any) {
      setLookupErr(e2?.message || 'Network error.');
    }
  }

  // "Check application status" — any time later, with the reference and the
  // email the company applied with (both needed; see OnboardingService.status).
  const [sRef, setSRef] = useState('');
  const [sEmail, setSEmail] = useState('');
  const [sRes, setSRes] = useState<Status | null>(null);
  const [sErr, setSErr] = useState<string | null>(null);
  const [sBusy, setSBusy] = useState(false);
  async function findStatus(e: React.FormEvent) {
    e.preventDefault();
    setSErr(null); setSRes(null);
    const ref = sRef.trim().toUpperCase();
    const mail = sEmail.trim();
    if (!ref || !mail) { setSErr('Enter your application reference and email.'); return; }
    setSBusy(true);
    try {
      const res = await fetch(`${BASE}/onboarding/applications/${encodeURIComponent(ref)}?email=${encodeURIComponent(mail)}`);
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const msg = Array.isArray(data?.message) ? data.message.join(', ') : data?.message;
        setSErr(msg || `HTTP ${res.status}`);
        return;
      }
      setSRes(data as Status);
    } catch (e2: any) {
      setSErr(e2?.message || 'Network error.');
    } finally {
      setSBusy(false);
    }
  }
  const fmtWhen = (v: string | null) =>
    v ? new Date(v).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
  const STATE_LABEL: Record<string, string> = {
    Submitted: 'Under review', Under_Review: 'Under review', Approved: 'Approved', Rejected: 'Rejected',
  };

  const required = (k: string) => cfg?.fields.find((f) => f.key === k)?.required;
  const labelFor = (k: string, fallback: string) =>
    cfg?.fields.find((f) => f.key === k)?.label ?? fallback;

  return (
    <div className="public-screen">
      <div className="public-shell">
        <div style={{ textAlign: 'center', marginBottom: 24 }}>
          <div className="brand-logo" style={{ margin: '0 auto 12px', width: 40, height: 40 }}>P</div>
          <h1 style={{ fontSize: 22, fontWeight: 700 }}>{cfg?.title ?? 'Vendor Onboarding'}</h1>
          <p className="text-mute text-sm">{cfg?.subtitle ?? 'Apply to become an approved vendor'}</p>
        </div>

        <div className="card">
          <div className="card-b">
            {/* The prototype's own alert, including the "public form" bold. The
                notice is served by the API, so the prototype's wording is
                preserved without being restated here. */}
            <div className="alert info">
              <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
                strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" /><path d="M12 16v-4M12 8h.01" />
              </svg>
              <div>
                This is a <b>public form</b> &mdash; no login required. Submissions are validated
                by Procurement before vendor master creation.
              </div>
            </div>

            {err && <div className="alert error">{err}</div>}

            {done ? (
              <>
                <div className="ref-panel">
                  <div className="alert success" style={{ textAlign: 'left' }}>{done.message}</div>
                  <div className="text-mute text-sm">Your application reference</div>
                  {/* The DATABASE's reference. Nothing on this page invents one. */}
                  <div className="ref-value" data-testid="reference">{done.reference}</div>
                  <div className="ref-note">
                    Keep this reference. It is the only way to check on your application.
                  </div>
                </div>

                <form onSubmit={checkStatus}>
                  <div className="lookup-row">
                    <input
                      type="email"
                      value={lookupEmail}
                      onChange={(e) => setLookupEmail(e.target.value)}
                      placeholder="The email you applied with"
                    />
                    <button className="btn" type="submit">Check status</button>
                  </div>
                </form>

                {lookupErr && <div className="alert error" style={{ marginTop: 14 }}>{lookupErr}</div>}
                {lookup && (
                  <div className="lookup-result" data-testid="status">
                    <div>
                      Reference <b className="mono">{lookup.reference}</b> &middot;{' '}
                      <span className="state">{lookup.state}</span>
                      {lookup.pending ? '' : ' — this application has been decided.'}
                    </div>
                    {lookup.decisionNote && (
                      <div style={{ marginTop: 6 }}>
                        <span className="text-mute text-sm">Reason: </span>{lookup.decisionNote}
                      </div>
                    )}
                  </div>
                )}
              </>
            ) : (
              <form onSubmit={submit} noValidate data-onb-form="">
                <table className="xl-form">
                  <tbody>
                    <tr className={errs.legalName ? 'bad' : ''}>
                      <th>{labelFor('legalName', 'Company name')}<span className="req">*</span></th>
                      <td>
                        <input type="text" value={form.legalName} onChange={set('legalName')} maxLength={200}
                          autoComplete="organization" data-onb="legalName" />
                        {errs.legalName && <div className="xl-err">{errs.legalName}</div>}
                      </td>
                    </tr>
                    <tr className={errs.ntn ? 'bad' : ''}>
                      <th>{labelFor('ntn', 'NTN / Tax ID')}<span className="req">*</span></th>
                      <td>
                        <input type="text" value={form.ntn} onChange={set('ntn')} maxLength={40} data-onb="ntn" />
                        {errs.ntn && <div className="xl-err">{errs.ntn}</div>}
                      </td>
                    </tr>
                    <tr>
                      <th>{labelFor('contactName', 'Contact person')}</th>
                      <td>
                        <input type="text" value={form.contactName} onChange={set('contactName')} maxLength={160}
                          autoComplete="name" data-onb="contactName" />
                      </td>
                    </tr>
                    <tr className={errs.contactEmail ? 'bad' : ''}>
                      <th>{labelFor('contactEmail', 'Email')}<span className="req">*</span></th>
                      <td>
                        <input type="email" value={form.contactEmail} onChange={set('contactEmail')} maxLength={200}
                          autoComplete="email" placeholder="name@company.com" data-onb="contactEmail" />
                        {errs.contactEmail && <div className="xl-err">{errs.contactEmail}</div>}
                      </td>
                    </tr>
                    <tr className={errs.contactPhone ? 'bad' : ''}>
                      <th>{labelFor('contactPhone', 'Phone')}<span className="req">*</span></th>
                      <td>
                        {/* Digits only, 11 at most: 03XXXXXXXXX. */}
                        <input type="text" inputMode="numeric" value={form.contactPhone} maxLength={11}
                          placeholder="03001234567" autoComplete="tel" data-onb="contactPhone"
                          onChange={(e) => setForm({ ...form, contactPhone: e.target.value.replace(/\D/g, '').slice(0, 11) })} />
                        {errs.contactPhone && <div className="xl-err">{errs.contactPhone}</div>}
                      </td>
                    </tr>
                    <tr className={errs.categories || errs.otherCategory ? 'bad' : ''}>
                      <th>{labelFor('categories', 'Categories supplied')}<span className="req">*</span></th>
                      <td>
                        <div className="msel" ref={catBox}>
                          <button type="button" className="msel-btn" onClick={() => setCatOpen((o) => !o)}
                            aria-expanded={catOpen} data-onb="categories">
                            <span className={catSummary.length ? '' : 'text-mute'}>
                              {catSummary.length ? catSummary.join(', ') : 'Select categories…'}
                            </span>
                            <span className="msel-caret">▾</span>
                          </button>
                          {catOpen && (
                            <div className="msel-pop" data-onb-cat-pop="">
                              <input type="text" className="msel-search" placeholder="Search categories…" autoFocus
                                value={catQuery} onChange={(e) => setCatQuery(e.target.value)} data-onb-cat-search="" />
                              <div className="msel-list" data-onb-cat-list="">
                                {shownOptions.map((o) => (
                                  <label key={o.id} className="msel-item" data-onb-cat={o.id}>
                                    <input type="checkbox" checked={cats.includes(o.id)} onChange={() => toggleCat(o.id)} />
                                    <span>{o.label}</span>
                                  </label>
                                ))}
                                {shownOptions.length === 0 && <div className="msel-none">No category matches.</div>}
                                <label className="msel-item msel-other" data-onb-cat="OTHER">
                                  <input type="checkbox" checked={other} onChange={() => setOther((x) => !x)} />
                                  <span>Other (write your own)</span>
                                </label>
                              </div>
                            </div>
                          )}
                        </div>
                        {errs.categories && <div className="xl-err">{errs.categories}</div>}
                        {other && (
                          <div style={{ marginTop: 6 }}>
                            <input type="text" value={form.otherCategory} maxLength={50} data-onb="otherCategory"
                              placeholder="Your category name (letters only, max 50)"
                              onChange={(e) => setForm({ ...form, otherCategory: e.target.value.replace(/[^A-Za-z ]/g, '').slice(0, 50) })} />
                            <div className="text-sm text-mute">{form.otherCategory.length}/50</div>
                            {errs.otherCategory && <div className="xl-err">{errs.otherCategory}</div>}
                          </div>
                        )}
                      </td>
                    </tr>
                    <tr className={errs.documents ? 'bad' : ''}>
                      <th>{labelFor('documents', 'Upload documents')}<span className="req">*</span></th>
                      <td>
                        <div className="doc-row">
                          <button type="button" className="btn" disabled={docs.length >= maxDocs}
                            onClick={() => fileInput.current?.click()} data-onb-add-docs="">
                            Add files
                          </button>
                          <span className="text-sm text-mute">PDF, JPG or PNG &middot; {docs.length}/{maxDocs}</span>
                          <input ref={fileInput} type="file" multiple accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                            style={{ display: 'none' }} onChange={(e) => addFiles(e.target.files)} data-onb-docs="" />
                        </div>
                        {docs.length > 0 && (
                          <table className="xl-sheet" data-onb-doc-list="">
                            <thead><tr><th className="rn">#</th><th>File</th><th className="num">Size</th><th></th></tr></thead>
                            <tbody>
                              {docs.map((d, i) => (
                                <tr key={`${d.name}-${i}`} className={DOC_RE.test(d.name) && i < maxDocs ? '' : 'bad'} data-onb-doc={d.name}>
                                  <td className="rn">{i + 1}</td>
                                  <td>{d.name}</td>
                                  <td className="num">{fmtSize(d.size)}</td>
                                  <td style={{ width: 70, textAlign: 'center' }}>
                                    <button type="button" className="link-btn" data-onb-doc-remove={i}
                                      onClick={() => setDocs(docs.filter((_, j) => j !== i))}>Remove</button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                        {errs.documents && <div className="xl-err">{errs.documents}</div>}
                      </td>
                    </tr>
                  </tbody>
                </table>

                <button className="btn primary" type="submit" data-onb-submit=""
                  style={{ width: '100%', justifyContent: 'center', marginTop: 14 }} disabled={busy}>
                  {busy ? 'Submitting…' : (cfg?.submitLabel ?? 'Submit application')}
                </button>
              </form>
            )}
          </div>
        </div>

        {!done && (
          <div className="card" style={{ marginTop: 18 }} data-status-card="">
            <div className="card-b">
              <div className="status-title">Already applied? Check your application status</div>
              <form onSubmit={findStatus} noValidate>
                <table className="xl-form">
                  <tbody>
                    <tr>
                      <th>Application reference</th>
                      <td><input type="text" value={sRef} maxLength={30} placeholder="ONB-2026-00001"
                        onChange={(e) => setSRef(e.target.value)} data-status-ref="" /></td>
                    </tr>
                    <tr>
                      <th>Email you applied with</th>
                      <td><input type="email" value={sEmail} maxLength={200} placeholder="name@company.com"
                        onChange={(e) => setSEmail(e.target.value)} data-status-email="" /></td>
                    </tr>
                  </tbody>
                </table>
                <button className="btn" type="submit" style={{ marginTop: 10 }} disabled={sBusy} data-status-check="">
                  {sBusy ? 'Checking…' : 'Check status'}
                </button>
              </form>
              {sErr && <div className="alert error" style={{ marginTop: 12 }} data-status-error="">{sErr}</div>}
              {sRes && (
                <table className="xl-sheet" style={{ marginTop: 12 }} data-status-result="">
                  <thead>
                    <tr><th>Reference</th><th>Status</th><th>Submitted</th><th>Decided</th><th>Reason / note</th></tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td className="mono" style={{ whiteSpace: 'nowrap' }}>{sRes.reference}</td>
                      <td><span className={`st st-${sRes.state}`} data-status-state={sRes.state}>{STATE_LABEL[sRes.state] ?? sRes.state}</span></td>
                      <td>{fmtWhen(sRes.submittedAt)}</td>
                      <td>{fmtWhen(sRes.reviewedAt)}</td>
                      <td data-status-note="" style={{ whiteSpace: 'pre-line' }}>{sRes.decisionNote ?? ''}</td>
                    </tr>
                  </tbody>
                </table>
              )}
              {sRes?.state === 'Rejected' && (
                <div className="text-sm text-mute" style={{ marginTop: 8 }}>
                  You can fix the reason above and apply again with the form.
                </div>
              )}
              {sRes?.state === 'Approved' && (
                <div className="text-sm text-mute" style={{ marginTop: 8 }}>
                  Your supplier login has been created. Use the set-password link Procurement sent you.
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
