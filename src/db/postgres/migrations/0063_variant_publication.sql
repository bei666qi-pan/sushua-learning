CREATE TABLE variant_publications (
  job_id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  parent_version_id uuid NOT NULL,
  subject_hash text NOT NULL,
  question_id uuid NOT NULL,
  question_version_id uuid NOT NULL,
  FOREIGN KEY(workspace_id,job_id) REFERENCES jobs(workspace_id,id),
  FOREIGN KEY(workspace_id,parent_version_id) REFERENCES question_versions(workspace_id,id),
  FOREIGN KEY(workspace_id,question_id) REFERENCES questions(workspace_id,id),
  FOREIGN KEY(workspace_id,question_version_id) REFERENCES question_versions(workspace_id,id)
);
ALTER TABLE variant_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE variant_publications FORCE ROW LEVEL SECURITY;

CREATE FUNCTION publish_variant_v1(p_job uuid,p_attempt integer,p_question uuid,p_version uuid,p_draft jsonb,p_generation uuid,p_answer uuid,p_meaning uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r jsonb; w uuid; actor uuid; parent question_versions%ROWTYPE; parent_type question_type;
  prior variant_publications%ROWTYPE; g ai_generations%ROWTYPE; s jsonb; n integer;
BEGIN
  r:=load_variant_request_v1(p_job,p_attempt);
  w:=(r->>'workspaceId')::uuid; actor:=(r->>'learnerId')::uuid;
  PERFORM verify_variant_audits_v1(p_job,p_attempt,p_draft,p_generation,p_answer,p_meaning);
  SELECT * INTO prior FROM variant_publications WHERE job_id=p_job;
  IF FOUND THEN
    IF prior.subject_hash<>variant_subject_hash_v1(p_draft) THEN RAISE EXCEPTION 'variant_publication_conflict'; END IF;
    RETURN jsonb_build_object('questionId',prior.question_id,'questionVersionId',prior.question_version_id);
  END IF;
  SELECT * INTO parent FROM question_versions WHERE id=(r->>'parentVersionId')::uuid AND workspace_id=w;
  IF NOT FOUND THEN RAISE EXCEPTION 'variant_parent_not_found'; END IF;
  SELECT type INTO parent_type FROM questions WHERE id=parent.question_id AND workspace_id=w AND status='ready' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'variant_parent_not_found'; END IF;
  IF (p_draft->>'type') IS DISTINCT FROM parent_type::text
    OR (p_draft->>'difficulty') IS DISTINCT FROM (r->>'targetDifficulty')
    OR coalesce(length(btrim(p_draft->>'stem')),0) NOT BETWEEN 1 AND 20000
    OR p_draft->>'stem'=parent.stem
    OR jsonb_typeof(p_draft->'options') IS DISTINCT FROM 'array'
    OR jsonb_typeof(p_draft->'answer') IS DISTINCT FROM 'array'
    OR jsonb_typeof(p_draft->'rubric') IS DISTINCT FROM 'object'
    OR jsonb_typeof(p_draft->'sources') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'invalid_variant_draft'; END IF;
  IF jsonb_array_length(p_draft->'sources') NOT BETWEEN 2 AND 100 THEN RAISE EXCEPTION 'variant_source_invalid'; END IF;
  FOR s IN SELECT value FROM jsonb_array_elements(p_draft->'sources') LOOP
    -- Restrict publication to the exact authorized parent evidence, not arbitrary tenant blocks.
    PERFORM 1 FROM question_sources qs JOIN blocks b ON b.id=qs.block_id AND b.workspace_id=qs.workspace_id
      JOIN document_versions dv ON dv.id=qs.document_version_id AND dv.workspace_id=qs.workspace_id
      JOIN documents d ON d.id=dv.document_id AND d.workspace_id=dv.workspace_id
      WHERE qs.workspace_id=w AND qs.question_version_id=parent.id
        AND qs.document_version_id=(s->>'document_version_id')::uuid AND qs.page_id=(s->>'page_id')::uuid
        AND qs.block_id=(s->>'block_id')::uuid AND qs.source_hash=s->>'source_hash'
        AND qs.relation::text=s->>'relation' AND qs.source_quote=s->>'source_quote' AND qs.bbox=s->'bbox'
        AND b.deleted_at IS NULL AND d.deleted_at IS NULL AND dv.status='ready' AND b.source_hash=qs.source_hash
        AND strpos(coalesce(nullif(b.text,''),b.markdown,''),qs.source_quote)>0
        AND (qs.bbox->>0)::numeric >= (b.bbox->>0)::numeric AND (qs.bbox->>1)::numeric >= (b.bbox->>1)::numeric
        AND (qs.bbox->>0)::numeric+(qs.bbox->>2)::numeric <= (b.bbox->>0)::numeric+(b.bbox->>2)::numeric
        AND (qs.bbox->>1)::numeric+(qs.bbox->>3)::numeric <= (b.bbox->>1)::numeric+(b.bbox->>3)::numeric
      FOR SHARE OF b,d,dv;
    IF NOT FOUND THEN RAISE EXCEPTION 'variant_source_invalid'; END IF;
  END LOOP;
  IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_draft->'sources') AS item(value) WHERE item.value->>'relation'='supports_stem')
    OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_draft->'sources') AS item(value) WHERE item.value->>'relation'='supports_answer') THEN
    RAISE EXCEPTION 'variant_source_invalid';
  END IF;
  SELECT * INTO g FROM ai_generations WHERE id=p_generation;
  INSERT INTO questions(id,workspace_id,origin,parent_question_id,type,status,created_by_learner_id)
    VALUES(p_question,w,'variant',parent.question_id,parent_type,'draft',actor);
  INSERT INTO question_versions(id,workspace_id,question_id,version,stem,options,answer,rubric,explanation,difficulty,cognitive_level,chapter,confidence,generator_model,prompt_version,ai_generation_id,created_by_learner_id)
    VALUES(p_version,w,p_question,1,p_draft->>'stem',p_draft->'options',p_draft->'answer',p_draft->'rubric',p_draft->>'explanation',
      (r->>'targetDifficulty')::smallint,(p_draft->>'cognitive_level')::cognitive_level,p_draft->>'chapter',
      (p_draft->>'confidence')::double precision,g.model,g.prompt_version,g.id,actor);
  INSERT INTO question_sources(workspace_id,question_version_id,document_version_id,page_id,block_id,bbox,source_quote,source_hash,relation)
    SELECT w,p_version,(item.value->>'document_version_id')::uuid,(item.value->>'page_id')::uuid,(item.value->>'block_id')::uuid,
      item.value->'bbox',item.value->>'source_quote',item.value->>'source_hash',(item.value->>'relation')::source_relation FROM jsonb_array_elements(p_draft->'sources') AS item(value);
  INSERT INTO question_concepts(workspace_id,question_version_id,concept_id,weight,is_primary)
    SELECT w,p_version,concept_id,weight,is_primary FROM question_concepts WHERE workspace_id=w AND question_version_id=parent.id;
  GET DIAGNOSTICS n=ROW_COUNT;
  IF n=0 THEN RAISE EXCEPTION 'variant_parent_concepts_required'; END IF;
  UPDATE questions SET current_version_id=p_version WHERE id=p_question AND workspace_id=w;
  INSERT INTO variant_publications VALUES(p_job,w,parent.id,variant_subject_hash_v1(p_draft),p_question,p_version);
  RETURN jsonb_build_object('questionId',p_question,'questionVersionId',p_version);
END;
$$;
REVOKE ALL ON FUNCTION publish_variant_v1(uuid,integer,uuid,uuid,jsonb,uuid,uuid,uuid) FROM PUBLIC;
