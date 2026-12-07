ALTER TABLE learning_batches ADD COLUMN original_version_ids uuid[] NOT NULL DEFAULT '{}';
CREATE TABLE original_answer_requests (
 job_id uuid PRIMARY KEY REFERENCES jobs(id), workspace_id uuid NOT NULL REFERENCES workspaces(id),
 question_version_ids uuid[] NOT NULL CHECK(cardinality(question_version_ids) BETWEEN 1 AND 8),
 published_version_ids uuid[], invocations jsonb NOT NULL DEFAULT '[]', output jsonb,
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE original_answer_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE original_answer_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY original_answer_member ON original_answer_requests FOR ALL USING (
 EXISTS(SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=original_answer_requests.workspace_id AND m.learner_id=app_current_learner_id() AND m.role IN ('owner','editor') AND w.deleted_at IS NULL)
);
CREATE FUNCTION lock_original_answer_job_v1(p_job uuid,p_attempt integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j jobs%ROWTYPE;
BEGIN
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
REVOKE ALL ON FUNCTION lock_original_answer_job_v1(uuid,integer) FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper LOOP
  IF has_function_privilege(r.rolname,'claim_learning_preparations_v1(integer)','EXECUTE') THEN
   EXECUTE format('GRANT SELECT,INSERT,UPDATE ON original_answer_requests TO %I',r.rolname);
   EXECUTE format('GRANT EXECUTE ON FUNCTION lock_original_answer_job_v1(uuid,integer) TO %I',r.rolname);
  END IF;
 END LOOP;
END $$;
