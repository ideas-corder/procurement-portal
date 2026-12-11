// `/invoices` — every supplier invoice, for staff with the view_invoices permission.

import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import { hasPermission } from '@procurement/roles';
import Shell from '../components/Shell';
import { api } from '../lib/api';
import { useSession } from '../lib/session';
import { type Invoice, InvoiceTable } from '../components/invoices';

export default function Invoices() {
  const router = useRouter();
  const { session, ready } = useSession();
  const [rows, setRows] = useState<Invoice[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const allowed = !!session && hasPermission(session.user.role, 'view_invoices');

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
  }, [ready, session, allowed, q]); // eslint-disable-line react-hooks/exhaustive-deps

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
          {!rows && !err && <div className="tp-empty">Loading…</div>}
          {rows && (rows.length === 0
            ? <div className="tp-empty" data-inv-empty="">No invoices found</div>
            : <InvoiceTable rows={rows} showSupplier pdfPath={i => `/invoices/${i.id}/pdf`} />)}
        </>
      )}
    </Shell>
  );
}
