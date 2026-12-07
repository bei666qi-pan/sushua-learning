CREATE TYPE explanation_mode AS ENUM ('hint','concise','step_by_step','distractors','simpler','example','mnemonic');

CREATE TABLE explanation_generation_requests (
  job_id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  question_version_id uuid NOT NULL,
  mode explanation_mode NOT NULL,
  max_source_characters integer NOT NULL CHECK (max_source_characters BETWEEN 1 AND 20000),
  request_hash char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_by_learner_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT explanation_generation_requests_workspace_job_unique UNIQUE (workspace_id, job_id),
  CONSTRAINT explanation_generation_requests_job_fk FOREIGN KEY (workspace_id, job_id) REFERENCES jobs(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT explanation_generation_requests_question_version_fk FOREIGN KEY (workspace_id, question_version_id) REFERENCES question_versions(workspace_id, id) ON DELETE RESTRICT,
  CONSTRAINT explanation_generation_requests_actor_fk FOREIGN KEY (workspace_id, created_by_learner_id) REFERENCES workspace_members(workspace_id, learner_id) ON DELETE RESTRICT
);
CREATE INDEX explanation_generation_requests_question_idx ON explanation_generation_requests(workspace_id, question_version_id, created_at, job_id);

CREATE TABLE question_explanations (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  question_version_id uuid NOT NULL,
  generation_id uuid NOT NULL,
  mode explanation_mode NOT NULL,
  content text NOT NULL CHECK (length(content) BETWEEN 1 AND 20000),
  confidence double precision NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  strict_grounding boolean NOT NULL DEFAULT true CHECK (strict_grounding),
  created_by_learner_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT question_explanations_id_uuidv7 CHECK (substring(id::text FROM 15 FOR 1) = '7'),
  CONSTRAINT question_explanations_workspace_id_unique UNIQUE (workspace_id, id),
  CONSTRAINT question_explanations_generation_unique UNIQUE (workspace_id, generation_id),
  CONSTRAINT question_explanations_question_version_fk FOREIGN KEY (workspace_id, question_version_id) REFERENCES question_versions(workspace_id, id) ON DELETE RESTRICT,
  CONSTRAINT question_explanations_generation_fk FOREIGN KEY (workspace_id, generation_id) REFERENCES ai_generations(workspace_id, id) ON DELETE RESTRICT,
  CONSTRAINT question_explanations_actor_fk FOREIGN KEY (workspace_id, created_by_learner_id) REFERENCES workspace_members(workspace_id, learner_id) ON DELETE RESTRICT
);
CREATE INDEX question_explanations_question_idx ON question_explanations(workspace_id, question_version_id, created_at DESC, id DESC);

CREATE TABLE question_explanation_sources (
  explanation_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  document_version_id uuid NOT NULL,
  page_id uuid NOT NULL,
  block_id uuid NOT NULL,
  bbox jsonb NOT NULL,
  source_quote text NOT NULL CHECK (length(source_quote) BETWEEN 1 AND 5000),
  source_hash char(64) NOT NULL CHECK (source_hash ~ '^[0-9a-f]{64}$'),
  relation source_relation NOT NULL DEFAULT 'supports_explanation' CHECK (relation = 'supports_explanation'),
  PRIMARY KEY (explanation_id, block_id, source_hash),
  CONSTRAINT question_explanation_sources_bbox_normalized CHECK (
    jsonb_typeof(bbox) = 'array' AND jsonb_array_length(bbox) = 4
    AND (bbox->>0)::double precision >= 0 AND (bbox->>1)::double precision >= 0
    AND (bbox->>2)::double precision > 0 AND (bbox->>3)::double precision > 0
    AND (bbox->>0)::double precision + (bbox->>2)::double precision <= 1
    AND (bbox->>1)::double precision + (bbox->>3)::double precision <= 1
  ),
  CONSTRAINT question_explanation_sources_explanation_fk FOREIGN KEY (workspace_id, explanation_id) REFERENCES question_explanations(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT question_explanation_sources_document_version_fk FOREIGN KEY (workspace_id, document_version_id) REFERENCES document_versions(workspace_id, id) ON DELETE RESTRICT,
  CONSTRAINT question_explanation_sources_page_fk FOREIGN KEY (workspace_id, document_version_id, page_id) REFERENCES pages(workspace_id, document_version_id, id) ON DELETE RESTRICT,
  CONSTRAINT question_explanation_sources_block_fk FOREIGN KEY (workspace_id, document_version_id, page_id, block_id, source_hash) REFERENCES blocks(workspace_id, document_version_id, page_id, id, source_hash) ON DELETE RESTRICT
);
CREATE INDEX question_explanation_sources_block_idx ON question_explanation_sources(workspace_id, document_version_id, block_id);

ALTER TABLE explanation_generation_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE explanation_generation_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY explanation_generation_requests_member_select ON explanation_generation_requests FOR SELECT USING (
  EXISTS (SELECT 1 FROM workspace_members wm WHERE wm.workspace_id = explanation_generation_requests.workspace_id AND wm.learner_id = app_current_learner_id())
);
CREATE POLICY explanation_generation_requests_editor_insert ON explanation_generation_requests FOR INSERT WITH CHECK (
  created_by_learner_id = app_current_learner_id() AND EXISTS (SELECT 1 FROM workspace_members wm WHERE wm.workspace_id = explanation_generation_requests.workspace_id AND wm.learner_id = app_current_learner_id() AND wm.role IN ('owner','editor'))
);
ALTER TABLE question_explanations ENABLE ROW LEVEL SECURITY;
ALTER TABLE question_explanations FORCE ROW LEVEL SECURITY;
CREATE POLICY question_explanations_member_select ON question_explanations FOR SELECT USING (
  EXISTS (SELECT 1 FROM workspace_members wm WHERE wm.workspace_id = question_explanations.workspace_id AND wm.learner_id = app_current_learner_id())
);
ALTER TABLE question_explanation_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE question_explanation_sources FORCE ROW LEVEL SECURITY;
CREATE POLICY question_explanation_sources_member_select ON question_explanation_sources FOR SELECT USING (
  EXISTS (SELECT 1 FROM workspace_members wm WHERE wm.workspace_id = question_explanation_sources.workspace_id AND wm.learner_id = app_current_learner_id())
);

CREATE OR REPLACE FUNCTION schedule_explanation_generation_v1(
  p_candidate_job_id uuid,
  p_trace_id uuid,
  p_question_version_id uuid,
  p_idempotency_key text,
  p_request_hash text,
  p_mode text,
  p_max_source_characters integer,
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
  v_existing explanation_generation_requests%ROWTYPE;
BEGIN
  IF app_current_learner_id() IS DISTINCT FROM p_learner_id OR app_current_workspace_id() IS DISTINCT FROM p_workspace_id THEN
    RAISE EXCEPTION 'invalid_explanation_generation_context' USING ERRCODE = 'P0001';
  END IF;
  IF p_request_hash !~ '^[0-9a-f]{64}$' OR p_max_source_characters IS NULL OR p_max_source_characters NOT BETWEEN 1 AND 20000
    OR p_mode NOT IN ('hint','concise','step_by_step','distractors','simpler','example','mnemonic') THEN
    RAISE EXCEPTION 'invalid_explanation_generation_request' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM workspace_members wm WHERE wm.workspace_id=p_workspace_id AND wm.learner_id=p_learner_id AND wm.role IN ('owner','editor')) THEN
    RAISE EXCEPTION 'explanation_generation_forbidden' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM question_versions qv JOIN questions q ON q.id=qv.question_id AND q.workspace_id=qv.workspace_id
     WHERE qv.id=p_question_version_id AND qv.workspace_id=p_workspace_id AND q.status <> 'archived'
  ) THEN
    RAISE EXCEPTION 'explanation_generation_question_not_found' USING ERRCODE = 'P0001';
  END IF;

  BEGIN
    v_submitted := submit_job_v1(p_candidate_job_id, p_question_version_id, 'explanation.generate', p_workspace_id, p_idempotency_key, p_request_hash, 0, p_budget, 3, p_trace_id, p_learner_id, p_requested_at);
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM = 'job_idempotency_conflict' THEN
      RAISE EXCEPTION 'explanation_generation_idempotency_conflict' USING ERRCODE = 'P0001';
    END IF;
    RAISE;
  END;
  v_job := v_submitted->'job';
  SELECT * INTO v_existing FROM explanation_generation_requests WHERE job_id=(v_job->>'id')::uuid FOR UPDATE;
  IF FOUND THEN
    IF v_existing.workspace_id <> p_workspace_id OR v_existing.question_version_id <> p_question_version_id
      OR v_existing.mode::text <> p_mode OR v_existing.max_source_characters <> p_max_source_characters
      OR v_existing.request_hash <> p_request_hash THEN
      RAISE EXCEPTION 'explanation_generation_idempotency_conflict' USING ERRCODE = 'P0001';
    END IF;
  ELSE
    INSERT INTO explanation_generation_requests(job_id,workspace_id,question_version_id,mode,max_source_characters,request_hash,created_by_learner_id)
      VALUES((v_job->>'id')::uuid,p_workspace_id,p_question_version_id,p_mode::explanation_mode,p_max_source_characters,p_request_hash,p_learner_id);
  END IF;
  RETURN v_submitted;
END;
$$;
REVOKE ALL ON FUNCTION schedule_explanation_generation_v1(uuid, uuid, uuid, text, text, text, integer, jsonb, uuid, uuid, timestamptz) FROM PUBLIC;
