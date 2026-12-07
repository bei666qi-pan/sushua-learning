-- Allow question.generate against a still-parsing document once pages exist.
-- Prefix IR is the same export; later pages append without rewriting prefix ids.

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
      AND dv.status IN ('ready','parsing') AND d.deleted_at IS NULL
      AND EXISTS (SELECT 1 FROM pages pg WHERE pg.document_version_id=dv.id)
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

CREATE OR REPLACE FUNCTION set_generation_sources_v1(p_job uuid, p_sources jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j jobs%ROWTYPE; s jsonb;
BEGIN
 SELECT * INTO j FROM jobs WHERE id=p_job FOR UPDATE;
 IF NOT FOUND OR j.workspace_id IS DISTINCT FROM app_current_workspace_id() OR j.learner_id IS DISTINCT FROM app_current_learner_id()
 OR j.state<>'queued' OR j.attempt<>0 THEN RAISE EXCEPTION 'generation_sources_unavailable'; END IF;
 IF jsonb_typeof(p_sources)<>'array' OR jsonb_array_length(p_sources)<1
 OR (SELECT sum(length(v->>'sourceQuote')) FROM jsonb_array_elements(p_sources) v)>20000 THEN RAISE EXCEPTION 'invalid_generation_sources'; END IF;
 FOR s IN SELECT value FROM jsonb_array_elements(p_sources) LOOP
  PERFORM 1 FROM blocks b JOIN document_versions dv ON dv.id=b.document_version_id AND dv.workspace_id=b.workspace_id
  JOIN documents d ON d.id=dv.document_id AND d.deleted_at IS NULL
  WHERE b.workspace_id=j.workspace_id AND b.document_version_id=j.resource_id AND b.id=(s->>'blockId')::uuid
  AND b.page_id=(s->>'pageId')::uuid AND b.document_version_id=(s->>'documentVersionId')::uuid
  AND b.source_hash=s->>'sourceHash' AND b.bbox=s->'bbox' AND b.deleted_at IS NULL AND dv.status IN ('ready','parsing')
  AND length(btrim(s->>'sourceQuote'))>0 AND strpos(coalesce(nullif(b.text,''),b.markdown,''),s->>'sourceQuote')>0;
  IF NOT FOUND THEN RAISE EXCEPTION 'generation_source_invalid'; END IF;
 END LOOP;
 UPDATE question_generation_requests SET source_selection=p_sources WHERE job_id=p_job AND (source_selection IS NULL OR source_selection=p_sources);
 IF NOT FOUND THEN RAISE EXCEPTION 'generation_sources_conflict'; END IF;
END $$;

CREATE OR REPLACE FUNCTION load_question_generation_input_v1(p_job_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb; selection jsonb; s jsonb; excluded jsonb;
BEGIN
 result:=load_question_generation_input_before_learning_v1(p_job_id);
 SELECT source_selection INTO selection FROM question_generation_requests WHERE job_id=p_job_id;
 IF selection IS NOT NULL THEN
  FOR s IN SELECT value FROM jsonb_array_elements(selection) LOOP
   PERFORM 1 FROM blocks b JOIN document_versions dv ON dv.id=b.document_version_id AND dv.workspace_id=b.workspace_id
   JOIN documents d ON d.id=dv.document_id AND d.deleted_at IS NULL
   WHERE b.workspace_id=(result->>'workspaceId')::uuid AND b.document_version_id=(result->>'documentVersionId')::uuid
   AND b.id=(s->>'blockId')::uuid AND b.page_id=(s->>'pageId')::uuid AND b.source_hash=s->>'sourceHash'
   AND b.deleted_at IS NULL AND dv.status IN ('ready','parsing') AND strpos(coalesce(nullif(b.text,''),b.markdown,''),s->>'sourceQuote')>0;
   IF NOT FOUND THEN RAISE EXCEPTION 'generation_source_invalid'; END IF;
  END LOOP;
  result:=jsonb_set(result,'{sources}',selection);
 END IF;
 SELECT coalesce(jsonb_agg(existing.stem),'[]'::jsonb) INTO excluded FROM (
  SELECT DISTINCT v.stem FROM questions q
  JOIN question_versions v ON v.id=q.current_version_id AND v.workspace_id=q.workspace_id
  JOIN question_sources qs ON qs.question_version_id=v.id AND qs.workspace_id=q.workspace_id
  LEFT JOIN ai_generations g ON g.id=v.ai_generation_id
  WHERE q.workspace_id=(result->>'workspaceId')::uuid
    AND qs.document_version_id=(result->>'documentVersionId')::uuid
    AND q.status='ready' AND (g.job_id IS NULL OR g.job_id<>p_job_id)
  ORDER BY v.stem LIMIT 50
 ) existing;
 IF jsonb_array_length(excluded)>0 THEN result:=result||jsonb_build_object('excludedQuestions',excluded); END IF;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION publish_learning_question_v1(p_version uuid, p_reason text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE q questions%ROWTYPE; v question_versions%ROWTYPE; s question_sources%ROWTYPE;
BEGIN
 SELECT * INTO v FROM question_versions WHERE id=p_version AND workspace_id=app_current_workspace_id();
 IF NOT FOUND THEN RAISE EXCEPTION 'question_not_found'; END IF;
 PERFORM 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=v.workspace_id
 AND m.learner_id=app_current_learner_id() AND m.role IN ('owner','editor') AND w.deleted_at IS NULL FOR SHARE OF m,w;
 IF NOT FOUND THEN RAISE EXCEPTION 'question_not_found'; END IF;
 SELECT * INTO q FROM questions WHERE id=v.question_id AND workspace_id=v.workspace_id FOR UPDATE;
 IF q.current_version_id IS DISTINCT FROM p_version OR q.status='archived' THEN RAISE EXCEPTION 'question_version_conflict'; END IF;
 IF p_reason NOT IN ('validated_generation','source_import') OR jsonb_array_length(v.answer)=0 THEN RETURN false; END IF;
 IF p_reason='validated_generation' AND NOT EXISTS(SELECT 1 FROM ai_question_publications a WHERE a.workspace_id=v.workspace_id AND a.question_version_id=p_version) THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM question_sources WHERE question_version_id=p_version AND relation='supports_stem')
 OR NOT EXISTS(SELECT 1 FROM question_sources WHERE question_version_id=p_version AND relation='supports_answer') THEN RETURN false; END IF;
 FOR s IN SELECT * FROM question_sources WHERE question_version_id=p_version AND workspace_id=v.workspace_id LOOP
  PERFORM 1 FROM blocks b JOIN document_versions dv ON dv.id=b.document_version_id AND dv.workspace_id=b.workspace_id
  JOIN documents d ON d.id=dv.document_id AND d.deleted_at IS NULL
  WHERE b.id=s.block_id AND b.workspace_id=s.workspace_id AND b.document_version_id=s.document_version_id AND b.page_id=s.page_id
  AND b.deleted_at IS NULL AND dv.status IN ('ready','parsing') AND b.source_hash=s.source_hash
  AND strpos(coalesce(nullif(b.text,''),b.markdown,''),s.source_quote)>0
  AND (s.bbox->>0)::numeric >= (b.bbox->>0)::numeric AND (s.bbox->>1)::numeric >= (b.bbox->>1)::numeric
  AND (s.bbox->>0)::numeric+(s.bbox->>2)::numeric <= (b.bbox->>0)::numeric+(b.bbox->>2)::numeric
  AND (s.bbox->>1)::numeric+(s.bbox->>3)::numeric <= (b.bbox->>1)::numeric+(b.bbox->>3)::numeric FOR SHARE OF b,dv,d;
  IF NOT FOUND THEN RETURN false; END IF;
 END LOOP;
 INSERT INTO question_auto_publications(workspace_id,question_version_id,reason) VALUES(v.workspace_id,p_version,p_reason) ON CONFLICT DO NOTHING;
 UPDATE questions SET status='ready' WHERE id=q.id AND workspace_id=q.workspace_id;
 RETURN true;
END $$;
