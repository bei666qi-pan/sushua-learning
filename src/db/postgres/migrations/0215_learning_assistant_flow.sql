-- Preserve live provenance across post-class gap repair and transcript reindexing.
ALTER TABLE course_session_slices ADD COLUMN live_recorded boolean NOT NULL DEFAULT false;
ALTER TABLE course_learning_check_items ADD COLUMN question_type text NOT NULL DEFAULT 'single_choice' CHECK(question_type IN ('single_choice','short_answer'));
ALTER TABLE course_work_items DROP CONSTRAINT course_work_items_kind_check;
ALTER TABLE course_work_items ADD CONSTRAINT course_work_items_kind_check CHECK(kind IN ('asr','section','finalize','live_summary'));
CREATE TABLE classroom_live_summaries(
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL REFERENCES workspaces(id),learner_id uuid NOT NULL REFERENCES learners(id),
 session_id uuid NOT NULL REFERENCES course_sessions(id) ON DELETE CASCADE,start_ms integer NOT NULL,end_ms integer NOT NULL CHECK(end_ms>start_ms),
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','complete','failed')),usage jsonb,input_hash text,input jsonb,result jsonb,error text,
 created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(session_id,start_ms,end_ms)
);
CREATE INDEX classroom_live_summaries_recent ON classroom_live_summaries(learner_id,session_id,start_ms);
CREATE TABLE short_answer_feedback(
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL REFERENCES workspaces(id),learner_id uuid NOT NULL REFERENCES learners(id),
 attempt_id uuid NOT NULL REFERENCES attempts(id),question_version_id uuid NOT NULL REFERENCES question_versions(id),
 answer text NOT NULL CHECK(length(answer) BETWEEN 1 AND 10000),input_hash text NOT NULL,rubric jsonb NOT NULL,reference_answer jsonb NOT NULL,
 request_key text NOT NULL,job_id uuid REFERENCES course_jobs(id),result jsonb,response_id uuid REFERENCES responses(id),created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(learner_id,attempt_id,question_version_id,request_key),UNIQUE(learner_id,attempt_id,question_version_id,input_hash)
);
CREATE INDEX short_answer_feedback_recent ON short_answer_feedback(learner_id,attempt_id,question_version_id,created_at DESC);
DO $$ DECLARE t text;r record;BEGIN
 FOREACH t IN ARRAY ARRAY['classroom_live_summaries','short_answer_feedback'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY learning_assistant_private ON %I FOR ALL USING(learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=%I.workspace_id AND m.learner_id=app_current_learner_id() AND m.role IN (''owner'',''editor'') AND w.deleted_at IS NULL)) WITH CHECK(learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=%I.workspace_id AND m.learner_id=app_current_learner_id() AND m.role IN (''owner'',''editor'') AND w.deleted_at IS NULL))',t,t,t);
  EXECUTE format('CREATE TRIGGER assistant_data_fence BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION guard_learning_data_write()',t);
  FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'course_artifacts','INSERT') LOOP EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON %I TO %I',t,r.rolname);END LOOP;
 END LOOP;
END $$;
ALTER FUNCTION finish_learning_delete_v1(uuid) RENAME TO finish_learning_delete_before_assistant_flow_v1;
CREATE FUNCTION finish_learning_delete_v1(p_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$ DECLARE op learning_data_operations%ROWTYPE;BEGIN
 SELECT * INTO STRICT op FROM learning_data_operations WHERE id=p_id AND kind='delete';
 DELETE FROM short_answer_feedback WHERE learner_id=op.learner_id AND (op.scope='all' OR workspace_id=ANY(op.course_ids));
 DELETE FROM classroom_live_summaries WHERE learner_id=op.learner_id AND (op.scope='all' OR workspace_id=ANY(op.course_ids));
 PERFORM finish_learning_delete_before_assistant_flow_v1(p_id);END $$;
ALTER FUNCTION snapshot_learning_data_v1(uuid) RENAME TO snapshot_learning_data_before_assistant_flow_v1;
CREATE FUNCTION snapshot_learning_data_v1(p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$ DECLARE result jsonb;c jsonb;cs jsonb='[]';t text;rows jsonb;records jsonb;op learning_data_operations%ROWTYPE;BEGIN
 SELECT * INTO STRICT op FROM learning_data_operations WHERE id=p_id;result:=snapshot_learning_data_before_assistant_flow_v1(p_id);
 FOR c IN SELECT value FROM jsonb_array_elements(result->'courses') LOOP records:=coalesce(c->'records','{}');
  FOREACH t IN ARRAY ARRAY['classroom_live_summaries','short_answer_feedback'] LOOP
   EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(r)),''[]''::jsonb) FROM %I r WHERE workspace_id=$1 AND learner_id=$2',t) INTO rows USING (c->>'id')::uuid,op.learner_id;
   records:=records||jsonb_build_object(t,rows);
  END LOOP;cs:=cs||jsonb_build_array(c||jsonb_build_object('records',records));
 END LOOP;RETURN result||jsonb_build_object('courses',cs);END $$;
DO $$ DECLARE t text;r record;BEGIN
 FOREACH t IN ARRAY ARRAY['finish_learning_delete_v1','snapshot_learning_data_v1'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %I(uuid) FROM PUBLIC',t);
  FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,replace(t,'_v1','_before_assistant_flow_v1')||'(uuid)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %I(uuid) TO %I',t,r.rolname);END LOOP;
 END LOOP;
END $$;

-- Older running workers must not finalize recordings using the old gap repair
-- protocol. New workers keep the existing durable queue and opt in explicitly.
CREATE OR REPLACE FUNCTION claim_course_work_v1(p_lane text) RETURNS SETOF course_work_items LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE target uuid;owner uuid;sess uuid;BEGIN
 UPDATE course_work_items SET state='queued',lease_token=NULL,run_after=now() WHERE state='running' AND lease_until<now();
 SELECT i.id,i.learner_id,i.session_id INTO target,owner,sess FROM course_work_items i JOIN course_sessions s ON s.id=i.session_id JOIN workspaces w ON w.id=i.workspace_id
 WHERE i.state='queued' AND i.run_after<=now() AND s.state<>'cancelled' AND (s.state<>'complete' OR i.kind='live_summary') AND w.deleted_at IS NULL
 AND (current_setting('app.classroom_recording_protocol',true)='2' OR NOT EXISTS(SELECT 1 FROM classroom_records r WHERE r.id=s.id))
 AND (i.kind<>'live_summary' OR current_setting('app.classroom_summary_protocol',true)='1')
 AND ((p_lane='live' AND i.kind='asr') OR (p_lane='notes' AND i.kind<>'asr'))
 AND EXISTS(SELECT 1 FROM learner_feature_consents c WHERE c.learner_id=i.learner_id AND c.feature='site_ai' AND c.revoked_at IS NULL)
 ORDER BY (SELECT max(x.last_served_at) FROM course_work_items x WHERE x.learner_id=i.learner_id),(SELECT max(x.last_served_at) FROM course_work_items x WHERE x.session_id=i.session_id),i.created_at
 FOR UPDATE OF i SKIP LOCKED LIMIT 1;
 UPDATE course_work_items SET last_served_at=now() WHERE learner_id=owner AND session_id=sess AND id=target;
 RETURN QUERY UPDATE course_work_items SET state='running',attempt=attempt+1,lease_token=gen_random_uuid(),lease_until=now()+interval '3 minutes' WHERE id=target RETURNING *;
END $$;

CREATE FUNCTION claim_course_work_v3(p_lane text) RETURNS SETOF course_work_items LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$ BEGIN PERFORM set_config('app.classroom_recording_protocol','2',true); PERFORM set_config('app.classroom_summary_protocol','1',true); RETURN QUERY SELECT * FROM claim_course_work_v1(p_lane); END $$;
REVOKE ALL ON FUNCTION claim_course_work_v3(text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION claim_course_job_lane_v1(p_lane text) RETURNS SETOF course_jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$ DECLARE target uuid;BEGIN
 UPDATE course_jobs SET state='failed',error='worker_interrupted',updated_at=now() WHERE state='running' AND lease_until<now();
 SELECT j.id INTO target FROM course_jobs j JOIN workspaces w ON w.id=j.workspace_id WHERE j.state='queued' AND j.run_after<=now() AND w.deleted_at IS NULL AND (j.input->>'mode' IS DISTINCT FROM 'short-answer-feedback' OR current_setting('app.assistant_flow_protocol',true)='1') AND (p_lane='all' OR (p_lane='chat' AND j.kind='chat') OR (p_lane='background' AND j.kind<>'chat')) AND EXISTS(SELECT 1 FROM learner_feature_consents c WHERE c.learner_id=j.learner_id AND c.feature='site_ai' AND c.revoked_at IS NULL)
 ORDER BY (SELECT max(x.last_served_at) FROM course_jobs x WHERE x.learner_id=j.learner_id),j.last_served_at,j.created_at FOR UPDATE OF j SKIP LOCKED LIMIT 1;
 RETURN QUERY UPDATE course_jobs SET state='running',attempt=attempt+1,last_served_at=now(),lease_token=gen_random_uuid(),lease_until=now()+interval '15 minutes',updated_at=now() WHERE id=target RETURNING *;END $$;

CREATE FUNCTION claim_course_job_lane_v2(p_lane text) RETURNS SETOF course_jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$ BEGIN PERFORM set_config('app.assistant_flow_protocol','1',true); RETURN QUERY SELECT * FROM claim_course_job_lane_v1(p_lane); END $$;
REVOKE ALL ON FUNCTION claim_course_job_lane_v2(text) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'claim_course_work_v2(text)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION claim_course_work_v3(text) TO %I',r.rolname);END LOOP;FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'claim_course_job_lane_v1(text)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION claim_course_job_lane_v2(text) TO %I',r.rolname);END LOOP;END $$;
