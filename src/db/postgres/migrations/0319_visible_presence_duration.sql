-- Foreground dwell includes quiet reading. Interaction remains a separate online signal.
-- Keep existing day totals: pre-change visibility intervals cannot be reconstructed.
DO $$ DECLARE definition text;old text;BEGIN
 definition:=pg_get_functiondef('record_activity_v2(uuid,text,boolean,boolean)'::regprocedure);
 old:='t.learner_id=ANY(members) AND t.visible AND t.active AND t.seen_at>=at-interval ''45 seconds''';
 IF position(old in definition)=0 THEN RAISE EXCEPTION 'presence_duration_boundary_missing';END IF;
 EXECUTE replace(definition,old,'t.learner_id=ANY(members) AND t.visible AND t.seen_at>=at-interval ''45 seconds''');
END $$;
-- Start the new measurement at the next confirmed visible heartbeat, never backfill.
UPDATE learner_presence SET measured_active=false,measured_at=NULL;
COMMENT ON FUNCTION record_activity_v2(uuid,text,boolean,boolean) IS 'Foreground dwell since migration 0319; pre-migration daily totals retain interaction-based history. Visible idle counts, hidden/stale gaps do not, canonical identities deduplicate tabs.';
