// `/supplier/invoices` — My invoices: upload an invoice against a PO number and
// see the invoices already uploaded.
//
// Rules (checked here and again by the API): PO number PO-#########, invoice
// number unique, two PDFs (the invoice AND the purchase order, both
// mandatory), amount above 0. The same PO may carry several
// invoices; the same PO with the same amount only shows a warning.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import Shell from '../../components/Shell';
import { api, uploadFile } from '../../lib/api';
import { type Invoice, INVOICE_NO_RE, InvoiceTable, PO_RE, PdfPane, fmtAmount, fmtSize } from '../../components/invoices';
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
  const [poFile, setPoFile] = useState<File | null>(null);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ok, setOk] = useState<string | null>(null);
  const [serverWarn, setServerWarn] = useState<string | null>(null);
  const [formErr, setFormErr] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const poFileRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLDivElement>(null);
  // A rejected invoice being fixed: the form fills with it and uploads over it.
  const [fixing, setFixing] = useState<Invoice | null>(null);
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
      : list?.some(i => i.id !== fixing?.id && i.invoiceNumber.trim().toUpperCase() === no.trim().toUpperCase()) ? 'This invoice number is already used' : null,
    amount: !amt ? 'Required' : !AMOUNT_RE.test(amt) || !(Number(amt) > 0) ? 'Enter an amount above 0' : null,
    file: !file ? 'Required'
      : !(file.type === 'application/pdf' && /\.pdf$/i.test(file.name)) ? 'PDF only' : null,
    poFile: !poFile ? 'Required'
      : !(poFile.type === 'application/pdf' && /\.pdf$/i.test(poFile.name)) ? 'PDF only' : null,
  };
  const valid = !errors.po && !errors.no && !errors.amount && !errors.file && !errors.poFile;

  // Same PO + same amount: warn, never block.
  const sameAmount = useMemo(() => {
    if (!list || errors.po || errors.amount) return null;
    return list.find(i => i.id !== fixing?.id && i.poNumber === poN && Number(i.amount) === Number(amt)) ?? null;
  }, [list, poN, amt, errors.po, errors.amount, fixing]);

  const resetForm = () => {
    setPo(''); setNo(''); setAmount(''); setFile(null); setPoFile(null); setTouched(false); setFixing(null);
    if (fileRef.current) fileRef.current.value = '';
    if (poFileRef.current) poFileRef.current.value = '';
  };
  const startFix = (inv: Invoice) => {
    resetForm();
    setFixing(inv); setPo(inv.poNumber); setNo(inv.invoiceNumber); setAmount(inv.amount);
    setOk(null); setServerWarn(null); setFormErr(null);
    formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const submit = async () => {
    setTouched(true); setOk(null); setServerWarn(null); setFormErr(null);
    if (!valid || !file || !poFile) return;
    setBusy(true);
    try {
      // One request: the invoice PDF then the PO PDF; x-invoice-bytes splits them.
      const both = new File([file, poFile], file.name, { type: 'application/pdf' });
      const r = await uploadFile(fixing ? `/supplier/invoices/${fixing.id}` : '/supplier/invoices', both, {
        method: fixing ? 'PUT' : 'POST',
        fileName: encodeURIComponent(file.name), contentType: 'application/pdf',
        headers: {
          'x-po-number': poN, 'x-invoice-number': no.trim(), 'x-invoice-amount': amt,
          'x-invoice-bytes': String(file.size), 'x-po-file-name': encodeURIComponent(poFile.name),
        },
      });
      setOk(fixing ? `Invoice ${r.invoiceNumber} uploaded again. It is under review.` : `Invoice ${r.invoiceNumber} uploaded.`);
      setServerWarn(r.duplicateAmountWarning ?? null);
      resetForm();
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
      <div className="card" style={{ marginBottom: 18 }} data-inv-form="" ref={formRef}>
        <div className="card-b">
          <div className="lbl" style={{ fontWeight: 700, marginBottom: 10 }}>
            {fixing ? `Fix rejected invoice ${fixing.invoiceNumber}` : 'Upload invoice'}
          </div>
          {fixing && (
            <div className="alert danger" style={{ marginBottom: 12 }} data-inv-fixing="">
              <div>
                <b>Rejected:</b> {fixing.reviewNote}
                <div className="text-sm">Correct the details below and attach both PDFs again.</div>
              </div>
            </div>
          )}
          <div className="xl-wrap" style={{ marginBottom: 12 }}>
            <table className="xl-sheet inv-entry">
              <thead>
                <tr>
                  <th>PO number *</th>
                  <th>Invoice number *</th>
                  <th className="num">Amount (PKR) *</th>
                  <th>Invoice PDF *</th>
                  <th>Purchase order PDF *</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="in"><input type="text" value={po} maxLength={12} placeholder="PO-000155563" style={{ textAlign: 'left' }}
                         onChange={e => edit(setPo)(e.target.value)} onBlur={() => setPo(p => p.trim().toUpperCase())} data-inv-po="" /></td>
                  <td className="in"><input type="text" value={no} maxLength={50} style={{ textAlign: 'left' }}
                         onChange={e => edit(setNo)(e.target.value)} data-inv-no="" /></td>
                  <td className="in"><input type="text" inputMode="decimal" value={amount} placeholder="0.00"
                         onChange={e => edit(setAmount)(e.target.value)} data-inv-amount="" /></td>
                  <td className="file">
                    <label className="inv-pick">
                      <input ref={fileRef} type="file" accept="application/pdf,.pdf" style={{ display: 'none' }}
                             onChange={e => edit(setFile)(e.target.files?.[0] ?? null)} data-inv-file="" />
                      {file ? <><b data-inv-file-name="">{file.name}</b> <span className="text-mute">{fmtSize(file.size)}</span></> : <span className="text-mute">Choose PDF…</span>}
                    </label>
                  </td>
                  <td className="file">
                    <label className="inv-pick">
                      <input ref={poFileRef} type="file" accept="application/pdf,.pdf" style={{ display: 'none' }}
                             onChange={e => edit(setPoFile)(e.target.files?.[0] ?? null)} data-inv-po-file="" />
                      {poFile ? <><b data-inv-po-file-name="">{poFile.name}</b> <span className="text-mute">{fmtSize(poFile.size)}</span></> : <span className="text-mute">Choose PDF…</span>}
                    </label>
                  </td>
                </tr>
                {touched && (errors.po || errors.no || errors.amount || errors.file || errors.poFile) && (
                  <tr className="inv-errs">
                    <td>{show('po')}</td><td>{show('no')}</td><td className="num">{show('amount')}</td><td>{show('file')}</td><td>{show('poFile')}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {(file || poFile) && (
            <div style={{ marginBottom: 12 }} data-inv-preview="">
              <PdfPane key={`${file?.name}|${file?.size}|${poFile?.name}|${poFile?.size}`} height={460} files={[
                { key: 'invoice', label: 'Invoice PDF', file },
                { key: 'po', label: 'Purchase order PDF', file: poFile },
              ]} />
            </div>
          )}

          {sameAmount && (
            <div className="alert warn" style={{ marginBottom: 12 }} data-inv-warn="">
              {sameAmount.poNumber} already has invoice {sameAmount.invoiceNumber} for {fmtAmount(sameAmount.amount, sameAmount.currency)}.
            </div>
          )}
          {formErr && <div className="alert danger" style={{ marginBottom: 12 }} data-inv-error="">{formErr}</div>}
          {ok && <div className="alert success" style={{ marginBottom: 12 }} data-inv-ok="">{ok}</div>}
          {serverWarn && <div className="alert warn" style={{ marginBottom: 12 }} data-inv-server-warn="">{serverWarn}</div>}

          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn primary" disabled={busy} onClick={submit} data-inv-submit="">
              {busy ? 'Uploading…' : fixing ? 'Upload again' : 'Upload invoice'}
            </button>
            {fixing && <button type="button" className="btn ghost" disabled={busy} onClick={resetForm} data-inv-fix-cancel="">Cancel</button>}
          </div>
        </div>
      </div>

      {err && <div className="alert danger">{err}</div>}
      {!list && !err && <div className="tp-empty">Loading…</div>}
      {list && (list.length === 0 ? (
        <div className="tp-empty" data-inv-empty="">No invoices yet</div>
      ) : (
        <InvoiceTable rows={list} base="/supplier/invoices" onFix={startFix} />
      ))}
    </Shell>
  );
}
