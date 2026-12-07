-- Old workers must never treat an original-reading edit as a study-note job.
DO $$ DECLARE definition text;boundary text:='WHERE j.state=''queued''';BEGIN
 definition:=pg_get_functiondef('claim_course_job_lane_v1(text)'::regprocedure);
 IF position(boundary IN definition)=0 THEN RAISE EXCEPTION 'document_worker_boundary_missing';END IF;
 EXECUTE replace(definition,boundary,boundary||' AND (j.input->>''mode'' IS DISTINCT FROM ''document-organize'' OR current_setting(''app.document_organization_protocol'',true)=''1'')');
END $$;
CREATE FUNCTION claim_course_job_lane_v5(p_lane text) RETURNS SETOF course_jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE previous text;BEGIN
 previous:=current_setting('app.document_organization_protocol',true);
 PERFORM set_config('app.document_organization_protocol','1',true);
 RETURN QUERY SELECT * FROM claim_course_job_lane_v4(p_lane);
 PERFORM set_config('app.document_organization_protocol',coalesce(previous,''),true);
END $$;
REVOKE ALL ON FUNCTION claim_course_job_lane_v5(text) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'claim_course_job_lane_v4(text)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION claim_course_job_lane_v5(text) TO %I',r.rolname);
 END LOOP;
END $$;
CREATE OR REPLACE FUNCTION erase_document_organization_v1() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 UPDATE course_jobs SET state='cancelled',updated_at=now() WHERE workspace_id=OLD.workspace_id AND input->>'mode'='document-organize' AND input->>'documentVersionId'=OLD.id::text AND state IN('queued','running');
 DELETE FROM course_jobs WHERE workspace_id=OLD.workspace_id AND input->>'mode'='document-organize' AND input->>'documentVersionId'=OLD.id::text;
 RETURN OLD;
END $$;
