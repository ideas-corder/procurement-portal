-- 081_quotation_version_unique.sql
--
-- Audit A8 (2026-11): one version number per vendor per RFQ.
--
-- The "this vendor already has a live bid" check and the INSERT are separate
-- statements (DbService runs each through its own psql call), so two requests
-- arriving together both passed the check and both wrote V1 – two live bids
-- from one supplier on a sealed tender, at different prices. Every write path
-- numbers the new row from the vendor's existing versions, so this index makes
-- the second of two simultaneous writes fail instead of duplicating. The API
-- turns that failure into a 409.
--
-- Deliberately NOT "one Submitted row per vendor": negotiate inserts the new
-- version before retiring the old one, so two Submitted rows exist for a moment
-- by design.
--
-- Checked before writing: no existing (rfq_id, vendor_id, version) duplicates.

CREATE UNIQUE INDEX IF NOT EXISTS uq_quotations_rfq_vendor_version
  ON proc.quotations (rfq_id, vendor_id, version);

-- Now redundant: the unique index serves the same lookups.
DROP INDEX IF EXISTS proc.idx_quotations_version;
