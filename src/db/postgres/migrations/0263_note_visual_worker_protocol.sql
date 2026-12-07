-- Old workers must not interpret an interactive visual job as a normal note.
DO $$ DECLARE signature text;definition text;previous text;BEGIN
 FOREACH signature IN ARRAY ARRAY['claim_course_job_lane_v1(text)','claim_course_job_v1()'] LOOP
  definition:=pg_get_functiondef(signature::regprocedure);previous:=definition;
  definition:=replace(definition,'WHERE j.state=''queued'' AND',
   'WHERE j.state=''queued'' AND (coalesce(j.input->>''mode'','''') NOT IN (''note-visual'',''visualize'') OR current_setting(''app.note_visual_protocol'',true)=''1'') AND');
  definition:=replace(definition,'),j.last_served_at,j.created_at',
   '),CASE WHEN j.input->>''mode''=''note-visual'' THEN 1 ELSE 0 END,j.last_served_at,j.created_at');
  IF definition=previous OR position('app.note_visual_protocol' IN definition)=0 THEN RAISE EXCEPTION 'note_visual_claim_boundary_missing';END IF;
  EXECUTE definition;
 END LOOP;
END $$;
CREATE FUNCTION claim_course_job_lane_v3(p_lane text) RETURNS SETOF course_jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 PERFORM set_config('app.note_visual_protocol','1',true);
 RETURN QUERY SELECT * FROM claim_course_job_lane_v2(p_lane);
END $$;
REVOKE ALL ON FUNCTION claim_course_job_lane_v3(text) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'claim_course_job_lane_v2(text)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION claim_course_job_lane_v3(text) TO %I',r.rolname);
 END LOOP;
END $$;
