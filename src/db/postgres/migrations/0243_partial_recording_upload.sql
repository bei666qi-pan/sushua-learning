-- The frozen stop manifest describes intended bytes. upload_complete is a
-- separate delivery fact; verified available audio can be processed meanwhile.
ALTER TABLE classroom_records ADD COLUMN upload_complete boolean NOT NULL DEFAULT true;
DO $$ DECLARE definition text;previous text;BEGIN
 definition:=pg_get_functiondef('claim_course_work_v1(text)'::regprocedure);previous:=definition;
 definition:=replace(definition,$old$i.state='queued' AND i.run_after<=now()$old$,
  $new$i.state='queued' AND i.run_after<=now() AND (coalesce(i.input->>'recordingUploadProtocol','0')<>'4' OR current_setting('app.partial_recording_protocol',true)='4')$new$);
 IF definition=previous THEN RAISE EXCEPTION 'partial_recording_claim_boundary_not_found';END IF;
 EXECUTE definition;
 -- Partial processing reserves only the verified available audio, not a missing
 -- tail in the browser's clock. Later upload passes share the session ledger.
 definition:=pg_get_functiondef('energy_work_begin_v1(text,uuid)'::regprocedure);previous:=definition;
 definition:=replace(definition,'ceil(s.duration_ms/300000.0)',
  'ceil(least(s.duration_ms,coalesce((SELECT coalesce(r.audio_duration_ms,0) FROM classroom_records r WHERE r.id=s.id AND NOT r.upload_complete),s.duration_ms))/300000.0)');
 IF definition=previous THEN RAISE EXCEPTION 'partial_recording_energy_boundary_not_found';END IF;
 EXECUTE definition;
END $$;
CREATE FUNCTION claim_course_work_v4(p_lane text) RETURNS SETOF course_work_items
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 PERFORM set_config('app.partial_recording_protocol','4',true);
 RETURN QUERY SELECT * FROM claim_course_work_v3(p_lane);
END $$;
REVOKE ALL ON FUNCTION claim_course_work_v4(text) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'claim_course_work_v3(text)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION claim_course_work_v4(text) TO %I',r.rolname);
 END LOOP;
END $$;
