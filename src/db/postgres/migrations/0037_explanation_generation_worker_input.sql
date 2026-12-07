CREATE OR REPLACE FUNCTION load_explanation_generation_input_v1(p_job_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_job jobs%ROWTYPE;
  v_request explanation_generation_requests%ROWTYPE;
  v_version question_versions%ROWTYPE;
  v_sources jsonb;
BEGIN
  SELECT * INTO v_job FROM jobs WHERE id=p_job_id AND type='explanation.generate' AND state='running' FOR UPDATE;
  IF NOT FOUND OR v_job.learner_id IS NULL THEN RAISE EXCEPTION 'explanation_generation_job_not_found' USING ERRCODE='P0001'; END IF;
  SELECT * INTO v_request FROM explanation_generation_requests WHERE job_id=p_job_id AND workspace_id=v_job.workspace_id;
  IF NOT FOUND OR v_request.question_version_id <> v_job.resource_id THEN RAISE EXCEPTION 'explanation_generation_request_not_found' USING ERRCODE='P0001'; END IF;
  SELECT * INTO v_version FROM question_versions WHERE id=v_request.question_version_id AND workspace_id=v_job.workspace_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'explanation_generation_question_not_found' USING ERRCODE='P0001'; END IF;

  WITH raw AS (
    SELECT qs.document_version_id,qs.page_id,qs.block_id,qs.bbox,qs.source_quote,qs.source_hash,p.page_number,b.reading_order
      FROM question_sources qs
      JOIN blocks b ON b.id=qs.block_id AND b.workspace_id=qs.workspace_id AND b.document_version_id=qs.document_version_id AND b.page_id=qs.page_id AND b.source_hash=qs.source_hash
      JOIN pages p ON p.id=qs.page_id AND p.workspace_id=qs.workspace_id AND p.document_version_id=qs.document_version_id
     WHERE qs.workspace_id=v_job.workspace_id AND qs.question_version_id=v_version.id AND b.deleted_at IS NULL
  ), numbered AS (
    SELECT *,coalesce(sum(char_length(source_quote)) over (ORDER BY page_number,reading_order,block_id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0) AS consumed FROM raw
  ), packed AS (
    SELECT *,left(source_quote,greatest(0,v_request.max_source_characters-consumed)::integer) AS excerpt FROM numbered WHERE consumed < v_request.max_source_characters
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('documentVersionId',document_version_id,'pageId',page_id,'blockId',block_id,'bbox',bbox,'sourceQuote',excerpt,'sourceHash',source_hash) ORDER BY page_number,reading_order,block_id),'[]'::jsonb)
    INTO v_sources FROM packed WHERE excerpt <> '';
  RETURN jsonb_build_object(
    'jobId',v_job.id,'workspaceId',v_job.workspace_id,'learnerId',v_job.learner_id,
    'questionVersionId',v_version.id,'mode',v_request.mode::text,'maxSourceCharacters',v_request.max_source_characters,
    'question',jsonb_build_object('stem',v_version.stem,'options',v_version.options,'answer',v_version.answer),'sources',v_sources
  );
END;
$$;
REVOKE ALL ON FUNCTION load_explanation_generation_input_v1(uuid) FROM PUBLIC;
