ALTER TYPE job_type ADD VALUE IF NOT EXISTS 'question.variant';
CREATE TABLE variant_requests (
  job_id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  parent_version_id uuid NOT NULL,
  target_difficulty integer NOT NULL CHECK (target_difficulty BETWEEN 1 AND 5),
  style text NOT NULL CHECK (style IN ('same_style','new_context')),
  max_source_characters integer NOT NULL CHECK (max_source_characters BETWEEN 1 AND 20000),
  ai_consent jsonb NOT NULL CHECK (ai_consent='{"generation":true,"independentValidation":true}'::jsonb),
  ai_consented_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (workspace_id,job_id) REFERENCES jobs(workspace_id,id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id,parent_version_id) REFERENCES question_versions(workspace_id,id) ON DELETE RESTRICT
);
CREATE INDEX variant_requests_parent_idx ON variant_requests(workspace_id,parent_version_id);
ALTER TABLE variant_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE variant_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY variant_requests_member_read ON variant_requests FOR SELECT USING (
  EXISTS(SELECT 1 FROM workspace_members m WHERE m.workspace_id=variant_requests.workspace_id AND m.learner_id=app_current_learner_id())
  AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=variant_requests.workspace_id AND w.deleted_at IS NULL)
);

CREATE FUNCTION schedule_variant_v1(p_job uuid,p_trace uuid,p_version uuid,p_key text,p_hash text,p_delta integer,p_style text,p_max integer,p_consent jsonb,p_budget jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_workspace uuid; v_difficulty integer; v_result jsonb; v_existing variant_requests%ROWTYPE; v_job uuid;
BEGIN
  IF p_consent IS DISTINCT FROM '{"generation":true,"independentValidation":true}'::jsonb THEN RAISE EXCEPTION 'external_ai_consent_required'; END IF;
  IF p_delta IS NULL OR p_delta NOT IN (-1,0,1) OR p_style IS NULL OR p_style NOT IN ('same_style','new_context')
    OR p_max IS NULL OR p_max NOT BETWEEN 1 AND 20000 THEN RAISE EXCEPTION 'invalid_variant_request'; END IF;
  SELECT q.workspace_id,v.difficulty+p_delta INTO v_workspace,v_difficulty
    FROM question_versions v JOIN questions q ON q.id=v.question_id AND q.workspace_id=v.workspace_id
    JOIN workspaces w ON w.id=q.workspace_id AND w.deleted_at IS NULL
    JOIN workspace_members m ON m.workspace_id=q.workspace_id AND m.learner_id=app_current_learner_id() AND m.role IN ('owner','editor')
    WHERE v.id=p_version AND q.workspace_id=app_current_workspace_id() AND q.status='ready';
  IF NOT FOUND THEN RAISE EXCEPTION 'variant_parent_not_found'; END IF;
  IF v_difficulty NOT BETWEEN 1 AND 5 THEN RAISE EXCEPTION 'variant_difficulty_unavailable'; END IF;
  IF NOT EXISTS(SELECT 1 FROM question_concepts WHERE workspace_id=v_workspace AND question_version_id=p_version) THEN
    RAISE EXCEPTION 'variant_parent_concepts_required';
  END IF;
  v_result:=submit_job_v1(p_job,p_version,'question.variant',v_workspace,p_key,p_hash,0,p_budget,3,p_trace,app_current_learner_id(),clock_timestamp());
  v_job:=(v_result->'job'->>'id')::uuid;
  SELECT * INTO v_existing FROM variant_requests WHERE job_id=v_job FOR UPDATE;
  IF FOUND THEN
    IF v_existing.workspace_id<>v_workspace OR v_existing.parent_version_id<>p_version OR v_existing.target_difficulty<>v_difficulty
      OR v_existing.style<>p_style OR v_existing.max_source_characters<>p_max OR v_existing.ai_consent<>p_consent THEN
      RAISE EXCEPTION 'variant_idempotency_conflict';
    END IF;
  ELSE
    INSERT INTO variant_requests(job_id,workspace_id,parent_version_id,target_difficulty,style,max_source_characters,ai_consent)
      VALUES(v_job,v_workspace,p_version,v_difficulty,p_style,p_max,p_consent);
  END IF;
  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION schedule_variant_v1(uuid,uuid,uuid,text,text,integer,text,integer,jsonb,jsonb) FROM PUBLIC;
