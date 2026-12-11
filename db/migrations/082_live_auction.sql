-- 082_live_auction.sql
--
-- Live auction with auto-extend (user request 2026-12-11).
--
-- A tender is now either 'sealed' (today's behaviour: one final bid, nothing
-- visible until the deadline) or 'auction': suppliers may lower their own bid
-- as often as they like before the deadline, and a bid that arrives in the last
-- few minutes moves the deadline forward ("added time"), at most a set number
-- of times. The tender's creator sets the three numbers; they cannot change
-- once bidding has started (enforced in the API).

ALTER TABLE proc.rfq
  ADD COLUMN IF NOT EXISTS bidding_mode text NOT NULL DEFAULT 'sealed',
  ADD COLUMN IF NOT EXISTS auction_extend_window_minutes int,
  ADD COLUMN IF NOT EXISTS auction_extend_by_minutes int,
  ADD COLUMN IF NOT EXISTS auction_extend_max int,
  ADD COLUMN IF NOT EXISTS auction_extend_count int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS auction_min_decrement_pct numeric(5,2);

DO $$ BEGIN
  ALTER TABLE proc.rfq ADD CONSTRAINT rfq_bidding_mode_check CHECK (bidding_mode IN ('sealed', 'auction'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- An auction is an open tender with all three numbers set and sane; a sealed
-- tender carries none of them.
DO $$ BEGIN
  ALTER TABLE proc.rfq ADD CONSTRAINT rfq_auction_settings CHECK (
    (bidding_mode = 'sealed'
       AND auction_extend_window_minutes IS NULL AND auction_extend_by_minutes IS NULL
       AND auction_extend_max IS NULL AND auction_min_decrement_pct IS NULL AND auction_extend_count = 0)
    OR
    (bidding_mode = 'auction' AND sourcing_mode = 'open_tender'
       AND auction_extend_window_minutes BETWEEN 1 AND 1440
       AND auction_extend_by_minutes BETWEEN 1 AND 1440
       AND auction_extend_max BETWEEN 0 AND 50
       AND auction_extend_count BETWEEN 0 AND auction_extend_max
       AND (auction_min_decrement_pct IS NULL OR auction_min_decrement_pct BETWEEN 0 AND 50))
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Every extension, for the tender page and the audit trail.
CREATE TABLE IF NOT EXISTS proc.rfq_extensions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rfq_id       uuid NOT NULL REFERENCES proc.rfq(id),
  n            int  NOT NULL,
  old_deadline timestamptz NOT NULL,
  new_deadline timestamptz NOT NULL,
  vendor_id    uuid REFERENCES core.vendors(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rfq_id, n),
  CHECK (new_deadline > old_deadline)
);

-- The moment a bid is placed on a live auction, in ONE statement.
--
-- The API runs each statement through its own psql call (no real multi-statement
-- transaction), so "is bidding still open?" and "does this bid extend the
-- deadline?" must be decided together, under a row lock, by the database clock:
-- two bids in the same second cannot both see the old deadline, and a bid that
-- was accepted before the deadline keeps its place even if the quotation row is
-- written a few milliseconds later. Raises when bidding is closed.
CREATE OR REPLACE FUNCTION proc.fn_auction_claim(p_rfq uuid, p_vendor uuid)
RETURNS TABLE (deadline_at timestamptz, extended boolean, extend_count int, old_deadline timestamptz)
LANGUAGE plpgsql AS $$
DECLARE
  r proc.rfq%ROWTYPE;
  v_new timestamptz;
BEGIN
  SELECT * INTO r FROM proc.rfq WHERE id = p_rfq FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tender not found.' USING ERRCODE = 'no_data_found';
  END IF;
  IF r.bidding_mode <> 'auction' THEN
    RAISE EXCEPTION 'Tender % is not a live auction.', r.rfq_number USING ERRCODE = 'check_violation';
  END IF;
  IF r.state <> 'Open' OR r.deadline_at <= now() THEN
    RAISE EXCEPTION 'Bidding on % closed at %.', r.rfq_number, r.deadline_at USING ERRCODE = 'check_violation';
  END IF;

  IF now() > r.deadline_at - make_interval(mins => r.auction_extend_window_minutes)
     AND r.auction_extend_count < r.auction_extend_max THEN
    v_new := r.deadline_at + make_interval(mins => r.auction_extend_by_minutes);
    UPDATE proc.rfq
       SET deadline_at = v_new, auction_extend_count = r.auction_extend_count + 1
     WHERE id = p_rfq;
    INSERT INTO proc.rfq_extensions (rfq_id, n, old_deadline, new_deadline, vendor_id)
    VALUES (p_rfq, r.auction_extend_count + 1, r.deadline_at, v_new, p_vendor);
    INSERT INTO audit.audit_log (actor_user_id, entity, entity_id, action, before, after, reason)
    VALUES (NULL, 'proc.rfq', p_rfq::text, 'update',
            jsonb_build_object('deadline_at', r.deadline_at, 'extend_count', r.auction_extend_count),
            jsonb_build_object('deadline_at', v_new, 'extend_count', r.auction_extend_count + 1),
            'live auction: bid in the last minutes extended the deadline');
    RETURN QUERY SELECT v_new, true, r.auction_extend_count + 1, r.deadline_at;
  ELSE
    RETURN QUERY SELECT r.deadline_at, false, r.auction_extend_count, r.deadline_at;
  END IF;
END $$;

-- Undo one extension when the bid that caused it could not be stored after
-- all (a database error between the claim and the quotation insert). Only the
-- latest extension, only if nothing moved since.
CREATE OR REPLACE FUNCTION proc.fn_auction_unclaim(p_rfq uuid, p_count int)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE e proc.rfq_extensions%ROWTYPE;
BEGIN
  SELECT * INTO e FROM proc.rfq_extensions WHERE rfq_id = p_rfq AND n = p_count;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE proc.rfq SET deadline_at = e.old_deadline, auction_extend_count = p_count - 1
   WHERE id = p_rfq AND auction_extend_count = p_count AND deadline_at = e.new_deadline;
  IF NOT FOUND THEN RETURN false; END IF;
  DELETE FROM proc.rfq_extensions WHERE id = e.id;
  INSERT INTO audit.audit_log (actor_user_id, entity, entity_id, action, before, after, reason)
  VALUES (NULL, 'proc.rfq', p_rfq::text, 'update',
          jsonb_build_object('deadline_at', e.new_deadline), jsonb_build_object('deadline_at', e.old_deadline),
          'live auction: extension undone (the bid could not be stored)');
  RETURN true;
END $$;
