-- Preserve completed questions across batch retries. Only trusted worker publication
-- can append checkpoint IDs; question/answer text never enters the job checkpoint.
ALTER TABLE learning_batches ADD COLUMN retained_version_ids uuid[] NOT NULL DEFAULT '{}';
ALTER FUNCTION publish_worker_ai_question_v2(uuid,integer,uuid,uuid,uuid,text,jsonb) RENAME TO publish_worker_ai_question_before_incremental_v2;
CREATE FUNCTION publish_worker_ai_question_v2(p_job uuid,p_attempt integer,p_generation uuid,p_question uuid,p_version uuid,p_hash text,p_draft jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb; j jobs%ROWTYPE; versions jsonb; question_ids jsonb; old_learner text; old_workspace text;
BEGIN
 SELECT * INTO j FROM jobs WHERE id=p_job AND state='running' AND attempt=p_attempt AND timeout_at>now() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'worker_ai_question_job_not_found'; END IF;
 result:=publish_worker_ai_question_before_incremental_v2(p_job,p_attempt,p_generation,p_question,p_version,p_hash,p_draft);
 IF EXISTS(SELECT 1 FROM learning_batches WHERE job_id=p_job AND workspace_id=j.workspace_id) THEN
  old_learner:=current_setting('app.learner_id',true);old_workspace:=current_setting('app.workspace_id',true);
  PERFORM set_config('app.learner_id',j.learner_id::text,true);PERFORM set_config('app.workspace_id',j.workspace_id::text,true);
  IF NOT publish_learning_question_v1((result->>'questionVersionId')::uuid,'validated_generation') THEN RAISE EXCEPTION 'learning_question_not_ready'; END IF;
  PERFORM set_config('app.learner_id',coalesce(old_learner,''),true);PERFORM set_config('app.workspace_id',coalesce(old_workspace,''),true);
 END IF;
 SELECT coalesce(jsonb_agg(question_version_id ORDER BY question_version_id),'[]'),coalesce(jsonb_agg(question_id ORDER BY question_version_id),'[]') INTO versions,question_ids FROM ai_question_publications WHERE generation_id=p_generation AND workspace_id=j.workspace_id;
 UPDATE jobs SET checkpoint=coalesce(checkpoint,'{}')||jsonb_build_object('generationId',p_generation,'questionVersionIds',versions,'questionIds',question_ids,'publishedCount',jsonb_array_length(versions)) WHERE id=p_job;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION publish_worker_ai_question_v2(uuid,integer,uuid,uuid,uuid,text,jsonb) FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'publish_worker_ai_question_before_incremental_v2(uuid,integer,uuid,uuid,uuid,text,jsonb)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION publish_worker_ai_question_v2(uuid,integer,uuid,uuid,uuid,text,jsonb) TO %I',r.rolname);
  EXECUTE format('REVOKE EXECUTE ON FUNCTION publish_worker_ai_question_before_incremental_v2(uuid,integer,uuid,uuid,uuid,text,jsonb) FROM %I',r.rolname);
 END LOOP;
END $$;
