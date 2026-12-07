-- Keep optional diagrams from occupying the normal note-generation lane.
DO $$ DECLARE definition text;previous text;BEGIN
 definition:=pg_get_functiondef('claim_course_job_lane_v1(text)'::regprocedure);previous:=definition;
 definition:=replace(definition,'WHERE j.state=''queued'' AND',
  'WHERE j.state=''queued'' AND (coalesce(current_setting(''app.note_visual_lane'',true),'''')='''' OR (current_setting(''app.note_visual_lane'',true)=''visual'')=(coalesce(j.input->>''mode'','''')=''note-visual'')) AND');
 IF definition=previous OR position('app.note_visual_lane' IN definition)=0 THEN RAISE EXCEPTION 'note_visual_lane_boundary_missing';END IF;
 EXECUTE definition;
END $$;
CREATE FUNCTION claim_course_job_lane_v4(p_lane text) RETURNS SETOF course_jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 PERFORM set_config('app.note_visual_lane',CASE WHEN p_lane='visual' THEN 'visual' ELSE 'normal' END,true);
 RETURN QUERY SELECT * FROM claim_course_job_lane_v3(CASE WHEN p_lane='visual' THEN 'background' ELSE p_lane END);
END $$;
REVOKE ALL ON FUNCTION claim_course_job_lane_v4(text) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'claim_course_job_lane_v3(text)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION claim_course_job_lane_v4(text) TO %I',r.rolname);
 END LOOP;
END $$;
