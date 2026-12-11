import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException,
} from '@nestjs/common';
import { hasPermission } from '@procurement/roles';
import { DbService } from '../db/db.service';
import { AttachmentsService } from '../attachments/attachments.service';

export type InvoiceUser = { id: string; role: string; costCenterIds: string[]; vendorId?: string | null };

/** PO number: "PO-" then exactly 9 digits, e.g. PO-000155563. */
export const PO_RE = /^PO-\d{9}$/;
/** Invoice number: letters/digits first, then letters, digits, space, / _ . - (max 50). */
export const INVOICE_NO_RE = /^[A-Za-z0-9][A-Za-z0-9/_. -]{0,49}$/;
const MAX_AMOUNT = 9999999999999.99;

const isPdf = (data: Buffer): string | null =>
  data.length >= 5 && data.subarray(0, 5).toString('latin1') === '%PDF-' ? null : 'Only PDF files are allowed.';

function parseAmount(raw: unknown): number {
  const s = String(raw ?? '').trim().replace(/,/g, '');
  if (!/^\d{1,13}(\.\d{1,2})?$/.test(s)) throw new BadRequestException('Enter a valid invoice amount (max 2 decimals).');
  const n = Number(s);
  if (!(n > 0) || n > MAX_AMOUNT) throw new BadRequestException('Invoice amount must be more than 0.');
  return n;
}

const ROW = `i.id, i.po_number AS "poNumber", i.invoice_number AS "invoiceNumber",
             i.amount::text AS amount, i.currency, i.created_at AS "createdAt",
             (i.attachment_id IS NOT NULL) AS "hasPdf",
             a.name AS "fileName", a.size_bytes AS "fileSize"`;

/**
 * Supplier invoices (F2). A supplier uploads an invoice against a PO number;
 * staff with the `view_invoices` permission read every supplier's invoices.
 *
 * Rules: PO format PO-#########; invoice number unique per supplier (409);
 * PDF only; amount > 0. The same PO may carry many invoices. The same PO with
 * the same amount as an earlier invoice is accepted with a warning only.
 */
@Injectable()
export class InvoicesService {
  constructor(private readonly db: DbService, private readonly attachments: AttachmentsService) {}

  // ── supplier ───────────────────────────────────────────────────────────────
  async listMine(user: InvoiceUser) {
    const r = await this.db.query<any>(
      `SELECT ${ROW}
         FROM proc.supplier_invoices i
         JOIN core.attachment_registry a ON a.id = i.attachment_id AND a.status <> 'VOID'
        WHERE i.vendor_id = $1::uuid
        ORDER BY i.created_at DESC`,
      [user.vendorId], { bypassRls: true },
    );
    return { invoices: r.rows };
  }

  async upload(
    user: InvoiceUser, req: any,
    h: { fileName?: string; contentType?: string; po?: string; invoiceNumber?: string; amount?: string },
  ) {
    const fail = (e: Error): never => { req.resume?.(); throw e; };
    const po = String(h.po ?? '').trim().toUpperCase();
    const invNo = String(h.invoiceNumber ?? '').trim();
    const fileName = String(h.fileName ?? '').trim();
    if (!PO_RE.test(po)) fail(new BadRequestException('PO number must look like PO-000155563.'));
    if (!INVOICE_NO_RE.test(invNo)) fail(new BadRequestException('Enter a valid invoice number (letters, digits, / - _ . only).'));
    let amount = 0;
    try { amount = parseAmount(h.amount); } catch (e: any) { fail(e); }
    const ct = String(h.contentType ?? '').split(';')[0].trim().toLowerCase();
    if (ct !== 'application/pdf' || !/\.pdf$/i.test(fileName)) fail(new BadRequestException('Only PDF files are allowed.'));

    // A row with no PDF older than 15 minutes is a half-finished upload (e.g.
    // the API restarted mid-upload). It must not block its invoice number.
    await this.db.query(
      `DELETE FROM proc.supplier_invoices
        WHERE vendor_id = $1::uuid AND attachment_id IS NULL
          AND upper(btrim(invoice_number)) = upper(btrim($2))
          AND created_at < now() - interval '15 minutes'`,
      [user.vendorId, invNo], { bypassRls: true },
    );

    // Insert first: the PDF hangs off this row (the attachment trigger checks the parent exists).
    const ins = await this.db.query<any>(
      `INSERT INTO proc.supplier_invoices (vendor_id, po_number, invoice_number, amount, uploaded_by_user_id)
       VALUES ($1::uuid, $2, $3, $4::numeric, $5::uuid)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [user.vendorId, po, invNo, amount.toFixed(2), user.id], { bypassRls: true },
    );
    if (ins.rows.length === 0) fail(new ConflictException(`Invoice number ${invNo} is already used.`));
    const id = String(ins.rows[0].id);

    let up: any;
    try {
      up = await this.attachments.uploadToParent(
        'invoice', id, user.id, user.role, user.costCenterIds, req, fileName, 'application/pdf', undefined, isPdf,
      );
    } catch (e) {
      await this.db.query(`DELETE FROM proc.supplier_invoices WHERE id = $1::uuid`, [id], { bypassRls: true }).catch(() => undefined);
      throw e;
    }

    // Link the PDF. If this fails the row would block its invoice number while
    // showing nowhere, so remove it and let the supplier upload again.
    try {
      await this.db.query(
        `UPDATE proc.supplier_invoices SET attachment_id = $2::uuid WHERE id = $1::uuid`,
        [id, up.attachment_id], { bypassRls: true },
      );
    } catch (e) {
      await this.db.query(`DELETE FROM proc.supplier_invoices WHERE id = $1::uuid`, [id], { bypassRls: true }).catch(() => undefined);
      throw e;
    }
    await this.db.query(
      `INSERT INTO audit.audit_log (actor_user_id, entity, entity_id, action, before, after, reason)
       VALUES ($1::uuid, 'proc.supplier_invoices', $2::uuid, 'create', NULL, $3::jsonb, NULL)`,
      [user.id, id, JSON.stringify({ po_number: po, invoice_number: invNo, amount: amount.toFixed(2) })],
      { bypassRls: true },
    ).catch(() => undefined);
    const done = await this.db.query<any>(
      `SELECT count(*)::int AS same FROM proc.supplier_invoices
        WHERE vendor_id = $1::uuid AND po_number = $2 AND amount = $3::numeric
          AND id <> $4::uuid AND attachment_id IS NOT NULL`,
      [user.vendorId, po, amount.toFixed(2), id], { bypassRls: true },
    );
    const same = Number(done.rows[0]?.same ?? 0);
    return {
      id, poNumber: po, invoiceNumber: invNo, amount: amount.toFixed(2),
      duplicateAmountWarning: same > 0
        ? `${po} already has an invoice for the same amount. Please check this is not a duplicate.`
        : null,
    };
  }

  async myPdf(user: InvoiceUser, id: string) {
    const r = await this.db.query<any>(
      `SELECT attachment_id FROM proc.supplier_invoices WHERE id = $1::uuid AND vendor_id = $2::uuid`,
      [id, user.vendorId], { bypassRls: true },
    );
    if (!r.rows[0]?.attachment_id) throw new NotFoundException('invoice not found');
    return this.attachments.openFile(String(r.rows[0].attachment_id));
  }

  // ── staff (view_invoices) ──────────────────────────────────────────────────
  private assertView(user: InvoiceUser) {
    if (!hasPermission(user.role, 'view_invoices')) throw new ForbiddenException('You do not have permission to view invoices.');
  }

  async listAll(user: InvoiceUser, q?: string) {
    this.assertView(user);
    const term = String(q ?? '').trim().slice(0, 100);
    const r = await this.db.query<any>(
      `SELECT ${ROW}, v.legal_name AS supplier, v.vendor_code AS "supplierCode"
         FROM proc.supplier_invoices i
         JOIN core.vendors v ON v.id = i.vendor_id
         JOIN core.attachment_registry a ON a.id = i.attachment_id AND a.status <> 'VOID'
        WHERE ($1 = '' OR i.po_number ILIKE '%' || $1 || '%' OR i.invoice_number ILIKE '%' || $1 || '%'
               OR v.legal_name ILIKE '%' || $1 || '%')
        ORDER BY i.created_at DESC
        LIMIT 500`,
      [term], { bypassRls: true },
    );
    return { invoices: r.rows };
  }

  async staffPdf(user: InvoiceUser, id: string) {
    this.assertView(user);
    const r = await this.db.query<any>(
      `SELECT attachment_id FROM proc.supplier_invoices WHERE id = $1::uuid`, [id], { bypassRls: true },
    );
    if (!r.rows[0]?.attachment_id) throw new NotFoundException('invoice not found');
    return this.attachments.openFile(String(r.rows[0].attachment_id));
  }
}
