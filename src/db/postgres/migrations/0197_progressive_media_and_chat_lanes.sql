ALTER TABLE course_sessions ADD COLUMN source_url text;
CREATE FUNCTION claim_course_job_lane_v1(p_lane text) RETURNS SETOF course_jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$ DECLARE target uuid;BEGIN
 UPDATE course_jobs SET state='failed',error='worker_interrupted',updated_at=now() WHERE state='running' AND lease_until<now();
 SELECT j.id INTO target FROM course_jobs j JOIN workspaces w ON w.id=j.workspace_id WHERE j.state='queued' AND j.run_after<=now() AND w.deleted_at IS NULL AND ((p_lane='chat' AND j.kind='chat') OR (p_lane='background' AND j.kind<>'chat')) AND EXISTS(SELECT 1 FROM learner_feature_consents c WHERE c.learner_id=j.learner_id AND c.feature='site_ai' AND c.revoked_at IS NULL)
 ORDER BY (SELECT max(x.last_served_at) FROM course_jobs x WHERE x.learner_id=j.learner_id),j.last_served_at,j.created_at FOR UPDATE OF j SKIP LOCKED LIMIT 1;
 RETURN QUERY UPDATE course_jobs SET state='running',attempt=attempt+1,last_served_at=now(),lease_token=gen_random_uuid(),lease_until=now()+interval '15 minutes',updated_at=now() WHERE id=target RETURNING *;END $$;
REVOKE ALL ON FUNCTION claim_course_job_lane_v1(text) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'claim_course_job_v1()','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION claim_course_job_lane_v1(text) TO %I',r.rolname);END LOOP;END $$;
