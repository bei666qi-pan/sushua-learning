-- Course sessions are user actions; slices, internal work and generated batches are not.
DO $$ DECLARE definition text; BEGIN
 definition:=pg_get_functiondef('console_user_activity_v1(text,integer,integer)'::regprocedure);
 definition:=replace(definition,$needle$UNION ALL SELECT 'upload:'$needle$,$replacement$
 UNION ALL SELECT 'session:'||id,'session_'||kind,NULL,created_at,'saved',state FROM course_sessions WHERE learner_id IN(SELECT id FROM ids) AND created_at>=since AND created_at<=now()
 UNION ALL SELECT 'check:'||id,'class_check_requested',NULL,created_at,'saved',state FROM course_learning_checks WHERE learner_id IN(SELECT id FROM ids) AND NOT automatic AND created_at>=since AND created_at<=now()
 UNION ALL SELECT 'retest:'||id,'retest_completed',NULL,completed_at,'saved',state FROM course_retests WHERE learner_id IN(SELECT id FROM ids) AND completed_at>=since AND completed_at<=now()
 UNION ALL SELECT 'upload:'$replacement$);
 EXECUTE definition;
END $$;
CREATE INDEX course_sessions_observation_time ON course_sessions(learner_id,created_at DESC,id);
CREATE INDEX course_jobs_observation_time ON course_jobs(learner_id,created_at DESC,id);
CREATE INDEX learning_preparations_observation_time ON learning_preparations(learner_id,created_at DESC,id);

-- A delayed visible pulse must never overwrite a newer hidden/page-change pulse.
ALTER TABLE learner_presence_tabs ADD COLUMN sequence bigint NOT NULL DEFAULT 0;
CREATE FUNCTION record_activity_v3(p_tab uuid,p_path text,p_visible boolean,p_active boolean,p_sequence bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE who uuid:=app_current_learner_id(); previous bigint;
BEGIN
 IF who IS NULL THEN RAISE EXCEPTION 'activity_identity_required'; END IF;
 IF p_sequence IS NULL OR p_sequence NOT BETWEEN 1 AND 9007199254740991 THEN RAISE EXCEPTION 'invalid_activity'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('activity-order:'||who::text,0));
 SELECT sequence INTO previous FROM learner_presence_tabs WHERE learner_id=who AND tab_id=p_tab;
 IF previous IS NOT NULL AND p_sequence<=previous THEN RETURN; END IF;
 PERFORM record_activity_v2(p_tab,p_path,p_visible,p_active);
 UPDATE learner_presence_tabs SET sequence=p_sequence WHERE learner_id=who AND tab_id=p_tab;
END $$;
REVOKE ALL ON FUNCTION record_activity_v3(uuid,text,boolean,boolean,bigint) FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'record_activity_v2(uuid,text,boolean,boolean)','EXECUTE') LOOP
 EXECUTE format('GRANT EXECUTE ON FUNCTION record_activity_v3(uuid,text,boolean,boolean,bigint) TO %I',r.rolname);
 END LOOP;
END $$;
