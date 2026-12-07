-- Older consumers concatenate compressed chunks and cannot safely handle a
-- recording resumed with a new MediaRecorder container.
DO $$ DECLARE definition text;previous text;BEGIN
 definition:=pg_get_functiondef('claim_course_work_v1(text)'::regprocedure);previous:=definition;
 definition:=replace(definition,$old$i.state='queued' AND i.run_after<=now()$old$,
  $new$i.state='queued' AND i.run_after<=now() AND (coalesce(i.input->>'recordingUploadProtocol','0')<>'5' OR current_setting('app.segmented_recording_protocol',true)='5')$new$);
 IF definition=previous THEN RAISE EXCEPTION 'segmented_recording_claim_boundary_not_found';END IF;
 EXECUTE definition;
END $$;
CREATE FUNCTION claim_course_work_v5(p_lane text) RETURNS SETOF course_work_items
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 PERFORM set_config('app.segmented_recording_protocol','5',true);
 RETURN QUERY SELECT * FROM claim_course_work_v4(p_lane);
END $$;
REVOKE ALL ON FUNCTION claim_course_work_v5(text) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'claim_course_work_v4(text)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION claim_course_work_v5(text) TO %I',r.rolname);
 END LOOP;
END $$;
