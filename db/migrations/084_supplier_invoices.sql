-- 084_supplier_invoices.sql
--
-- Suppliers upload their invoices (user request 2026-12-11, "My invoices"):
--   * purchase order number in the format PO- and 9 digits, e.g. PO-000155563
--   * invoice number, unique (per supplier, ignoring case and outer spaces)
--   * the invoice as a PDF (an attachment with the new parent type 'invoice')
--   * the amount; one PO may carry many invoices. The same amount on the same
--     PO is allowed (the screen only warns).
-- Staff with the view_invoices permission see every invoice.

CREATE TABLE IF NOT EXISTS proc.supplier_invoices (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id           uuid NOT NULL REFERENCES core.vendors(id),
  po_number           text NOT NULL CHECK (po_number ~ '^PO-[0-9]{9}$'),
  invoice_number      text NOT NULL CHECK (invoice_number ~ '^[A-Za-z0-9][A-Za-z0-9/_. -]{0,49}$'),
  amount              numeric(18,2) NOT NULL CHECK (amount > 0 AND amount < 10000000000000),
  currency            text NOT NULL DEFAULT 'PKR',
  attachment_id       uuid REFERENCES core.attachment_registry(id),
  uploaded_by_user_id uuid REFERENCES core.users(id),
  created_at          timestamptz NOT NULL DEFAULT now()
);
-- "Invoice number always unique": per supplier, ignoring case and outer spaces.
CREATE UNIQUE INDEX IF NOT EXISTS uq_supplier_invoice_number
  ON proc.supplier_invoices (vendor_id, upper(btrim(invoice_number)));
CREATE INDEX IF NOT EXISTS idx_supplier_invoices_po ON proc.supplier_invoices (vendor_id, po_number);
CREATE INDEX IF NOT EXISTS idx_supplier_invoices_created ON proc.supplier_invoices (created_at DESC);

-- The invoice PDF is an attachment whose parent is the invoice.
ALTER TABLE core.attachment_registry DROP CONSTRAINT IF EXISTS attachment_registry_parent_type_check;
ALTER TABLE core.attachment_registry ADD CONSTRAINT attachment_registry_parent_type_check
  CHECK (parent_type = ANY (ARRAY['pr', 'quote', 'rfq', 'invoice']));

CREATE OR REPLACE FUNCTION core.fn_attachment_parent_exists(p_parent_type text, p_parent_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
AS $function$
BEGIN
  IF p_parent_type = 'pr' THEN
    RETURN EXISTS (SELECT 1 FROM proc.purchase_requisitions WHERE id = p_parent_id);
  ELSIF p_parent_type = 'quote' THEN
    RETURN EXISTS (SELECT 1 FROM proc.quotations WHERE id = p_parent_id);
  ELSIF p_parent_type = 'rfq' THEN
    RETURN EXISTS (SELECT 1 FROM proc.rfq WHERE id = p_parent_id);
  ELSIF p_parent_type = 'invoice' THEN
    RETURN EXISTS (SELECT 1 FROM proc.supplier_invoices WHERE id = p_parent_id);
  END IF;
  RETURN false;
END;
$function$;
