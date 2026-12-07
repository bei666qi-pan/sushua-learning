CREATE TABLE ai_explanation_publications (
  workspace_id uuid NOT NULL,
  generation_id uuid NOT NULL,
  draft_hash char(64) NOT NULL CHECK (draft_hash ~ '^[0-9a-f]{64}$'),
  explanation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, generation_id, draft_hash),
  CONSTRAINT ai_explanation_publications_generation_fk FOREIGN KEY (workspace_id, generation_id) REFERENCES ai_generations(workspace_id, id) ON DELETE RESTRICT,
  CONSTRAINT ai_explanation_publications_explanation_fk FOREIGN KEY (workspace_id, explanation_id) REFERENCES question_explanations(workspace_id, id) ON DELETE RESTRICT,
  CONSTRAINT ai_explanation_publications_explanation_unique UNIQUE (workspace_id, explanation_id)
);
ALTER TABLE ai_explanation_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_explanation_publications FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_explanation_publications_member_select ON ai_explanation_publications FOR SELECT USING (
  EXISTS (SELECT 1 FROM workspace_members wm WHERE wm.workspace_id=ai_explanation_publications.workspace_id AND wm.learner_id=app_current_learner_id())
);

CREATE OR REPLACE FUNCTION publish_worker_grounded_explanation_v1(
  p_job_id uuid,
  p_attempt integer,
  p_generation_id uuid,
  p_explanation_id uuid,
  p_draft_hash text,
  p_explanation jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_job jobs%ROWTYPE;
  v_request explanation_generation_requests%ROWTYPE;
  v_generation ai_generations%ROWTYPE;
  v_publication ai_explanation_publications%ROWTYPE;
  v_source jsonb;
  v_sources integer := 0;
BEGIN
  IF p_attempt IS NULL OR p_attempt NOT BETWEEN 1 AND 10 OR substring(p_explanation_id::text FROM 15 FOR 1)<>'7' OR p_draft_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid_worker_grounded_explanation_identity' USING ERRCODE='P0001';
  END IF;
  SELECT * INTO v_job FROM jobs WHERE id=p_job_id AND type='explanation.generate' AND state='running' FOR UPDATE;
  IF NOT FOUND OR v_job.learner_id IS NULL OR v_job.attempt<>p_attempt THEN RAISE EXCEPTION 'worker_grounded_explanation_job_not_found' USING ERRCODE='P0001'; END IF;
  SELECT * INTO v_request FROM explanation_generation_requests WHERE job_id=v_job.id AND workspace_id=v_job.workspace_id;
  SELECT * INTO v_generation FROM ai_generations WHERE id=p_generation_id AND workspace_id=v_job.workspace_id AND job_id=v_job.id AND job_attempt=p_attempt AND task_type='explanation.generate' AND status='running' FOR UPDATE;
  IF NOT FOUND OR v_request.question_version_id<>v_job.resource_id THEN RAISE EXCEPTION 'worker_grounded_explanation_generation_not_found' USING ERRCODE='P0001'; END IF;
  SELECT * INTO v_publication FROM ai_explanation_publications WHERE workspace_id=v_job.workspace_id AND generation_id=v_generation.id AND draft_hash=p_draft_hash FOR UPDATE;
  IF FOUND THEN RETURN jsonb_build_object('explanationId',v_publication.explanation_id,'questionVersionId',v_request.question_version_id,'mode',v_request.mode::text,'strictGrounding',true); END IF;
  IF EXISTS (SELECT 1 FROM question_explanations WHERE workspace_id=v_job.workspace_id AND generation_id=v_generation.id) THEN RAISE EXCEPTION 'worker_grounded_explanation_generation_conflict' USING ERRCODE='P0001'; END IF;
  IF jsonb_typeof(p_explanation)<>'object' OR p_explanation ?& ARRAY['content','confidence','sources'] IS FALSE
    OR p_explanation - ARRAY['content','confidence','sources'] <> '{}'::jsonb
    OR p_explanation->>'content' IS NULL OR coalesce(length(btrim(p_explanation->>'content')),0) NOT BETWEEN 1 AND 20000
    OR p_explanation->>'confidence' !~ '^(0([.][0-9]+)?|1([.]0+)?)$' OR jsonb_typeof(p_explanation->'sources')<>'array' THEN
    RAISE EXCEPTION 'invalid_worker_grounded_explanation' USING ERRCODE='P0001';
  END IF;
  INSERT INTO question_explanations(id,workspace_id,question_version_id,generation_id,mode,content,confidence,strict_grounding,created_by_learner_id)
    VALUES(p_explanation_id,v_job.workspace_id,v_request.question_version_id,v_generation.id,v_request.mode,p_explanation->>'content',(p_explanation->>'confidence')::double precision,true,v_job.learner_id);
  FOR v_source IN SELECT value FROM jsonb_array_elements(p_explanation->'sources') LOOP
    IF v_source->>'relation'<>'supports_explanation' OR coalesce(length(btrim(v_source->>'source_quote')),0) NOT BETWEEN 1 AND 5000
      OR v_source->>'source_hash' !~ '^[0-9a-f]{64}$' OR v_source->>'document_version_id' IS NULL OR v_source->>'page_id' IS NULL OR v_source->>'block_id' IS NULL THEN
      RAISE EXCEPTION 'worker_grounded_explanation_source_not_grounded' USING ERRCODE='P0001';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM question_sources qs JOIN blocks b ON b.workspace_id=qs.workspace_id AND b.document_version_id=qs.document_version_id AND b.page_id=qs.page_id AND b.id=qs.block_id AND b.source_hash=qs.source_hash
       WHERE qs.workspace_id=v_job.workspace_id AND qs.question_version_id=v_request.question_version_id
         AND qs.document_version_id=(v_source->>'document_version_id')::uuid AND qs.page_id=(v_source->>'page_id')::uuid AND qs.block_id=(v_source->>'block_id')::uuid AND qs.source_hash=v_source->>'source_hash'
         AND b.deleted_at IS NULL AND position(v_source->>'source_quote' IN coalesce(nullif(b.text,''),nullif(b.markdown,'')))>0
    ) THEN RAISE EXCEPTION 'worker_grounded_explanation_source_not_grounded' USING ERRCODE='P0001'; END IF;
    INSERT INTO question_explanation_sources(explanation_id,workspace_id,document_version_id,page_id,block_id,bbox,source_quote,source_hash,relation)
      VALUES(p_explanation_id,v_job.workspace_id,(v_source->>'document_version_id')::uuid,(v_source->>'page_id')::uuid,(v_source->>'block_id')::uuid,v_source->'bbox',v_source->>'source_quote',v_source->>'source_hash','supports_explanation');
    v_sources:=v_sources+1;
  END LOOP;
  IF v_sources=0 THEN RAISE EXCEPTION 'worker_grounded_explanation_source_not_grounded' USING ERRCODE='P0001'; END IF;
  INSERT INTO ai_explanation_publications(workspace_id,generation_id,draft_hash,explanation_id) VALUES(v_job.workspace_id,v_generation.id,p_draft_hash,p_explanation_id);
  RETURN jsonb_build_object('explanationId',p_explanation_id,'questionVersionId',v_request.question_version_id,'mode',v_request.mode::text,'strictGrounding',true);
END;
$$;
REVOKE ALL ON FUNCTION publish_worker_grounded_explanation_v1(uuid,integer,uuid,uuid,text,jsonb) FROM PUBLIC;
