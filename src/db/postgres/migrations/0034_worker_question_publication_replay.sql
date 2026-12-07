CREATE TABLE ai_question_publications (
  workspace_id uuid NOT NULL,
  generation_id uuid NOT NULL,
  draft_hash char(64) NOT NULL CHECK (draft_hash ~ '^[0-9a-f]{64}$'),
  question_id uuid NOT NULL,
  question_version_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, generation_id, draft_hash),
  CONSTRAINT ai_question_publications_generation_fk FOREIGN KEY (workspace_id, generation_id)
    REFERENCES ai_generations(workspace_id, id) ON DELETE RESTRICT,
  CONSTRAINT ai_question_publications_question_fk FOREIGN KEY (workspace_id, question_id)
    REFERENCES questions(workspace_id, id) ON DELETE RESTRICT,
  CONSTRAINT ai_question_publications_question_version_fk FOREIGN KEY (workspace_id, question_version_id)
    REFERENCES question_versions(workspace_id, id) ON DELETE RESTRICT,
  CONSTRAINT ai_question_publications_question_unique UNIQUE (workspace_id, question_id),
  CONSTRAINT ai_question_publications_question_version_unique UNIQUE (workspace_id, question_version_id)
);
ALTER TABLE ai_question_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_question_publications FORCE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION publish_worker_ai_question_v2(
  p_job_id uuid,
  p_attempt integer,
  p_generation_id uuid,
  p_question_id uuid,
  p_version_id uuid,
  p_draft_hash text,
  p_draft jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  j jobs%ROWTYPE;
  r question_generation_requests%ROWTYPE;
  g ai_generations%ROWTYPE;
  p ai_question_publications%ROWTYPE;
  s jsonb;
  stem_count integer := 0;
  answer_count integer := 0;
BEGIN
  IF p_draft_hash IS NULL OR p_draft_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid_worker_ai_question_draft_hash' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO j FROM jobs
    WHERE id = p_job_id AND type = 'question.generate' AND state = 'running'
    FOR UPDATE;
  IF NOT FOUND OR j.attempt <> p_attempt OR j.learner_id IS NULL THEN
    RAISE EXCEPTION 'worker_ai_question_job_not_found' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO r FROM question_generation_requests
    WHERE job_id = j.id AND workspace_id = j.workspace_id;
  SELECT * INTO g FROM ai_generations
    WHERE id = p_generation_id AND workspace_id = j.workspace_id AND job_id = j.id
      AND job_attempt = p_attempt AND status = 'running'
    FOR UPDATE;
  IF NOT FOUND OR r.document_version_id <> j.resource_id THEN
    RAISE EXCEPTION 'worker_ai_question_generation_not_found' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO p FROM ai_question_publications
    WHERE workspace_id = j.workspace_id AND generation_id = g.id AND draft_hash = p_draft_hash
    FOR UPDATE;
  IF FOUND THEN
    RETURN jsonb_build_object('questionId', p.question_id, 'questionVersionId', p.question_version_id, 'origin', 'ai', 'version', 1);
  END IF;
  IF jsonb_typeof(p_draft) <> 'object'
    OR p_draft->>'type' NOT IN ('single_choice','multiple_choice','true_false','fill_blank','short_answer','essay','calculation','matching','other')
    OR coalesce(length(btrim(p_draft->>'stem')), 0) NOT BETWEEN 1 AND 20000
    OR jsonb_typeof(p_draft->'options') <> 'array'
    OR jsonb_typeof(p_draft->'answer') <> 'array'
    OR jsonb_typeof(p_draft->'rubric') <> 'object'
    OR p_draft->>'difficulty' !~ '^[1-5]$'
    OR p_draft->>'cognitive_level' NOT IN ('remember','understand','apply','analyze','evaluate','create')
    OR p_draft->>'confidence' !~ '^(0([.][0-9]+)?|1([.]0+)?)$'
    OR jsonb_typeof(p_draft->'sources') <> 'array' THEN
    RAISE EXCEPTION 'invalid_worker_ai_question_draft' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO questions(id, workspace_id, origin, type, status, created_by_learner_id)
    VALUES(p_question_id, j.workspace_id, 'ai', (p_draft->>'type')::question_type, 'draft', j.learner_id);
  INSERT INTO question_versions(
    id, workspace_id, question_id, version, stem, options, answer, rubric, explanation,
    difficulty, cognitive_level, chapter, confidence, generator_model, prompt_version,
    ai_generation_id, created_by_learner_id
  ) VALUES (
    p_version_id, j.workspace_id, p_question_id, 1, p_draft->>'stem', p_draft->'options',
    p_draft->'answer', p_draft->'rubric', p_draft->>'explanation', (p_draft->>'difficulty')::smallint,
    (p_draft->>'cognitive_level')::cognitive_level, p_draft->>'chapter',
    (p_draft->>'confidence')::double precision, g.model, g.prompt_version, g.id, j.learner_id
  );
  FOR s IN SELECT value FROM jsonb_array_elements(p_draft->'sources') LOOP
    IF s->>'document_version_id' <> r.document_version_id::text
      OR s->>'relation' NOT IN ('supports_stem','supports_answer','supports_explanation')
      OR coalesce(length(btrim(s->>'source_quote')), 0) NOT BETWEEN 1 AND 5000
      OR s->>'source_hash' !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'worker_ai_question_source_not_grounded' USING ERRCODE = 'P0001';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM blocks b
       WHERE b.workspace_id = j.workspace_id
         AND b.document_version_id = r.document_version_id
         AND b.page_id = (s->>'page_id')::uuid
         AND b.id = (s->>'block_id')::uuid
         AND b.source_hash = s->>'source_hash'
         AND b.deleted_at IS NULL
         AND position(s->>'source_quote' IN coalesce(nullif(b.text,''), nullif(b.markdown,''))) > 0
    ) THEN
      RAISE EXCEPTION 'worker_ai_question_source_not_grounded' USING ERRCODE = 'P0001';
    END IF;
    INSERT INTO question_sources(
      question_version_id, workspace_id, document_version_id, page_id, block_id, bbox,
      source_quote, source_hash, relation
    ) VALUES (
      p_version_id, j.workspace_id, r.document_version_id, (s->>'page_id')::uuid,
      (s->>'block_id')::uuid, s->'bbox', s->>'source_quote', s->>'source_hash',
      (s->>'relation')::source_relation
    );
    IF s->>'relation' = 'supports_stem' THEN stem_count := stem_count + 1; END IF;
    IF s->>'relation' = 'supports_answer' THEN answer_count := answer_count + 1; END IF;
  END LOOP;
  IF stem_count = 0 OR answer_count = 0 THEN
    RAISE EXCEPTION 'worker_ai_question_source_not_grounded' USING ERRCODE = 'P0001';
  END IF;
  UPDATE questions SET current_version_id = p_version_id
    WHERE id = p_question_id AND workspace_id = j.workspace_id;
  INSERT INTO ai_question_publications(workspace_id, generation_id, draft_hash, question_id, question_version_id)
    VALUES(j.workspace_id, g.id, p_draft_hash, p_question_id, p_version_id);
  RETURN jsonb_build_object('questionId', p_question_id, 'questionVersionId', p_version_id, 'origin', 'ai', 'version', 1);
END;
$$;
REVOKE ALL ON FUNCTION publish_worker_ai_question_v2(uuid, integer, uuid, uuid, uuid, text, jsonb) FROM PUBLIC;
