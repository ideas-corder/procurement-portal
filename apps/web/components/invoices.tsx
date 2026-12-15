// Shared pieces of the supplier-invoice screens (F2): the invoice sheet and the
// PDF viewer. Every invoice carries two PDFs: the invoice and its purchase
// order (migration 088; older rows may have no PO PDF).

import { useEffect, useState } from 'react';
import { fetchFileBlob, saveBlob } from '../lib/api';

export type Invoice = {
  id: string; poNumber: string; invoiceNumber: string; amount: string; currency: string;
  createdAt: string; fileName: string | null; fileSize: number | null;
  hasPoPdf?: boolean; poFileName?: string | null; poFileSize?: number | null;
  supplier?: string; supplierCode?: string;
  status?: 'Submitted' | 'Accepted' | 'Rejected';
  reviewNote?: string | null; reviewedAt?: string | null; updatedAt?: string | null;
};

export const INV_STATUS_PILL: Record<string, string> = { Submitted: 'warn', Accepted: 'success', Rejected: 'danger' };
export const invStatusLabel = (s?: string) => (s === 'Submitted' || !s ? 'Under review' : s);

export const PO_RE = /^PO-\d{9}$/;
export const INVOICE_NO_RE = /^[A-Za-z0-9][A-Za-z0-9/_. -]{0,49}$/;
export const fmtAmount = (v: string | number, cur = 'PKR') =>
  `${cur} ${Number(v).toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const fmtDate = (v: string) =>
  new Date(v).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
export const fmtSize = (n: number | null | undefined) =>
  n == null ? '' : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

/**
 * A PDF shown in the page (iframe from a blob: URL), with tabs when there is
 * more than one file. `files` are either local File objects (preview before
 * upload) or API paths fetched with the user's token.
 */
export type PdfSource = { key: string; label: string; file?: File | null; path?: string; name?: string | null };

export function PdfPane({ files, height = 520 }: { files: PdfSource[]; height?: number }) {
  const usable = files.filter(f => f.file || f.path);
  const [active, setActive] = useState(usable[0]?.key ?? '');
  const cur = usable.find(f => f.key === active) ?? usable[0];
  const [url, setUrl] = useState<string | null>(null);
  const [blob, setBlob] = useState<{ blob: Blob; name: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [isImage, setIsImage] = useState(false);

  useEffect(() => {
    if (!cur) { setUrl(null); setBlob(null); return; }
    let gone = false;
    let made: string | null = null;
    setErr(null); setUrl(null);
    const show = (b: Blob, name: string) => {
      if (gone) return;
      // Images (JPG / PNG, e.g. onboarding documents) show as a picture.
      const img = /^image\/(png|jpeg)$/.test(b.type) || /\.(png|jpe?g)$/i.test(name);
      made = URL.createObjectURL(img ? b : b.type === 'application/pdf' ? b : new Blob([b], { type: 'application/pdf' }));
      setIsImage(img); setUrl(made); setBlob({ blob: b, name });
    };
    if (cur.file) show(cur.file, cur.file.name);
    else if (cur.path) fetchFileBlob(cur.path, cur.name ?? 'document.pdf').then(r => show(r.blob, r.name)).catch(e => { if (!gone) setErr(e.message); });
    return () => { gone = true; if (made) URL.revokeObjectURL(made); };
  }, [cur?.key, cur?.file, cur?.path]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!cur) return <div className="pdf-empty" data-pdf-empty="">Select a PDF to preview it here</div>;
  return (
    <div className="pdf-pane" data-pdf-pane="">
      <div className="pdf-tabs">
        {usable.map(f => (
          <button key={f.key} type="button" className={`pdf-tab${f.key === cur.key ? ' on' : ''}`}
                  onClick={() => setActive(f.key)} data-pdf-tab={f.key}>
            {f.label}
          </button>
        ))}
        <span className="pdf-name" data-pdf-name="">{blob?.name ?? cur.file?.name ?? cur.name ?? ''}</span>
        {blob && <button type="button" className="btn sm ghost" onClick={() => saveBlob(blob.blob, blob.name)} data-pdf-download="">Download</button>}
      </div>
      {err ? <div className="alert danger" style={{ margin: 12 }}>{err}</div>
        : url && isImage ? (
          <div style={{ height, overflow: 'auto', textAlign: 'center', background: '#F8FAFC' }}>
            <img src={url} alt={cur.label} style={{ maxWidth: '100%' }} data-pdf-image={cur.key} />
          </div>
        )
        : url ? <iframe src={url} title={cur.label} style={{ width: '100%', height, border: 0, display: 'block' }} data-pdf-frame={cur.key} />
        : <div className="pdf-empty" style={{ height }}>Loading…</div>}
    </div>
  );
}

/** The two PDFs of one uploaded invoice, in a popup. */
export function InvoicePdfModal({ inv, base, which, onClose }: {
  inv: Invoice; base: string; which: 'invoice' | 'po'; onClose: () => void;
}) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const files: PdfSource[] = [
    { key: 'invoice', label: 'Invoice PDF', path: `${base}/${inv.id}/pdf`, name: inv.fileName },
    ...(inv.hasPoPdf ? [{ key: 'po', label: 'Purchase order PDF', path: `${base}/${inv.id}/pdf?which=po`, name: inv.poFileName }] : []),
  ];
  const ordered = which === 'po' ? [...files].reverse() : files;
  return (
    <div role="dialog" aria-modal="true" data-inv-viewer=""
         style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 70 }}
         onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="card" style={{ width: 1000, maxWidth: '96vw' }}>
        <div className="card-h">
          <h3>{inv.invoiceNumber} · {inv.poNumber}{inv.supplier ? ` · ${inv.supplier}` : ''}</h3>
          <span className="meta">{fmtAmount(inv.amount, inv.currency)}</span>
          <button type="button" className="btn sm ghost" onClick={onClose} data-inv-viewer-close="">Close</button>
        </div>
        <div className="card-b" style={{ padding: 0 }}>
          <PdfPane files={ordered} height={Math.min(720, typeof window === 'undefined' ? 600 : window.innerHeight - 180)} />
        </div>
      </div>
    </div>
  );
}

export function InvoiceTable({ rows, base, showSupplier = false, onReview, onFix }: {
  rows: Invoice[]; base: '/supplier/invoices' | '/invoices'; showSupplier?: boolean;
  /** Staff who may accept / reject: shows the buttons on invoices under review. */
  onReview?: (inv: Invoice, decision: 'accept' | 'reject') => void;
  /** Supplier: fix a rejected invoice and upload it again. */
  onFix?: (inv: Invoice) => void;
}) {
  const hasAction = Boolean(onReview || onFix);
  const [open, setOpen] = useState<{ inv: Invoice; which: 'invoice' | 'po' } | null>(null);
  const total = rows.reduce((s, i) => s + Number(i.amount), 0);
  const cur = rows[0]?.currency ?? 'PKR';
  return (
    <div className="xl-wrap" data-inv-list="">
      <table className="xl-sheet">
        <thead>
          <tr>
            <th className="rn">#</th>
            {showSupplier && <th>Supplier</th>}
            <th>PO number</th>
            <th>Invoice number</th>
            <th className="num">Amount</th>
            <th>Uploaded</th>
            <th>Invoice PDF</th>
            <th>PO PDF</th>
            <th>Status</th>
            <th>Note</th>
            {hasAction && <th></th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((i, n) => (
            <tr key={i.id} data-inv-row={i.invoiceNumber}>
              <td className="rn">{n + 1}</td>
              {showSupplier && <td>{i.supplier}{i.supplierCode ? <span className="text-sm text-mute"> · {i.supplierCode}</span> : null}</td>}
              <td className="mono" style={{ whiteSpace: 'nowrap' }}>{i.poNumber}</td>
              <td>{i.invoiceNumber}</td>
              <td className="num"><b>{fmtAmount(i.amount, i.currency)}</b></td>
              <td className="text-sm">{fmtDate(i.createdAt)}</td>
              <td>
                <button type="button" className="btn sm ghost" data-inv-pdf="" onClick={() => setOpen({ inv: i, which: 'invoice' })}>
                  View
                </button>
              </td>
              <td>
                {i.hasPoPdf
                  ? <button type="button" className="btn sm ghost" data-inv-po-pdf="" onClick={() => setOpen({ inv: i, which: 'po' })}>View</button>
                  : <span className="text-sm text-mute">—</span>}
              </td>
              <td><span className={`pill ${INV_STATUS_PILL[i.status ?? 'Submitted'] ?? ''}`} data-inv-status={i.status ?? 'Submitted'}>{invStatusLabel(i.status)}</span></td>
              <td className="text-sm" style={{ maxWidth: 280, whiteSpace: 'normal' }} data-inv-note="">{i.reviewNote ?? ''}</td>
              {hasAction && (
                <td style={{ whiteSpace: 'nowrap' }}>
                  {onReview && (i.status ?? 'Submitted') === 'Submitted' && (
                    <>
                      <button type="button" className="btn sm success" onClick={() => onReview(i, 'accept')} data-inv-accept={i.invoiceNumber}>Accept</button>{' '}
                      <button type="button" className="btn sm danger" onClick={() => onReview(i, 'reject')} data-inv-reject={i.invoiceNumber}>Reject</button>
                    </>
                  )}
                  {onFix && i.status === 'Rejected' && (
                    <button type="button" className="btn sm primary" onClick={() => onFix(i)} data-inv-fix={i.invoiceNumber}>Fix &amp; upload again</button>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={showSupplier ? 4 : 3}>Total · {rows.length} invoice{rows.length === 1 ? '' : 's'}</td>
            <td className="num" data-inv-total="">{fmtAmount(total, cur)}</td>
            <td colSpan={hasAction ? 6 : 5}></td>
          </tr>
        </tfoot>
      </table>
      {open && <InvoicePdfModal inv={open.inv} base={base} which={open.which} onClose={() => setOpen(null)} />}
    </div>
  );
}
