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
             a.name AS "fileName", a.size_bytes AS "fileSize",
             (po.id IS NOT NULL) AS "hasPoPdf", po.name AS "poFileName", po.size_bytes AS "poFileSize",
             i.status, i.review_note AS "reviewNote", i.reviewed_at AS "reviewedAt", i.updated_at AS "updatedAt"`;
/** The PO PDF (migration 088); rows from before it have none. */
const PO_JOIN = `LEFT JOIN core.attachment_registry po ON po.id = i.po_attachment_id AND po.status <> 'VOID'`;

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
         ${PO_JOIN}
        WHERE i.vendor_id = $1::uuid
        ORDER BY i.created_at DESC`,
      [user.vendorId], { bypassRls: true },
    );
    return { invoices: r.rows };
  }

  async upload(
    user: InvoiceUser, req: any,
    h: {
      fileName?: string; contentType?: string; po?: string; invoiceNumber?: string; amount?: string;
      /** The body is the invoice PDF then the PO PDF; this many bytes are the invoice. */
      invoiceBytes?: string; poFileName?: string;
    },
    /** Fix a REJECTED invoice: replace its fields and both PDFs, back to Submitted. */
    replaceId?: string,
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
    // The purchase order PDF is mandatory (migration 088).
    let poName = String(h.poFileName ?? '').trim();
    const invBytes = Number(h.invoiceBytes);
    if (!poName || !Number.isInteger(invBytes) || invBytes < 1) fail(new BadRequestException('Attach the purchase order PDF.'));
    if (!/\.pdf$/i.test(poName)) fail(new BadRequestException('The purchase order must be a PDF file.'));
    // Two files of the same name on one invoice would replace each other.
    if (poName.toLowerCase() === fileName.toLowerCase()) poName = `PO_${poName}`;

    if (replaceId) {
      const cur = await this.db.query<any>(
        `SELECT status FROM proc.supplier_invoices WHERE id = $1::uuid AND vendor_id = $2::uuid`,
        [replaceId, user.vendorId], { bypassRls: true },
      );
      if (cur.rows.length === 0) fail(new NotFoundException('invoice not found'));
      if (cur.rows[0].status !== 'Rejected') fail(new ConflictException('Only a rejected invoice can be uploaded again.'));
      const clash = await this.db.query<any>(
        `SELECT 1 FROM proc.supplier_invoices
          WHERE vendor_id = $1::uuid AND id <> $2::uuid AND upper(btrim(invoice_number)) = upper(btrim($3))`,
        [user.vendorId, replaceId, invNo], { bypassRls: true },
      );
      if (clash.rows.length > 0) fail(new ConflictException(`Invoice number ${invNo} is already used.`));
    }

    const body = await this.attachments.readMultiBody(req, 2);
    if (invBytes >= body.length) throw new BadRequestException('Attach the purchase order PDF.');
    const invoicePdf = body.subarray(0, invBytes);
    const poPdf = body.subarray(invBytes);
    if (isPdf(invoicePdf)) throw new BadRequestException('The invoice must be a PDF file.');
    if (isPdf(poPdf)) throw new BadRequestException('The purchase order must be a PDF file.');
    if (replaceId) return this.reupload(user, replaceId, { po, invNo, amount, fileName, poName, invoicePdf, poPdf });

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

    // Store both PDFs, then link both in one statement. If anything fails the
    // row would block its invoice number while showing nowhere, so remove it
    // and let the supplier upload again.
    try {
      const put = (data: Buffer, name: string) => this.attachments.uploadToParent(
        'invoice', id, user.id, user.role, user.costCenterIds, AttachmentsService.bufferReq(data), name, 'application/pdf', undefined, isPdf,
      );
      const up = await put(invoicePdf, fileName);
      const upPo = await put(poPdf, poName);
      await this.db.query(
        `UPDATE proc.supplier_invoices SET attachment_id = $2::uuid, po_attachment_id = $3::uuid WHERE id = $1::uuid`,
        [id, up.attachment_id, upPo.attachment_id], { bypassRls: true },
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

  /**
   * A rejected invoice, fixed by the supplier. The new PDFs are stored first
   * (the old ones stay as earlier versions), then one UPDATE swaps everything
   * and puts it back to Submitted. That UPDATE only matches a row that is still
   * Rejected, so a second upload racing this one cannot both succeed.
   */
  private async reupload(
    user: InvoiceUser, id: string,
    x: { po: string; invNo: string; amount: number; fileName: string; poName: string; invoicePdf: Buffer; poPdf: Buffer },
  ) {
    const put = (data: Buffer, name: string) => this.attachments.uploadToParent(
      'invoice', id, user.id, user.role, user.costCenterIds, AttachmentsService.bufferReq(data), name, 'application/pdf', undefined, isPdf,
    );
    const up = await put(x.invoicePdf, x.fileName);
    const upPo = await put(x.poPdf, x.poName);
    let r: any;
    try {
      r = await this.db.query<any>(
        `WITH old AS (
           SELECT id, po_number, invoice_number, amount::text AS amount, review_note
             FROM proc.supplier_invoices WHERE id = $1::uuid AND vendor_id = $2::uuid AND status = 'Rejected'
         ), upd AS (
           UPDATE proc.supplier_invoices i
              SET po_number = $3, invoice_number = $4, amount = $5::numeric,
                  attachment_id = $6::uuid, po_attachment_id = $7::uuid,
                  status = 'Submitted', review_note = NULL, reviewed_by_user_id = NULL, reviewed_at = NULL,
                  updated_at = now()
             FROM old WHERE i.id = old.id
           RETURNING i.id
         ), aud AS (
           INSERT INTO audit.audit_log (actor_user_id, entity, entity_id, action, before, after, reason)
           SELECT $8::uuid, 'proc.supplier_invoices', old.id::text, 'update',
                  jsonb_build_object('status', 'Rejected', 'po_number', old.po_number,
                                     'invoice_number', old.invoice_number, 'amount', old.amount),
                  jsonb_build_object('status', 'Submitted', 'po_number', $3::text,
                                     'invoice_number', $4::text, 'amount', $5::text),
                  old.review_note
             FROM old JOIN upd ON upd.id = old.id
           RETURNING 1
         )
         SELECT id FROM upd`,
        [id, user.vendorId, x.po, x.invNo, x.amount.toFixed(2), up.attachment_id, upPo.attachment_id, user.id],
        { bypassRls: true },
      );
    } catch (e: any) {
      if (/uq_supplier_invoice_number|duplicate key/i.test(String(e?.message ?? '') + String(e?.detail ?? ''))) {
        throw new ConflictException(`Invoice number ${x.invNo} is already used.`);
      }
      throw e;
    }
    if (r.rows.length === 0) throw new ConflictException('Only a rejected invoice can be uploaded again.');
    return { id, poNumber: x.po, invoiceNumber: x.invNo, amount: x.amount.toFixed(2), status: 'Submitted', duplicateAmountWarning: null };
  }

  async myPdf(user: InvoiceUser, id: string, which?: string) {
    const r = await this.db.query<any>(
      `SELECT attachment_id, po_attachment_id FROM proc.supplier_invoices WHERE id = $1::uuid AND vendor_id = $2::uuid`,
      [id, user.vendorId], { bypassRls: true },
    );
    return this.openOne(r.rows[0], which);
  }

  /** which = 'po' for the purchase order PDF, anything else for the invoice PDF. */
  private openOne(row: any, which?: string) {
    const att = which === 'po' ? row?.po_attachment_id : row?.attachment_id;
    if (!att) throw new NotFoundException(which === 'po' ? 'no purchase order PDF on this invoice' : 'invoice not found');
    return this.attachments.openFile(String(att));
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
         ${PO_JOIN}
        WHERE ($1 = '' OR i.po_number ILIKE '%' || $1 || '%' OR i.invoice_number ILIKE '%' || $1 || '%'
               OR v.legal_name ILIKE '%' || $1 || '%')
        ORDER BY i.created_at DESC
        LIMIT 500`,
      [term], { bypassRls: true },
    );
    return { invoices: r.rows };
  }

  /**
   * Accept or reject an invoice. A note is required to reject (it tells the
   * supplier what to fix). Only a Submitted invoice can be decided; the guard
   * is in the UPDATE itself, so two reviewers cannot both decide it.
   */
  async review(user: InvoiceUser, id: string, decision: string, note?: string) {
    if (!hasPermission(user.role, 'review_invoices')) {
      throw new ForbiddenException('You do not have permission to accept or reject invoices.');
    }
    const status = decision === 'accept' ? 'Accepted' : decision === 'reject' ? 'Rejected' : null;
    if (!status) throw new BadRequestException('Decision must be accept or reject.');
    const why = String(note ?? '').trim();
    if (why.length > 1000) throw new BadRequestException('Note: max 1000 characters.');
    if (status === 'Rejected' && !why) throw new BadRequestException('Write a note telling the supplier why it is rejected.');
    const r = await this.db.query<any>(
      `WITH upd AS (
         UPDATE proc.supplier_invoices
            SET status = $2, review_note = NULLIF($3, ''), reviewed_by_user_id = $4::uuid, reviewed_at = now()
          WHERE id = $1::uuid AND status = 'Submitted' AND attachment_id IS NOT NULL
         RETURNING id, invoice_number
       ), aud AS (
         INSERT INTO audit.audit_log (actor_user_id, entity, entity_id, action, before, after, reason)
         SELECT $4::uuid, 'proc.supplier_invoices', upd.id::text,
                CASE WHEN $2 = 'Accepted' THEN 'approve' ELSE 'reject' END,
                jsonb_build_object('status', 'Submitted'), jsonb_build_object('status', $2::text), NULLIF($3, '')
           FROM upd
         RETURNING 1
       )
       SELECT id, invoice_number FROM upd`,
      [id, status, why, user.id], { bypassRls: true },
    );
    if (r.rows.length === 0) {
      const cur = await this.db.query<any>(`SELECT status FROM proc.supplier_invoices WHERE id = $1::uuid`, [id], { bypassRls: true });
      if (cur.rows.length === 0) throw new NotFoundException('invoice not found');
      throw new ConflictException(`This invoice is already ${String(cur.rows[0].status).toLowerCase()}.`);
    }
    return { id, status, note: why || null };
  }

  async staffPdf(user: InvoiceUser, id: string, which?: string) {
    this.assertView(user);
    const r = await this.db.query<any>(
      `SELECT attachment_id, po_attachment_id FROM proc.supplier_invoices WHERE id = $1::uuid`, [id], { bypassRls: true },
    );
    return this.openOne(r.rows[0], which);
  }
}
