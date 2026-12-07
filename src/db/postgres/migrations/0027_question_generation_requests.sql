CREATE TABLE question_generation_requests (
  job_id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  document_version_id uuid NOT NULL,
  max_source_characters integer NOT NULL CHECK (max_source_characters BETWEEN 1 AND 20000),
  requested_count integer NOT NULL CHECK (requested_count BETWEEN 1 AND 50),
  request_hash char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_by_learner_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT question_generation_requests_workspace_job_unique UNIQUE (workspace_id, job_id),
  CONSTRAINT question_generation_requests_job_fk FOREIGN KEY (workspace_id, job_id) REFERENCES jobs(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT question_generation_requests_document_fk FOREIGN KEY (workspace_id, document_version_id) REFERENCES document_versions(workspace_id, id) ON DELETE RESTRICT,
  CONSTRAINT question_generation_requests_actor_fk FOREIGN KEY (workspace_id, created_by_learner_id) REFERENCES workspace_members(workspace_id, learner_id) ON DELETE RESTRICT
);
CREATE INDEX question_generation_requests_document_idx ON question_generation_requests(workspace_id, document_version_id, created_at, job_id);

ALTER TABLE question_generation_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE question_generation_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY question_generation_requests_member_select ON question_generation_requests FOR SELECT USING (
  EXISTS (SELECT 1 FROM workspace_members wm WHERE wm.workspace_id = question_generation_requests.workspace_id AND wm.learner_id = app_current_learner_id())
);
CREATE POLICY question_generation_requests_editor_insert ON question_generation_requests FOR INSERT WITH CHECK (
  created_by_learner_id = app_current_learner_id() AND EXISTS (
    SELECT 1 FROM workspace_members wm
    WHERE wm.workspace_id = question_generation_requests.workspace_id
      AND wm.learner_id = app_current_learner_id()
      AND wm.role IN ('owner','editor')
  )
);

CREATE OR REPLACE FUNCTION schedule_question_generation_v1(
  p_candidate_job_id uuid,
  p_trace_id uuid,
  p_document_version_id uuid,
  p_idempotency_key text,
  p_request_hash text,
  p_max_source_characters integer,
  p_requested_count integer,
  p_budget jsonb,
  p_learner_id uuid,
  p_workspace_id uuid,
  p_requested_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_submitted jsonb;
  v_job jsonb;
  v_existing question_generation_requests%ROWTYPE;
BEGIN
  IF app_current_learner_id() IS DISTINCT FROM p_learner_id
    OR app_current_workspace_id() IS DISTINCT FROM p_workspace_id THEN
    RAISE EXCEPTION 'invalid_question_generation_context' USING ERRCODE = 'P0001';
  END IF;
  IF p_max_source_characters IS NULL OR p_max_source_characters NOT BETWEEN 1 AND 20000
    OR p_requested_count IS NULL OR p_requested_count NOT BETWEEN 1 AND 50
    OR p_request_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid_question_generation_request' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM workspace_members wm
    WHERE wm.workspace_id=p_workspace_id
      AND wm.learner_id=p_learner_id
      AND wm.role IN ('owner','editor')
  ) THEN
    RAISE EXCEPTION 'question_generation_forbidden' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM document_versions dv
    JOIN documents d ON d.id=dv.document_id AND d.workspace_id=dv.workspace_id
    WHERE dv.id=p_document_version_id AND dv.workspace_id=p_workspace_id
      AND dv.status='ready' AND d.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'question_generation_document_not_found' USING ERRCODE = 'P0001';
  END IF;

  BEGIN
    v_submitted := submit_job_v1(
      p_candidate_job_id, p_document_version_id, 'question.generate', p_workspace_id,
      p_idempotency_key, p_request_hash, 0, p_budget, 3, p_trace_id, p_learner_id, p_requested_at
    );
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM = 'job_idempotency_conflict' THEN
      RAISE EXCEPTION 'question_generation_idempotency_conflict' USING ERRCODE = 'P0001';
    END IF;
    RAISE;
  END;
  v_job := v_submitted->'job';

  SELECT * INTO v_existing FROM question_generation_requests WHERE job_id=(v_job->>'id')::uuid FOR UPDATE;
  IF FOUND THEN
    IF v_existing.workspace_id <> p_workspace_id
      OR v_existing.document_version_id <> p_document_version_id
      OR v_existing.max_source_characters <> p_max_source_characters
      OR v_existing.requested_count <> p_requested_count
      OR v_existing.request_hash <> p_request_hash THEN
      RAISE EXCEPTION 'question_generation_idempotency_conflict' USING ERRCODE = 'P0001';
    END IF;
  ELSE
    INSERT INTO question_generation_requests(
      job_id,workspace_id,document_version_id,max_source_characters,requested_count,request_hash,created_by_learner_id
    ) VALUES(
      (v_job->>'id')::uuid,p_workspace_id,p_document_version_id,p_max_source_characters,p_requested_count,p_request_hash,p_learner_id
    );
  END IF;
  RETURN v_submitted;
END;
$$;
REVOKE ALL ON FUNCTION schedule_question_generation_v1(uuid, uuid, uuid, text, text, integer, integer, jsonb, uuid, uuid, timestamptz) FROM PUBLIC;
