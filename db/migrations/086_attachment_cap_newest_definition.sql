-- 086_attachment_cap_newest_definition.sql
--
-- Audit C7. The deploy bootstrap applied 036 AFTER 038 (036 waits for the seed),
-- so databases built by it – the laptop one included – kept 036's
-- core.fn_pr_attachment_cap_bytes(), which silently assumes 25 MB when the
-- limit is not configured. 038 replaced that on purpose: refuse instead of
-- assuming a limit. This puts 038's definition back. deploy/migrate.sh now
-- re-applies such overridden migrations itself, so new databases are right.
--
-- Same result as before wherever core.settings has attachmentTotalMaxBytes
-- (the seed and 038 both write it).

BEGIN;

CREATE OR REPLACE FUNCTION core.fn_pr_attachment_cap_bytes()
 RETURNS bigint
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
  cap bigint;
BEGIN
  SELECT (value #>> '{}')::bigint INTO cap
    FROM core.settings WHERE key = 'attachmentTotalMaxBytes';
  IF cap IS NULL THEN
    RAISE EXCEPTION
      'attachment limits are not configured: core.settings has no attachmentTotalMaxBytes row. '
      'Set ATTACHMENT_TOTAL_MAX_BYTES in the environment or create the row. Refusing rather than assuming a limit.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF cap <= 0 THEN
    RAISE EXCEPTION 'attachmentTotalMaxBytes is % — a limit must be positive', cap
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN cap;
END;
$function$

;

COMMIT;
