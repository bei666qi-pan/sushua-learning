-- 引用比对归一化：与 src/features/questions/source-quote-match.ts 的 normalizeQuoteWhitespace 保持一致。
-- 模型回填引文时无法稳定复现 NBSP/全角空格/零宽字符，逐字节 position() 会把等价引用判成「未接地」。
CREATE OR REPLACE FUNCTION sushua_normalize_quote(value text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
AS $fn$
  SELECT btrim(regexp_replace(
    translate(value,
      chr(8203)||chr(8204)||chr(8205)||chr(65279)||chr(160)||chr(8194)||chr(8195)
        ||chr(8201)||chr(8202)||chr(8287)||chr(12288)||chr(8232)||chr(8233),
      repeat(' ', 13)),
    '\s+', ' ', 'g'));
$fn$;

-- publish_worker_ai_question_v1：已启用归一化比对（此处幂等重建）
CREATE OR REPLACE FUNCTION public.publish_worker_ai_question_v1(p_job_id uuid, p_attempt integer, p_generation_id uuid, p_question_id uuid, p_version_id uuid, p_draft jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE j jobs%ROWTYPE; r question_generation_requests%ROWTYPE; g ai_generations%ROWTYPE; s jsonb; stem_count integer:=0; answer_count integer:=0;
BEGIN
  SELECT * INTO j FROM jobs WHERE id=p_job_id AND type='question.generate' AND state='running' FOR UPDATE;
  IF NOT FOUND OR j.attempt<>p_attempt OR j.learner_id IS NULL THEN RAISE EXCEPTION 'worker_ai_question_job_not_found' USING ERRCODE='P0001'; END IF;
  SELECT * INTO r FROM question_generation_requests WHERE job_id=j.id AND workspace_id=j.workspace_id;
  SELECT * INTO g FROM ai_generations WHERE id=p_generation_id AND workspace_id=j.workspace_id AND job_id=j.id AND job_attempt=p_attempt AND status='running' FOR UPDATE;
  IF NOT FOUND OR r.document_version_id<>j.resource_id THEN RAISE EXCEPTION 'worker_ai_question_generation_not_found' USING ERRCODE='P0001'; END IF;
  IF jsonb_typeof(p_draft)<>'object' OR p_draft->>'type' NOT IN ('single_choice','multiple_choice','true_false','fill_blank','short_answer','essay','calculation','matching','other') OR coalesce(length(btrim(p_draft->>'stem')),0) NOT BETWEEN 1 AND 20000 OR jsonb_typeof(p_draft->'options')<>'array' OR jsonb_typeof(p_draft->'answer')<>'array' OR jsonb_typeof(p_draft->'rubric')<>'object' OR p_draft->>'difficulty' !~ '^[1-5]$' OR p_draft->>'cognitive_level' NOT IN ('remember','understand','apply','analyze','evaluate','create') OR (p_draft->>'confidence') !~ '^(0([.][0-9]+)?|1([.]0+)?)$' OR jsonb_typeof(p_draft->'sources')<>'array' THEN RAISE EXCEPTION 'invalid_worker_ai_question_draft' USING ERRCODE='P0001'; END IF;
  INSERT INTO questions(id,workspace_id,origin,type,status,created_by_learner_id) VALUES(p_question_id,j.workspace_id,'ai',(p_draft->>'type')::question_type,'draft',j.learner_id);
  INSERT INTO question_versions(id,workspace_id,question_id,version,stem,options,answer,rubric,explanation,difficulty,cognitive_level,chapter,confidence,generator_model,prompt_version,ai_generation_id,created_by_learner_id) VALUES(p_version_id,j.workspace_id,p_question_id,1,p_draft->>'stem',p_draft->'options',p_draft->'answer',p_draft->'rubric',p_draft->>'explanation',(p_draft->>'difficulty')::smallint,(p_draft->>'cognitive_level')::cognitive_level,p_draft->>'chapter',(p_draft->>'confidence')::double precision,g.model,g.prompt_version,g.id,j.learner_id);
  FOR s IN SELECT value FROM jsonb_array_elements(p_draft->'sources') LOOP
    IF s->>'document_version_id'<>r.document_version_id::text THEN RAISE EXCEPTION 'worker_ai_question_source_not_grounded' USING ERRCODE='P0001'; END IF;
    IF s->>'relation' NOT IN ('supports_stem','supports_answer','supports_explanation') OR coalesce(length(btrim(s->>'source_quote')),0) NOT BETWEEN 1 AND 5000 OR s->>'source_hash' !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'worker_ai_question_source_not_grounded' USING ERRCODE='P0001'; END IF;
    IF NOT EXISTS (SELECT 1 FROM blocks b WHERE b.workspace_id=j.workspace_id AND b.document_version_id=r.document_version_id AND b.page_id=(s->>'page_id')::uuid AND b.id=(s->>'block_id')::uuid AND b.source_hash=s->>'source_hash' AND b.deleted_at IS NULL AND position(sushua_normalize_quote(s->>'source_quote') IN sushua_normalize_quote(coalesce(nullif(b.text,''),nullif(b.markdown,'')))) > 0 AND length(sushua_normalize_quote(s->>'source_quote')) > 0) THEN RAISE EXCEPTION 'worker_ai_question_source_not_grounded' USING ERRCODE='P0001'; END IF;
    INSERT INTO question_sources(question_version_id,workspace_id,document_version_id,page_id,block_id,bbox,source_quote,source_hash,relation) VALUES(p_version_id,j.workspace_id,r.document_version_id,(s->>'page_id')::uuid,(s->>'block_id')::uuid,s->'bbox',s->>'source_quote',s->>'source_hash',(s->>'relation')::source_relation);
    IF s->>'relation'='supports_stem' THEN stem_count:=stem_count+1; END IF; IF s->>'relation'='supports_answer' THEN answer_count:=answer_count+1; END IF;
  END LOOP;
  IF stem_count=0 OR answer_count=0 THEN RAISE EXCEPTION 'worker_ai_question_source_not_grounded' USING ERRCODE='P0001'; END IF;
  UPDATE questions SET current_version_id=p_version_id WHERE id=p_question_id AND workspace_id=j.workspace_id;
  RETURN jsonb_build_object('questionId',p_question_id,'questionVersionId',p_version_id,'origin','ai','version',1);
END; $function$
;

-- publish_worker_ai_question_before_incremental_v2：已启用归一化比对（此处幂等重建）
CREATE OR REPLACE FUNCTION public.publish_worker_ai_question_before_incremental_v2(p_job_id uuid, p_attempt integer, p_generation_id uuid, p_question_id uuid, p_version_id uuid, p_draft_hash text, p_draft jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
         AND position(sushua_normalize_quote(s->>'source_quote') IN sushua_normalize_quote(coalesce(nullif(b.text,''), nullif(b.markdown,'')))) > 0 AND length(sushua_normalize_quote(s->>'source_quote')) > 0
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
$function$
;

-- publish_worker_grounded_explanation_v1：已启用归一化比对（此处幂等重建）
CREATE OR REPLACE FUNCTION public.publish_worker_grounded_explanation_v1(p_job_id uuid, p_attempt integer, p_generation_id uuid, p_explanation_id uuid, p_draft_hash text, p_explanation jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
         AND b.deleted_at IS NULL AND position(sushua_normalize_quote(v_source->>'source_quote') IN sushua_normalize_quote(coalesce(nullif(b.text,''),nullif(b.markdown,'')))) > 0 AND length(sushua_normalize_quote(v_source->>'source_quote')) > 0
    ) THEN RAISE EXCEPTION 'worker_grounded_explanation_source_not_grounded' USING ERRCODE='P0001'; END IF;
    INSERT INTO question_explanation_sources(explanation_id,workspace_id,document_version_id,page_id,block_id,bbox,source_quote,source_hash,relation)
      VALUES(p_explanation_id,v_job.workspace_id,(v_source->>'document_version_id')::uuid,(v_source->>'page_id')::uuid,(v_source->>'block_id')::uuid,v_source->'bbox',v_source->>'source_quote',v_source->>'source_hash','supports_explanation');
    v_sources:=v_sources+1;
  END LOOP;
  IF v_sources=0 THEN RAISE EXCEPTION 'worker_grounded_explanation_source_not_grounded' USING ERRCODE='P0001'; END IF;
  INSERT INTO ai_explanation_publications(workspace_id,generation_id,draft_hash,explanation_id) VALUES(v_job.workspace_id,v_generation.id,p_draft_hash,p_explanation_id);
  RETURN jsonb_build_object('explanationId',p_explanation_id,'questionVersionId',v_request.question_version_id,'mode',v_request.mode::text,'strictGrounding',true);
END;
$function$
;

-- schedule_question_generation_v2：区分「解析中」与「解析已失败」
CREATE OR REPLACE FUNCTION public.schedule_question_generation_v2(p_candidate_job_id uuid, p_trace_id uuid, p_document_version_id uuid, p_idempotency_key text, p_request_hash text, p_max_source_characters integer, p_requested_count integer, p_budget jsonb, p_learner_id uuid, p_workspace_id uuid, p_requested_at timestamp with time zone, p_ai_consent jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_result jsonb; v_consent jsonb;
BEGIN
  IF p_ai_consent IS DISTINCT FROM '{"generation":true,"independentValidation":true}'::jsonb THEN
    RAISE EXCEPTION 'external_ai_consent_required' USING ERRCODE='P0001';
  END IF;
  BEGIN
    v_result := schedule_question_generation_v1(p_candidate_job_id,p_trace_id,p_document_version_id,
      p_idempotency_key,p_request_hash,p_max_source_characters,p_requested_count,p_budget,
      p_learner_id,p_workspace_id,p_requested_at);
  EXCEPTION WHEN OTHERS THEN
    -- 「解析中」与「解析已失败」都表现为 document_not_found；这里区分开，
    -- 让客户端在解析已失败时立刻收到不可重试的错误，而不是空转重试。
    IF SQLERRM = 'question_generation_document_not_found'
       AND EXISTS (SELECT 1 FROM document_versions dv JOIN documents d ON d.id=dv.document_id
                    WHERE dv.id=p_document_version_id AND dv.workspace_id=p_workspace_id
                      AND (d.parse_status='failed' OR dv.status='failed')) THEN
      RAISE EXCEPTION 'question_generation_document_failed' USING ERRCODE = 'P0001';
    END IF;
    RAISE;
  END;
  IF v_result->>'status' = 'created' THEN
    UPDATE question_generation_requests SET ai_consent=p_ai_consent,ai_consented_at=clock_timestamp()
      WHERE job_id=(v_result->'job'->>'id')::uuid AND workspace_id=p_workspace_id;
  ELSE
    SELECT ai_consent INTO v_consent FROM question_generation_requests
      WHERE job_id=(v_result->'job'->>'id')::uuid AND workspace_id=p_workspace_id;
    IF v_consent IS DISTINCT FROM p_ai_consent THEN
      RAISE EXCEPTION 'question_generation_idempotency_conflict' USING ERRCODE='P0001';
    END IF;
  END IF;
  RETURN v_result;
END;
$function$
;
