// `/invoices` — every supplier invoice, for staff with the view_invoices permission.

import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import { hasPermission } from '@procurement/roles';
import Shell from '../components/Shell';
import { api } from '../lib/api';
import { useSession } from '../lib/session';
import { type Invoice, InvoiceTable, fmtAmount } from '../components/invoices';

export default function Invoices() {
  const router = useRouter();
  const { session, ready } = useSession();
  const [rows, setRows] = useState<Invoice[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const allowed = !!session && hasPermission(session.user.role, 'view_invoices');
  const canReview = !!session && hasPermission(session.user.role, 'review_invoices');
  const [reload, setReload] = useState(0);
  const [review, setReview] = useState<{ inv: Invoice; decision: 'accept' | 'reject' } | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [dlgErr, setDlgErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const openReview = (inv: Invoice, decision: 'accept' | 'reject') => {
    setReview({ inv, decision }); setNote(''); setDlgErr(null); setDone(null);
  };
  const sendReview = async () => {
    if (!review) return;
    if (review.decision === 'reject' && !note.trim()) { setDlgErr('Write why it is rejected, so the supplier can fix it.'); return; }
    setBusy(true); setDlgErr(null);
    try {
      await api.post(`/invoices/${review.inv.id}/${review.decision}`, { note: note.trim() || undefined });
      setDone(`Invoice ${review.inv.invoiceNumber} ${review.decision === 'accept' ? 'accepted' : 'rejected'}.`);
      setReview(null);
      setReload(n => n + 1);
    } catch (e: any) {
      setDlgErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!ready) return;
    if (!session) { router.replace('/?next=%2Finvoices'); return; }
    if (!allowed) return;
    // `stale` drops a slower answer to an older search.
    let stale = false;
    const t = setTimeout(() => {
      api.get<{ invoices: Invoice[] }>(`/invoices${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`)
        .then(r => { if (!stale) { setRows(r.data.invoices); setErr(null); } })
        .catch(e => { if (!stale) setErr(e.message); });
    }, 250);
    return () => { stale = true; clearTimeout(t); };
  }, [ready, session, allowed, q, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Shell title="Supplier invoices" screenId="invoices">
      {ready && session && !allowed ? (
        <div className="alert danger" data-inv-denied="">You do not have permission to view invoices.</div>
      ) : (
        <>
          <label className="field" style={{ maxWidth: 420 }}>
            <input type="search" value={q} onChange={e => setQ(e.target.value)}
                   placeholder="Search PO, invoice number or supplier" data-inv-search="" />
          </label>
          {err && <div className="alert danger">{err}</div>}
          {done && <div className="alert success" data-inv-review-done="">{done}</div>}
          {!rows && !err && <div className="tp-empty">Loading…</div>}
          {rows && (rows.length === 0
            ? <div className="tp-empty" data-inv-empty="">No invoices found</div>
            : <InvoiceTable rows={rows} showSupplier base="/invoices" onReview={canReview ? openReview : undefined} />)}
        </>
      )}

      {review && (
        <div role="dialog" aria-modal="true" data-inv-review=""
             style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.45)', display: 'flex',
                      alignItems: 'center', justifyContent: 'center', zIndex: 60 }}
             onClick={e => { if (e.target === e.currentTarget && !busy) setReview(null); }}>
          <div style={{ width: 560, maxWidth: '94vw', background: 'var(--surface)', borderRadius: 10,
                        border: '1px solid var(--line)', padding: 20 }}>
            <h3 style={{ marginTop: 0 }}>{review.decision === 'accept' ? 'Accept' : 'Reject'} invoice {review.inv.invoiceNumber}</h3>
            <div className="xl-wrap" style={{ marginBottom: 12 }}>
              <table className="xl-sheet">
                <thead><tr><th>Supplier</th><th>PO number</th><th className="num">Amount</th></tr></thead>
                <tbody><tr>
                  <td>{review.inv.supplier}</td><td className="mono">{review.inv.poNumber}</td>
                  <td className="num"><b>{fmtAmount(review.inv.amount, review.inv.currency)}</b></td>
                </tr></tbody>
              </table>
            </div>
            {dlgErr && <div className="alert danger">{dlgErr}</div>}
            <label className="field">
              <span className="lbl">{review.decision === 'reject' ? 'Note for the supplier (why rejected) *' : 'Note (optional)'}</span>
              <textarea rows={3} maxLength={1000} value={note} onChange={e => setNote(e.target.value)} disabled={busy} data-inv-review-note="" />
            </label>
            <div className="btn-row">
              <button type="button" className={`btn ${review.decision === 'accept' ? 'success' : 'danger'}`}
                      onClick={sendReview} disabled={busy} data-inv-review-confirm="">
                {busy ? 'Saving…' : review.decision === 'accept' ? 'Accept invoice' : 'Reject invoice'}
              </button>
              <button type="button" className="btn ghost" onClick={() => setReview(null)} disabled={busy}>Cancel</button>
            </div>
          </div>
        </div>
      )}
    </Shell>
  );
}
