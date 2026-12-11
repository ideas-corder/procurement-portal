-- 085_pr_lines_financial_dimensions.sql
--
-- Audit C7: proc.pr_lines.financial_dimensions is read and written by the API
-- (pr.service, po.service, d365 payload, pack lock) but no migration ever
-- created it – it was added by hand on the laptop database. A fresh deploy
-- therefore had no such column and every PR create failed.
--
-- Same shape as on the existing database: jsonb NOT NULL DEFAULT '{}'.
-- IF NOT EXISTS keeps this a no-op where the column is already there.

BEGIN;

ALTER TABLE proc.pr_lines
  ADD COLUMN IF NOT EXISTS financial_dimensions jsonb NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN proc.pr_lines.financial_dimensions IS
  'D365 financial dimensions chosen for this line (key -> value). Empty object when none.';

COMMIT;
