-- 088_supplier_invoice_po_pdf.sql
--
-- A supplier invoice now carries TWO PDFs (user request 2026-12-11): the
-- invoice itself and the purchase order it is billed against. The PO PDF is
-- mandatory for new uploads (enforced by the API, which sends both files in
-- one request). Rows uploaded before this migration have no PO PDF; the
-- column stays nullable so they keep showing.

BEGIN;
ALTER TABLE proc.supplier_invoices
  ADD COLUMN IF NOT EXISTS po_attachment_id uuid REFERENCES core.attachment_registry(id);
COMMENT ON COLUMN proc.supplier_invoices.po_attachment_id IS
  'The purchase order PDF (parent_type invoice, same parent as attachment_id). NULL only on rows from before migration 088.';
COMMIT;
