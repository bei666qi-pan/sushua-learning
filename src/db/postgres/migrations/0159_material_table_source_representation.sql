-- Explicit frozen representation: never match a table citation against unrelated flattened text.
ALTER TABLE question_sources ADD COLUMN source_representation text NOT NULL DEFAULT 'text'
 CHECK (source_representation IN ('text','markdown'));
CREATE OR REPLACE FUNCTION sushua_source_representation(p_text text,p_markdown text,p_type text,p_representation text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
 SELECT CASE p_representation
  WHEN 'text' THEN coalesce(nullif(p_text,''),p_markdown,'')
  WHEN 'markdown' THEN CASE WHEN p_type='table' AND length(btrim(p_markdown))>0 THEN p_markdown ELSE NULL END
  ELSE NULL END;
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
  AND b.source_hash=s->>'sourceHash' AND b.bbox=s->'bbox' AND b.deleted_at IS NULL AND dv.status='ready'
  AND length(btrim(s->>'sourceQuote'))>0 AND strpos(sushua_source_representation(b.text,b.markdown,b.block_type::text,coalesce(s->>'sourceRepresentation','text')),s->>'sourceQuote')>0;
  IF NOT FOUND THEN RAISE EXCEPTION 'generation_source_invalid'; END IF;
 END LOOP;
 UPDATE question_generation_requests SET source_selection=p_sources WHERE job_id=p_job AND (source_selection IS NULL OR source_selection=p_sources);
 IF NOT FOUND THEN RAISE EXCEPTION 'generation_sources_conflict'; END IF;
END $$;


-- Consume frozen sources and compare against every previously published question in this preparation.
CREATE OR REPLACE FUNCTION load_question_generation_input_before_rounds_v2(p_job_id uuid) RETURNS jsonb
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
   AND b.deleted_at IS NULL AND dv.status='ready' AND strpos(sushua_source_representation(b.text,b.markdown,b.block_type::text,coalesce(s->>'sourceRepresentation','text')),s->>'sourceQuote')>0;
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
  AND (NOT EXISTS(SELECT 1 FROM learning_batches WHERE job_id=p_job_id) OR g.job_id IN (SELECT peer.job_id FROM learning_batches current_batch JOIN learning_batches peer ON peer.preparation_id=current_batch.preparation_id WHERE current_batch.job_id=p_job_id))
  ORDER BY v.stem LIMIT 100
 ) existing;
 IF jsonb_array_length(excluded)>0 THEN result:=result||jsonb_build_object('excludedQuestions',excluded); END IF;
 RETURN result;
END $$;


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
    IF NOT EXISTS (SELECT 1 FROM blocks b WHERE b.workspace_id=j.workspace_id AND b.document_version_id=r.document_version_id AND b.page_id=(s->>'page_id')::uuid AND b.id=(s->>'block_id')::uuid AND b.source_hash=s->>'source_hash' AND b.deleted_at IS NULL AND position(sushua_normalize_quote(s->>'source_quote') IN sushua_normalize_quote(sushua_source_representation(b.text,b.markdown,b.block_type::text,coalesce(s->>'source_representation','text')))) > 0 AND length(sushua_normalize_quote(s->>'source_quote')) > 0) THEN RAISE EXCEPTION 'worker_ai_question_source_not_grounded' USING ERRCODE='P0001'; END IF;
    IF r.source_selection IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(r.source_selection) selected
      WHERE selected->>'blockId'=s->>'block_id' AND selected->>'pageId'=s->>'page_id'
        AND selected->>'documentVersionId'=s->>'document_version_id' AND selected->>'sourceHash'=s->>'source_hash'
        AND coalesce(selected->>'sourceRepresentation','text')=coalesce(s->>'source_representation','text')
        AND strpos(sushua_normalize_quote(selected->>'sourceQuote'),sushua_normalize_quote(s->>'source_quote'))>0
    ) THEN RAISE EXCEPTION 'worker_ai_question_source_not_grounded' USING ERRCODE='P0001'; END IF;
    INSERT INTO question_sources(question_version_id,workspace_id,document_version_id,page_id,block_id,bbox,source_quote,source_hash,relation,source_representation) VALUES(p_version_id,j.workspace_id,r.document_version_id,(s->>'page_id')::uuid,(s->>'block_id')::uuid,s->'bbox',s->>'source_quote',s->>'source_hash',(s->>'relation')::source_relation,coalesce(s->>'source_representation','text'));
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
         AND position(sushua_normalize_quote(s->>'source_quote') IN sushua_normalize_quote(sushua_source_representation(b.text,b.markdown,b.block_type::text,coalesce(s->>'source_representation','text')))) > 0 AND length(sushua_normalize_quote(s->>'source_quote')) > 0
    ) THEN
      RAISE EXCEPTION 'worker_ai_question_source_not_grounded' USING ERRCODE = 'P0001';
    END IF;
    IF r.source_selection IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(r.source_selection) selected
      WHERE selected->>'blockId'=s->>'block_id' AND selected->>'pageId'=s->>'page_id'
        AND selected->>'documentVersionId'=s->>'document_version_id' AND selected->>'sourceHash'=s->>'source_hash'
        AND coalesce(selected->>'sourceRepresentation','text')=coalesce(s->>'source_representation','text')
        AND strpos(sushua_normalize_quote(selected->>'sourceQuote'),sushua_normalize_quote(s->>'source_quote'))>0
    ) THEN RAISE EXCEPTION 'worker_ai_question_source_not_grounded' USING ERRCODE='P0001'; END IF;
    INSERT INTO question_sources(
      question_version_id, workspace_id, document_version_id, page_id, block_id, bbox,
      source_quote, source_hash, relation, source_representation
    ) VALUES (
      p_version_id, j.workspace_id, r.document_version_id, (s->>'page_id')::uuid,
      (s->>'block_id')::uuid, s->'bbox', s->>'source_quote', s->>'source_hash',
      (s->>'relation')::source_relation, coalesce(s->>'source_representation','text')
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


-- Final publication applies the same whitespace matching as the grounded worker gate.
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
  AND b.deleted_at IS NULL AND dv.status='ready' AND b.source_hash=s.source_hash
  AND length(sushua_normalize_quote(s.source_quote))>0 AND strpos(sushua_normalize_quote(sushua_source_representation(b.text,b.markdown,b.block_type::text,s.source_representation)),sushua_normalize_quote(s.source_quote))>0
  AND (s.bbox->>0)::numeric >= (b.bbox->>0)::numeric AND (s.bbox->>1)::numeric >= (b.bbox->>1)::numeric
  AND (s.bbox->>0)::numeric+(s.bbox->>2)::numeric <= (b.bbox->>0)::numeric+(b.bbox->>2)::numeric
  AND (s.bbox->>1)::numeric+(s.bbox->>3)::numeric <= (b.bbox->>1)::numeric+(b.bbox->>3)::numeric FOR SHARE OF b,dv,d;
  IF NOT FOUND THEN RETURN false; END IF;
 END LOOP;
 INSERT INTO question_auto_publications(workspace_id,question_version_id,reason) VALUES(v.workspace_id,p_version,p_reason) ON CONFLICT DO NOTHING;
 UPDATE questions SET status='ready' WHERE id=q.id AND workspace_id=q.workspace_id;
 RETURN true;
END $$;

-- Match the same whitespace-normalized quotation contract as the V2 publisher.
CREATE OR REPLACE FUNCTION confirm_question_v1(p_question uuid,p_version uuid,p_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE w uuid:=app_current_workspace_id(); actor uuid:=app_current_learner_id();
  q questions%ROWTYPE; s question_sources%ROWTYPE; old_version uuid;
BEGIN
  IF p_key IS NULL OR length(btrim(p_key)) NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'invalid_confirmation_key'; END IF;
  -- Lock the access revocation boundary before the question, matching content deletion.
  PERFORM 1 FROM workspaces ws JOIN workspace_members m ON m.workspace_id=ws.id
    WHERE ws.id=w AND ws.deleted_at IS NULL AND m.learner_id=actor AND m.role IN ('owner','editor') FOR SHARE OF ws,m;
  IF NOT FOUND THEN RAISE EXCEPTION 'question_not_found'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(w::text||':'||p_question::text,0));
  SELECT * INTO q FROM questions WHERE workspace_id=w AND id=p_question AND status<>'archived' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'question_not_found'; END IF;
  IF p_version IS NULL OR q.current_version_id IS DISTINCT FROM p_version THEN RAISE EXCEPTION 'question_version_conflict'; END IF;
  SELECT question_version_id INTO old_version FROM question_confirmations
    WHERE workspace_id=w AND question_id=p_question AND learner_id=actor AND idempotency_key=p_key;
  IF FOUND AND old_version<>p_version THEN RAISE EXCEPTION 'confirmation_idempotency_conflict'; END IF;
  IF q.origin IN ('ai','variant') AND (
    NOT EXISTS(SELECT 1 FROM question_sources WHERE workspace_id=w AND question_version_id=p_version AND relation='supports_stem')
    OR NOT EXISTS(SELECT 1 FROM question_sources WHERE workspace_id=w AND question_version_id=p_version AND relation='supports_answer')) THEN
    RAISE EXCEPTION 'question_source_invalid';
  END IF;
  FOR s IN SELECT * FROM question_sources WHERE workspace_id=w AND question_version_id=p_version LOOP
    PERFORM 1 FROM blocks b JOIN document_versions dv ON dv.workspace_id=b.workspace_id AND dv.id=b.document_version_id
      JOIN documents d ON d.workspace_id=dv.workspace_id AND d.id=dv.document_id
      WHERE b.workspace_id=w AND b.id=s.block_id AND b.page_id=s.page_id AND dv.id=s.document_version_id
        AND b.deleted_at IS NULL AND d.deleted_at IS NULL AND dv.status='ready' AND b.source_hash=s.source_hash
        AND strpos(regexp_replace(sushua_source_representation(b.text,b.markdown,b.block_type::text,s.source_representation),'[[:space:]]','','g'),regexp_replace(s.source_quote,'[[:space:]]','','g'))>0
        AND (s.bbox->>0)::numeric >= (b.bbox->>0)::numeric AND (s.bbox->>1)::numeric >= (b.bbox->>1)::numeric
        AND (s.bbox->>0)::numeric+(s.bbox->>2)::numeric <= (b.bbox->>0)::numeric+(b.bbox->>2)::numeric
        AND (s.bbox->>1)::numeric+(s.bbox->>3)::numeric <= (b.bbox->>1)::numeric+(b.bbox->>3)::numeric
      FOR SHARE OF b,dv,d;
    IF NOT FOUND THEN RAISE EXCEPTION 'question_source_invalid'; END IF;
  END LOOP;
  INSERT INTO question_confirmations(workspace_id,question_id,question_version_id,learner_id,idempotency_key)
    VALUES(w,p_question,p_version,actor,p_key) ON CONFLICT DO NOTHING;
  UPDATE questions SET status='ready' WHERE workspace_id=w AND id=p_question;
  RETURN jsonb_build_object('questionId',p_question,'questionVersionId',p_version,'status','ready');
END;
$$;
