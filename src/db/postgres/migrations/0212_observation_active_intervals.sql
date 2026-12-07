-- Count only intervals whose two endpoints are active; idle/hidden transitions are uncertain.
DO $$ DECLARE definition text; previous text; BEGIN
 definition:=pg_get_functiondef('record_activity_v2(uuid,text,boolean,boolean)'::regprocedure);previous:=definition;
 definition:=replace(definition,'IF was_active AND last_at>=','IF was_active AND is_active AND last_at>=');
 IF definition=previous THEN RAISE EXCEPTION 'activity_interval_not_updated'; END IF;
 EXECUTE definition;
 -- The legacy operational report must use the same merged-person denominator as stay reports.
 definition:=pg_get_functiondef('admin_operations_v1(integer)'::regprocedure);
 definition:=replace(definition,'SELECT learner_id,sum(active_seconds) AS seconds FROM learner_activity_days WHERE day BETWEEN today-(p_days-1) AND today GROUP BY learner_id',
 'SELECT i.canonical_id,sum(a.active_seconds) AS seconds FROM learner_activity_days a JOIN console_identities_v1() i ON i.id=a.learner_id WHERE a.day BETWEEN today-(p_days-1) AND today GROUP BY i.canonical_id');
 EXECUTE definition;
END $$;
