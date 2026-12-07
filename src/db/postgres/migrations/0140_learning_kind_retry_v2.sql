ALTER TABLE learning_preparations ADD COLUMN document_kind text NOT NULL DEFAULT 'auto' CHECK(document_kind IN ('auto','questions','material'));
-- Retry keeps the same durable job, source selection, staged result and cost history.
CREATE FUNCTION retry_learning_job_v2(p_job uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j jobs%ROWTYPE;
BEGIN
 SELECT * INTO j FROM jobs WHERE id=p_job FOR UPDATE;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM workspace_members m WHERE m.workspace_id=j.workspace_id AND m.learner_id=app_current_learner_id() AND m.role IN ('owner','editor')) THEN RAISE EXCEPTION 'learning_not_found'; END IF;
 IF j.type<>'question.generate' OR j.state NOT IN ('failed','dead_lettered') OR j.attempt>=10 THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM ai_budget_reservations WHERE job_id=j.id AND state IN ('reserved','unknown')) THEN RETURN false; END IF;
 UPDATE jobs SET state='queued',error_code=NULL,timeout_at=NULL,run_after=now(),max_attempts=greatest(max_attempts,attempt+1),updated_at=now() WHERE id=j.id;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION retry_learning_job_v2(uuid) FROM PUBLIC;
DO $$ DECLARE r record; BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'learning_batches','UPDATE') LOOP
 EXECUTE format('GRANT EXECUTE ON FUNCTION retry_learning_job_v2(uuid) TO %I',r.rolname);
END LOOP; END $$;
