-- Older running workers must not finalize recordings using the old gap repair
-- protocol. New workers keep the existing durable queue and opt in explicitly.
CREATE OR REPLACE FUNCTION claim_course_work_v1(p_lane text) RETURNS SETOF course_work_items LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE target uuid;owner uuid;sess uuid;BEGIN
 UPDATE course_work_items SET state='queued',lease_token=NULL,run_after=now() WHERE state='running' AND lease_until<now();
 SELECT i.id,i.learner_id,i.session_id INTO target,owner,sess FROM course_work_items i JOIN course_sessions s ON s.id=i.session_id JOIN workspaces w ON w.id=i.workspace_id
 WHERE i.state='queued' AND i.run_after<=now() AND s.state NOT IN ('cancelled','complete') AND w.deleted_at IS NULL
 AND (current_setting('app.classroom_recording_protocol',true)='2' OR NOT EXISTS(SELECT 1 FROM classroom_records r WHERE r.id=s.id))
 AND ((p_lane='live' AND i.kind='asr') OR (p_lane='notes' AND i.kind<>'asr'))
 AND EXISTS(SELECT 1 FROM learner_feature_consents c WHERE c.learner_id=i.learner_id AND c.feature='site_ai' AND c.revoked_at IS NULL)
 ORDER BY (SELECT max(x.last_served_at) FROM course_work_items x WHERE x.learner_id=i.learner_id),(SELECT max(x.last_served_at) FROM course_work_items x WHERE x.session_id=i.session_id),i.created_at
 FOR UPDATE OF i SKIP LOCKED LIMIT 1;
 UPDATE course_work_items SET last_served_at=now() WHERE learner_id=owner AND session_id=sess AND id=target;
 RETURN QUERY UPDATE course_work_items SET state='running',attempt=attempt+1,lease_token=gen_random_uuid(),lease_until=now()+interval '3 minutes' WHERE id=target RETURNING *;
END $$;
CREATE FUNCTION claim_course_work_v2(p_lane text) RETURNS SETOF course_work_items LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 PERFORM set_config('app.classroom_recording_protocol','2',true);
 RETURN QUERY SELECT * FROM claim_course_work_v1(p_lane);
END $$;
REVOKE ALL ON FUNCTION claim_course_work_v2(text) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'claim_course_work_v1(text)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION claim_course_work_v2(text) TO %I',r.rolname);
 END LOOP;
END $$;
