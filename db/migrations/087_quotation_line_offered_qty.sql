-- 087_quotation_line_offered_qty.sql
--
-- Partial quantity bids (user request 2026-12-11): a tender asks for 100
-- laptops, a supplier that has 50 bids for 50. The quantity a supplier OFFERS
-- on a line is stored here; NULL means "the full RFQ quantity", which is what
-- every quotation before this migration offered, so nothing old changes.
--
-- Not bidding on an item at all stays what it always was: declined = true.
-- The API allows a partial quantity only on direct, sealed open tenders (no
-- PR / comparative statement, no live auction), where the approval screen
-- shows it; elsewhere every line must offer the full quantity.

BEGIN;

ALTER TABLE proc.quotation_lines
  ADD COLUMN IF NOT EXISTS offered_qty numeric(18,3);

ALTER TABLE proc.quotation_lines DROP CONSTRAINT IF EXISTS quotation_lines_offered_qty_positive;
ALTER TABLE proc.quotation_lines
  ADD CONSTRAINT quotation_lines_offered_qty_positive CHECK (offered_qty IS NULL OR offered_qty > 0);

COMMENT ON COLUMN proc.quotation_lines.offered_qty IS
  'Quantity the supplier offers on this line; NULL = the full RFQ line quantity.';

COMMIT;
