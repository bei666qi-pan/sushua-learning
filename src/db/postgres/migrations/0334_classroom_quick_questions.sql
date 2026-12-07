ALTER TABLE course_work_items DROP CONSTRAINT course_work_items_kind_check;
ALTER TABLE course_work_items ADD CONSTRAINT course_work_items_kind_check
 CHECK(kind IN ('asr','section','finalize','live_summary','live_questions'));

CREATE UNIQUE INDEX course_live_questions_active ON course_work_items(session_id)
 WHERE kind='live_questions' AND state IN ('queued','running');
CREATE INDEX course_live_questions_recent ON course_work_items(session_id,created_at DESC,id DESC)
 WHERE kind='live_questions';
DROP INDEX course_work_unsettled_session;
CREATE INDEX course_work_unsettled_session ON course_work_items(session_id)
 WHERE state IN ('queued','running') AND kind NOT IN ('live_summary','live_questions');

-- Preserve the existing fairness, recording protocols and manual note recovery.
-- Optional question suggestions never become a prerequisite of finalization.
DO $$ DECLARE definition text;previous text;BEGIN
 definition:=pg_get_functiondef('claim_course_work_v1(text)'::regprocedure);previous:=definition;
 definition:=replace(definition,$old$i.state='queued' AND i.run_after<=now()$old$,
  $new$i.state='queued' AND i.run_after<=now()
 AND (i.kind<>'live_questions' OR current_setting('app.classroom_questions_protocol',true)='1')$new$);
 IF definition=previous THEN RAISE EXCEPTION 'classroom_questions_claim_boundary_not_found';END IF;
 previous:=definition;
 definition:=replace(definition,$old$dependency.kind<>'live_summary'$old$,$new$dependency.kind NOT IN ('live_summary','live_questions')$new$);
 IF definition=previous THEN RAISE EXCEPTION 'classroom_questions_finalize_boundary_not_found';END IF;
 previous:=definition;
 definition:=replace(definition,$old$i.kind='live_summary'$old$,$new$i.kind IN ('live_summary','live_questions')$new$);
 IF definition=previous THEN RAISE EXCEPTION 'classroom_questions_terminal_boundary_not_found';END IF;
 previous:=definition;
 definition:=replace(definition,'ORDER BY (SELECT max','ORDER BY (i.kind=''live_questions''),(SELECT max');
 IF definition=previous THEN RAISE EXCEPTION 'classroom_questions_priority_boundary_not_found';END IF;
 EXECUTE definition;
END $$;

CREATE FUNCTION claim_course_work_v6(p_lane text) RETURNS SETOF course_work_items
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 PERFORM set_config('app.classroom_questions_protocol','1',true);
 RETURN QUERY SELECT * FROM claim_course_work_v5(p_lane);
END $$;
REVOKE ALL ON FUNCTION claim_course_work_v6(text) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'claim_course_work_v5(text)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION claim_course_work_v6(text) TO %I',r.rolname);
 END LOOP;
END $$;
