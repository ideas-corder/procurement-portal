-- 080 · Direct tenders: procurement creates, publishes and approves a tender on its own
-- ============================================================================
--
-- WHAT CHANGES
-- ------------
-- Until now an open tender always sat behind a purchase requisition (PR ->
-- HOD -> procurement -> tender -> CS -> finance -> D365). The business now wants
-- tenders as a SEPARATE, simple flow:
--
--   procurement creates a tender and publishes it  ->  it is live
--   suppliers bid (sealed until the deadline)
--   after the deadline procurement approves ONE supplier  ->  done
--
-- No requester, no HOD, no CS, no finance. The tender keeps living in proc.rfq
-- (sourcing_mode = 'open_tender') so everything already built for tenders keeps
-- working unchanged: supplier bidding, one final bid, sealed prices, the
-- deadline auto-close, tender documents and the public board.
--
--   1. proc.rfq.pr_id may be NULL — for an open tender only. An invited RFQ
--      still needs its PR.
--   2. proc.rfq_lines.pr_line_id may be NULL, and a line carries its own
--      category (proc.rfq_lines.category) — that is what decides which
--      suppliers may bid. A line must have one or the other.
--   3. The approval is recorded on the tender: awarded_vendor_id, awarded_at,
--      awarded_by_user_id, award_note. A tender is awarded at most once.
--
-- The quotation freeze trigger (fn_quotes_frozen_outside_procurement) already
-- lets a quotation through when its RFQ has no PR, so no change is needed there.
--
-- FRESH-DATABASE SAFETY
-- ---------------------
-- Schema only; the post-condition reads no rows.

BEGIN;

-- ── 1 · a tender needs no PR ────────────────────────────────────────────────
ALTER TABLE proc.rfq ALTER COLUMN pr_id DROP NOT NULL;
ALTER TABLE proc.rfq DROP CONSTRAINT IF EXISTS rfq_pr_required_unless_tender;
ALTER TABLE proc.rfq ADD CONSTRAINT rfq_pr_required_unless_tender
  CHECK (pr_id IS NOT NULL OR sourcing_mode = 'open_tender');

-- ── 2 · a tender line names its own category ───────────────────────────────
ALTER TABLE proc.rfq_lines ALTER COLUMN pr_line_id DROP NOT NULL;
ALTER TABLE proc.rfq_lines ADD COLUMN IF NOT EXISTS category text REFERENCES core.categories(code);
ALTER TABLE proc.rfq_lines DROP CONSTRAINT IF EXISTS rfq_lines_source_check;
ALTER TABLE proc.rfq_lines ADD CONSTRAINT rfq_lines_source_check
  CHECK (pr_line_id IS NOT NULL OR category IS NOT NULL);

-- ── 3 · the approved supplier ───────────────────────────────────────────────
ALTER TABLE proc.rfq ADD COLUMN IF NOT EXISTS awarded_vendor_id uuid REFERENCES core.vendors(id);
ALTER TABLE proc.rfq ADD COLUMN IF NOT EXISTS awarded_at timestamptz;
ALTER TABLE proc.rfq ADD COLUMN IF NOT EXISTS awarded_by_user_id uuid REFERENCES core.users(id);
ALTER TABLE proc.rfq ADD COLUMN IF NOT EXISTS award_note text;
ALTER TABLE proc.rfq DROP CONSTRAINT IF EXISTS rfq_award_shape;
ALTER TABLE proc.rfq ADD CONSTRAINT rfq_award_shape CHECK (
      (awarded_vendor_id IS NULL AND awarded_at IS NULL)
   OR (awarded_vendor_id IS NOT NULL AND awarded_at IS NOT NULL AND sourcing_mode = 'open_tender'));

COMMENT ON COLUMN proc.rfq.awarded_vendor_id IS
  'Direct tenders: the supplier procurement approved after the deadline.';

-- ── post-condition ──────────────────────────────────────────────────────────
DO $$
BEGIN
  IF (SELECT is_nullable FROM information_schema.columns
       WHERE table_schema = 'proc' AND table_name = 'rfq' AND column_name = 'pr_id') <> 'YES' THEN
    RAISE EXCEPTION 'migration 080: proc.rfq.pr_id is still NOT NULL';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'proc' AND table_name = 'rfq_lines' AND column_name = 'category') THEN
    RAISE EXCEPTION 'migration 080: proc.rfq_lines.category missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rfq_pr_required_unless_tender') THEN
    RAISE EXCEPTION 'migration 080: invited RFQs would no longer require a PR';
  END IF;
END $$;

COMMIT;
