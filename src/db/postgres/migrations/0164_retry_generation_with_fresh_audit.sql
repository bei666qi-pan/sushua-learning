-- A job retry is a new billable model attempt. Reuse a generation identity only
-- when its audit is still running (for example after a transport interruption).
-- A completed, failed or cancelled audit is immutable and the worker must open a
-- fresh generation record while retaining any already-published question ids.
CREATE OR REPLACE FUNCTION retry_learning_job_v2(p_job uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
 j jobs%ROWTYPE;
 next_checkpoint jsonb;
BEGIN
 SELECT * INTO j FROM jobs WHERE id=p_job FOR UPDATE;
 IF NOT FOUND OR NOT EXISTS(
  SELECT 1 FROM workspace_members m
  WHERE m.workspace_id=j.workspace_id
    AND m.learner_id=app_current_learner_id()
    AND m.role IN ('owner','editor')
 ) THEN RAISE EXCEPTION 'learning_not_found'; END IF;
 IF j.type<>'question.generate' OR j.state NOT IN ('failed','dead_lettered') OR j.attempt>=10 THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM ai_budget_reservations WHERE job_id=j.id AND state IN ('reserved','unknown')) THEN RETURN false; END IF;

 next_checkpoint:=j.checkpoint;
 IF jsonb_typeof(j.checkpoint)='object'
   AND (j.checkpoint->>'generationId') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
   AND EXISTS(
    SELECT 1 FROM ai_generations generation
    WHERE generation.job_id=j.id
      AND generation.id=(j.checkpoint->>'generationId')::uuid
      AND generation.status<>'running'
   )
 THEN next_checkpoint:=j.checkpoint-'generationId'; END IF;

 UPDATE jobs
 SET state='queued',error_code=NULL,timeout_at=NULL,run_after=now(),
     max_attempts=greatest(max_attempts,attempt+1),checkpoint=next_checkpoint,updated_at=now()
 WHERE id=j.id;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION retry_learning_job_v2(uuid) FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'learning_batches','UPDATE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION retry_learning_job_v2(uuid) TO %I',r.rolname);
 END LOOP;
END $$;
