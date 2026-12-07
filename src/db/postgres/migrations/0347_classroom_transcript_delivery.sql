-- Text delivery is independent of the compressed recording and tail ASR.
DO $$ DECLARE definition text; previous text; BEGIN
 definition:=pg_get_functiondef('claim_course_work_v1(text)'::regprocedure);
 previous:=definition;
 definition:=replace(definition,$old$i.state='queued' AND i.run_after<=now()$old$,
  $new$i.state='queued' AND i.run_after<=now()
 AND (coalesce(i.input->>'recordingUploadProtocol','0')<>'6' OR current_setting('app.transcript_delivery_protocol',true)='6')$new$);
 IF definition=previous THEN RAISE EXCEPTION 'transcript_delivery_protocol_boundary_not_found'; END IF;
 previous:=definition;
 definition:=replace(definition,$old$i.kind<>'finalize' OR NOT EXISTS(SELECT 1 FROM course_work_items dependency$old$,
  $new$i.kind<>'finalize' OR EXISTS(SELECT 1 FROM classroom_records r WHERE r.id=i.session_id) OR NOT EXISTS(SELECT 1 FROM course_work_items dependency$new$);
 IF definition=previous THEN RAISE EXCEPTION 'transcript_delivery_dependency_boundary_not_found'; END IF;
 -- Runnable note sections take precedence over their polling finalizer.
 previous:=definition;
 definition:=replace(definition,'ORDER BY (i.kind=''live_questions''),','ORDER BY (i.kind=''live_questions''),(i.kind=''finalize''),');
 IF definition=previous THEN RAISE EXCEPTION 'transcript_delivery_priority_boundary_not_found'; END IF;
 EXECUTE definition;
END $$;

CREATE FUNCTION claim_course_work_v7(p_lane text) RETURNS SETOF course_work_items
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$ BEGIN
 PERFORM set_config('app.transcript_delivery_protocol','6',true);
 RETURN QUERY SELECT * FROM claim_course_work_v6(p_lane);
END $$;
REVOKE ALL ON FUNCTION claim_course_work_v7(text) FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'claim_course_work_v6(text)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION claim_course_work_v7(text) TO %I',r.rolname);
 END LOOP;
END $$;

UPDATE course_work_items w SET input=input||'{"recordingUploadProtocol":6}'::jsonb
WHERE kind='finalize' AND state='queued' AND EXISTS(SELECT 1 FROM classroom_records r WHERE r.id=w.session_id);
