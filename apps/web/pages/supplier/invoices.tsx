// `/supplier/invoices` — My invoices: upload an invoice against a PO number and
// see the invoices already uploaded.
//
// Rules (checked here and again by the API): PO number PO-#########, invoice
// number unique, PDF only, amount above 0. The same PO may carry several
// invoices; the same PO with the same amount only shows a warning.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import Shell from '../../components/Shell';
import { api, uploadFile } from '../../lib/api';
import { type Invoice, INVOICE_NO_RE, InvoiceTable, PO_RE, fmtAmount } from '../../components/invoices';
import { useSession } from '../../lib/session';

const AMOUNT_RE = /^\d{1,13}(\.\d{1,2})?$/;

const cleanAmount = (s: string) => s.trim().replace(/,/g, '');

export default function SupplierInvoices() {
  const router = useRouter();
  const { session, ready } = useSession();
  const [list, setList] = useState<Invoice[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [po, setPo] = useState('');
  const [no, setNo] = useState('');
  const [amount, setAmount] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ok, setOk] = useState<string | null>(null);
  const [serverWarn, setServerWarn] = useState<string | null>(null);
  const [formErr, setFormErr] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // Editing the form again clears the last upload's messages.
  const edit = <T,>(set: (v: T) => void) => (v: T) => { set(v); setOk(null); setServerWarn(null); setFormErr(null); };

  const load = () => api.get<{ invoices: Invoice[] }>('/supplier/invoices')
    .then(r => setList(r.data.invoices)).catch(e => setErr(e.message));

  useEffect(() => {
    if (!ready) return;
    if (!session) { router.replace('/?next=%2Fsupplier%2Finvoices'); return; }
    load();
  }, [ready, session]); // eslint-disable-line react-hooks/exhaustive-deps

  const poN = po.trim().toUpperCase();
  const amt = cleanAmount(amount);
  const errors = {
    po: !poN ? 'Required' : !PO_RE.test(poN) ? 'Format: PO-000155563' : null,
    no: !no.trim() ? 'Required'
      : !INVOICE_NO_RE.test(no.trim()) ? 'Letters, digits and / - _ . only'
      : list?.some(i => i.invoiceNumber.trim().toUpperCase() === no.trim().toUpperCase()) ? 'This invoice number is already used' : null,
    amount: !amt ? 'Required' : !AMOUNT_RE.test(amt) || !(Number(amt) > 0) ? 'Enter an amount above 0' : null,
    file: !file ? 'Required'
      : !(file.type === 'application/pdf' && /\.pdf$/i.test(file.name)) ? 'PDF only' : null,
  };
  const valid = !errors.po && !errors.no && !errors.amount && !errors.file;

  // Same PO + same amount: warn, never block.
  const sameAmount = useMemo(() => {
    if (!list || errors.po || errors.amount) return null;
    return list.find(i => i.poNumber === poN && Number(i.amount) === Number(amt)) ?? null;
  }, [list, poN, amt, errors.po, errors.amount]);

  const submit = async () => {
    setTouched(true); setOk(null); setServerWarn(null); setFormErr(null);
    if (!valid || !file) return;
    setBusy(true);
    try {
      const r = await uploadFile('/supplier/invoices', file, {
        fileName: encodeURIComponent(file.name), contentType: 'application/pdf',
        headers: { 'x-po-number': poN, 'x-invoice-number': no.trim(), 'x-invoice-amount': amt },
      });
      setOk(`Invoice ${r.invoiceNumber} uploaded.`);
      setServerWarn(r.duplicateAmountWarning ?? null);
      setPo(''); setNo(''); setAmount(''); setFile(null); setTouched(false);
      if (fileRef.current) fileRef.current.value = '';
      await load();
    } catch (e: any) {
      setFormErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const show = (k: keyof typeof errors) => (touched && errors[k]
    ? <span className="text-sm" style={{ color: 'var(--danger)' }} data-inv-err={k}>{errors[k]}</span> : null);

  return (
    <Shell title="My invoices" screenId="supplier-invoices">
      <div className="card" style={{ maxWidth: 820, marginBottom: 18 }} data-inv-form="">
        <div className="card-b">
          <div className="lbl" style={{ fontWeight: 700, marginBottom: 10 }}>Upload invoice</div>
          <div className="field-row">
            <label className="field">
              <span className="lbl">PO number *</span>
              <input type="text" value={po} maxLength={12} placeholder="PO-000155563"
                     onChange={e => edit(setPo)(e.target.value)} onBlur={() => setPo(p => p.trim().toUpperCase())} data-inv-po="" />
              {show('po')}
            </label>
            <label className="field">
              <span className="lbl">Invoice number *</span>
              <input type="text" value={no} maxLength={50} onChange={e => edit(setNo)(e.target.value)} data-inv-no="" />
              {show('no')}
            </label>
          </div>
          <div className="field-row">
            <label className="field">
              <span className="lbl">Invoice amount (PKR) *</span>
              <input type="text" inputMode="decimal" value={amount} placeholder="0.00"
                     onChange={e => edit(setAmount)(e.target.value)} data-inv-amount="" />
              {show('amount')}
            </label>
            <label className="field">
              <span className="lbl">Invoice PDF *</span>
              <input ref={fileRef} type="file" accept="application/pdf,.pdf"
                     onChange={e => edit(setFile)(e.target.files?.[0] ?? null)} data-inv-file="" />
              {show('file')}
            </label>
          </div>

          {sameAmount && (
            <div className="alert warn" style={{ marginBottom: 12 }} data-inv-warn="">
              {sameAmount.poNumber} already has invoice {sameAmount.invoiceNumber} for {fmtAmount(sameAmount.amount, sameAmount.currency)}.
            </div>
          )}
          {formErr && <div className="alert danger" style={{ marginBottom: 12 }} data-inv-error="">{formErr}</div>}
          {ok && <div className="alert success" style={{ marginBottom: 12 }} data-inv-ok="">{ok}</div>}
          {serverWarn && <div className="alert warn" style={{ marginBottom: 12 }} data-inv-server-warn="">{serverWarn}</div>}

          <button type="button" className="btn primary" disabled={busy} onClick={submit} data-inv-submit="">
            {busy ? 'Uploading…' : 'Upload invoice'}
          </button>
        </div>
      </div>

      {err && <div className="alert danger">{err}</div>}
      {!list && !err && <div className="tp-empty">Loading…</div>}
      {list && (list.length === 0 ? (
        <div className="tp-empty" data-inv-empty="">No invoices yet</div>
      ) : (
        <InvoiceTable rows={list} pdfPath={i => `/supplier/invoices/${i.id}/pdf`} />
      ))}
    </Shell>
  );
}
