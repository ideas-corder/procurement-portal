-- 089_onboarding_docs_invoice_review.sql
--
-- User request 2026-12-15.
--
-- Vendor onboarding form:
--   * contact phone, Pakistani mobile format 03XXXXXXXXX (11 digits)
--   * "Other" category: the applicant types its own (letters and spaces, max 50)
--   * supporting documents: 1 to 10 files, stored as attachments with the new
--     parent type 'vendor_app'
-- Old applications keep NULL in the new columns.
--
-- Supplier invoices:
--   * staff accept or reject an invoice, with a note (required on reject)
--   * a rejected invoice can be fixed and uploaded again by the supplier, which
--     puts it back to Submitted

BEGIN;

ALTER TABLE core.vendor_applications ADD COLUMN IF NOT EXISTS contact_phone text;
ALTER TABLE core.vendor_applications ADD COLUMN IF NOT EXISTS other_category text;
ALTER TABLE core.vendor_applications DROP CONSTRAINT IF EXISTS vendor_applications_phone_format;
ALTER TABLE core.vendor_applications ADD CONSTRAINT vendor_applications_phone_format
  CHECK (contact_phone IS NULL OR contact_phone ~ '^03[0-9]{9}$');
ALTER TABLE core.vendor_applications DROP CONSTRAINT IF EXISTS vendor_applications_other_category_format;
ALTER TABLE core.vendor_applications ADD CONSTRAINT vendor_applications_other_category_format
  CHECK (other_category IS NULL OR other_category ~ '^[A-Za-z][A-Za-z ]{0,49}$');

ALTER TABLE core.attachment_registry DROP CONSTRAINT IF EXISTS attachment_registry_parent_type_check;
ALTER TABLE core.attachment_registry ADD CONSTRAINT attachment_registry_parent_type_check
  CHECK (parent_type = ANY (ARRAY['pr', 'quote', 'rfq', 'invoice', 'vendor_app']));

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
  ELSIF p_parent_type = 'vendor_app' THEN
    RETURN EXISTS (SELECT 1 FROM core.vendor_applications WHERE id = p_parent_id);
  END IF;
  RETURN false;
END;
$function$;

ALTER TABLE proc.supplier_invoices ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'Submitted';
ALTER TABLE proc.supplier_invoices DROP CONSTRAINT IF EXISTS supplier_invoices_status_check;
ALTER TABLE proc.supplier_invoices ADD CONSTRAINT supplier_invoices_status_check
  CHECK (status IN ('Submitted', 'Accepted', 'Rejected'));
ALTER TABLE proc.supplier_invoices ADD COLUMN IF NOT EXISTS review_note text;
ALTER TABLE proc.supplier_invoices ADD COLUMN IF NOT EXISTS reviewed_by_user_id uuid REFERENCES core.users(id);
ALTER TABLE proc.supplier_invoices ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;
ALTER TABLE proc.supplier_invoices ADD COLUMN IF NOT EXISTS updated_at timestamptz;
ALTER TABLE proc.supplier_invoices DROP CONSTRAINT IF EXISTS supplier_invoices_reject_note;
ALTER TABLE proc.supplier_invoices ADD CONSTRAINT supplier_invoices_reject_note
  CHECK (status <> 'Rejected' OR length(btrim(coalesce(review_note, ''))) > 0);

COMMIT;
