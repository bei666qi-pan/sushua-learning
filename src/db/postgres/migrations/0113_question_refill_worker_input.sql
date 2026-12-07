-- Keep refill deduplication inside the existing consent-checked worker boundary.
-- CREATE OR REPLACE retains existing EXECUTE grants; no table access is granted.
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
   AND b.deleted_at IS NULL AND dv.status='ready' AND strpos(coalesce(nullif(b.text,''),b.markdown,''),s->>'sourceQuote')>0;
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
