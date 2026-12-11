// Shared pieces of the supplier-invoice screens (F2).

import { useState } from 'react';
import { downloadFrom } from '../lib/api';

export type Invoice = {
  id: string; poNumber: string; invoiceNumber: string; amount: string; currency: string;
  createdAt: string; fileName: string | null; fileSize: number | null;
  supplier?: string; supplierCode?: string;
};

export const PO_RE = /^PO-\d{9}$/;
export const INVOICE_NO_RE = /^[A-Za-z0-9][A-Za-z0-9/_. -]{0,49}$/;
export const fmtAmount = (v: string | number, cur = 'PKR') =>
  `${cur} ${Number(v).toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const fmtDate = (v: string) =>
  new Date(v).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export function InvoiceTable({ rows, pdfPath, showSupplier = false }: {
  rows: Invoice[]; pdfPath: (i: Invoice) => string; showSupplier?: boolean;
}) {
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="card" data-inv-list="">
      {err && <div className="alert danger" style={{ margin: 12 }}>{err}</div>}
      <table className="tp-table">
        <thead>
          <tr>
            {showSupplier && <th>Supplier</th>}
            <th>PO number</th>
            <th>Invoice number</th>
            <th style={{ textAlign: 'right' }}>Amount</th>
            <th>Uploaded</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map(i => (
            <tr key={i.id} data-inv-row={i.invoiceNumber}>
              {showSupplier && <td>{i.supplier}{i.supplierCode ? <div className="text-sm text-mute">{i.supplierCode}</div> : null}</td>}
              <td className="mono">{i.poNumber}</td>
              <td>{i.invoiceNumber}</td>
              <td style={{ textAlign: 'right' }}><b>{fmtAmount(i.amount, i.currency)}</b></td>
              <td className="text-sm">{fmtDate(i.createdAt)}</td>
              <td style={{ textAlign: 'right' }}>
                <button type="button" className="btn sm" data-inv-pdf=""
                        onClick={() => { setErr(null); downloadFrom(pdfPath(i), i.fileName ?? 'invoice.pdf').catch(e => setErr(e.message)); }}>
                  PDF
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
