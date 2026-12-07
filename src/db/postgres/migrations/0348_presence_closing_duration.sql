-- A fresh closing heartbeat confirms the end of the preceding visible interval.
-- Preserve day totals and measurement state. Missing/stale observations stay unknown.
DO $$ DECLARE definition text; previous text; BEGIN
 definition:=pg_get_functiondef('record_activity_v2(uuid,text,boolean,boolean)'::regprocedure);
 previous:='IF was_active AND is_active AND last_at>=';
 IF position(previous IN definition)=0 THEN RAISE EXCEPTION 'presence_closing_interval_boundary_missing'; END IF;
 EXECUTE replace(definition,previous,'IF was_active AND last_at>=');
END $$;
COMMENT ON FUNCTION record_activity_v2(uuid,text,boolean,boolean) IS 'Foreground dwell includes fresh closing intervals since migration 0348. Hidden/stale gaps do not count, canonical identities deduplicate tabs, historical totals are preserved without backfill.';
