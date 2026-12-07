-- Worker finalization entrypoints lock Job rows before publishing results.
-- Take the capacity lock first even when callers bypass PostgresRuntime so a
-- concurrent heartbeat cannot form capacity-lock -> Job-row lock inversions.
CREATE OR REPLACE FUNCTION lock_original_answer_job_v1(p_job uuid,p_attempt integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j jobs%ROWTYPE;
BEGIN
 PERFORM pg_advisory_xact_lock(815101);
 SELECT * INTO j FROM jobs WHERE id=p_job AND workspace_id=app_current_workspace_id() AND learner_id=app_current_learner_id() AND type::text='question.answer' AND state='running' AND attempt=p_attempt AND timeout_at>now() FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM 1 FROM original_answer_requests a JOIN question_sources s ON s.question_version_id=ANY(a.question_version_ids) AND s.workspace_id=a.workspace_id
 JOIN blocks b ON b.id=s.block_id AND b.workspace_id=s.workspace_id AND b.source_hash=s.source_hash AND b.deleted_at IS NULL
 JOIN document_versions dv ON dv.id=s.document_version_id AND dv.workspace_id=s.workspace_id AND dv.status='ready'
 JOIN documents d ON d.id=dv.document_id AND d.deleted_at IS NULL
 WHERE a.job_id=p_job AND s.document_version_id=j.resource_id AND strpos(coalesce(nullif(b.text,''),b.markdown,''),s.source_quote)>0 FOR SHARE OF b,dv,d;
 IF NOT FOUND THEN RETURN false; END IF;
 RETURN EXISTS(SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=j.workspace_id AND m.learner_id=j.learner_id AND m.role IN ('owner','editor') AND w.deleted_at IS NULL);
END $$;

CREATE OR REPLACE FUNCTION lock_answer_quality_job_v1(p_job uuid, p_attempt integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE j jobs%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(815101);
  SELECT * INTO j FROM jobs WHERE id = p_job AND workspace_id = app_current_workspace_id() AND learner_id = app_current_learner_id()
    AND type::text = 'question.validate' AND state = 'running' AND attempt = p_attempt AND timeout_at > now() FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM answer_quality_requests a WHERE a.job_id = p_job AND a.workspace_id = j.workspace_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  RETURN EXISTS (SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
    WHERE m.workspace_id = j.workspace_id AND m.learner_id = j.learner_id AND m.role IN ('owner', 'editor') AND w.deleted_at IS NULL);
END $$;
