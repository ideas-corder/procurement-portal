-- 083_tender_approvals.sql
--
-- A direct tender may now have MORE THAN ONE approved supplier (user request
-- 2026-12-11: "procurement can approve someone else too - not approve one and
-- finished"). Each approval is a row here, with the email that told the
-- supplier. proc.rfq.awarded_vendor_id keeps the FIRST approval, so every
-- screen and check written for a single award keeps working.

CREATE TABLE IF NOT EXISTS proc.rfq_approvals (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rfq_id              uuid NOT NULL REFERENCES proc.rfq(id),
  vendor_id           uuid NOT NULL REFERENCES core.vendors(id),
  quotation_id        uuid NOT NULL REFERENCES proc.quotations(id),
  approved_by_user_id uuid REFERENCES core.users(id),
  approved_at         timestamptz NOT NULL DEFAULT now(),
  note                text CHECK (note IS NULL OR length(note) <= 1000),
  email_outbox_id     bigint REFERENCES core.email_outbox(id),
  UNIQUE (rfq_id, vendor_id)
);
CREATE INDEX IF NOT EXISTS idx_rfq_approvals_vendor ON proc.rfq_approvals (vendor_id);

-- Earlier single approvals become the first row of their tender.
INSERT INTO proc.rfq_approvals (rfq_id, vendor_id, quotation_id, approved_by_user_id, approved_at, note)
SELECT rf.id, rf.awarded_vendor_id, q.id, rf.awarded_by_user_id, rf.awarded_at, rf.award_note
  FROM proc.rfq rf
  JOIN LATERAL (SELECT qq.id FROM proc.quotations qq
                 WHERE qq.rfq_id = rf.id AND qq.vendor_id = rf.awarded_vendor_id
                 ORDER BY qq.version DESC LIMIT 1) q ON true
 WHERE rf.awarded_vendor_id IS NOT NULL
ON CONFLICT (rfq_id, vendor_id) DO NOTHING;
