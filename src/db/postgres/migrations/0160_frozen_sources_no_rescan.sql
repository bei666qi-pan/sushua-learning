-- Skip unused full-document packing for requests with frozen source selections.
CREATE OR REPLACE FUNCTION load_question_generation_input_base_difficulty_v1(p_job_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_job jobs%ROWTYPE; v_request question_generation_requests%ROWTYPE; v_sources jsonb;
BEGIN
  SELECT * INTO v_job FROM jobs WHERE id=p_job_id AND type='question.generate' AND state='running' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'question_generation_job_not_found' USING ERRCODE='P0001'; END IF;
  SELECT * INTO v_request FROM question_generation_requests WHERE job_id=p_job_id AND workspace_id=v_job.workspace_id;
  IF NOT FOUND OR v_request.document_version_id <> v_job.resource_id THEN
    RAISE EXCEPTION 'question_generation_request_not_found' USING ERRCODE='P0001';
  END IF;
  IF v_request.ai_consent IS DISTINCT FROM '{"generation":true,"independentValidation":true}'::jsonb
    OR v_request.ai_consented_at IS NULL THEN
    RAISE EXCEPTION 'external_ai_consent_required' USING ERRCODE='P0001';
  END IF;
  IF v_request.source_selection IS NOT NULL THEN
    -- The outer frozen-source loader validates identities, representation and exact excerpts.
    -- Retain all job/request/consent checks above; do not fetch text that will be discarded.
    v_sources:=v_request.source_selection;
  ELSE
  WITH raw AS (
    SELECT b.document_version_id,b.page_id,b.id AS block_id,b.bbox,COALESCE(NULLIF(b.text,''),NULLIF(b.markdown,'')) AS quote,b.source_hash,p.page_number,b.reading_order
    FROM blocks b JOIN pages p ON p.id=b.page_id AND p.workspace_id=b.workspace_id AND p.document_version_id=b.document_version_id
    WHERE b.workspace_id=v_job.workspace_id AND b.document_version_id=v_request.document_version_id AND b.deleted_at IS NULL AND COALESCE(NULLIF(b.text,''),NULLIF(b.markdown,'')) IS NOT NULL
  ), numbered AS (
    SELECT *,coalesce(sum(char_length(quote)) over (ORDER BY page_number,reading_order,block_id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0) AS consumed FROM raw
  ), packed AS (
    SELECT *,left(quote,greatest(0,v_request.max_source_characters-consumed)::integer) AS excerpt FROM numbered WHERE consumed<v_request.max_source_characters
  ) SELECT coalesce(jsonb_agg(jsonb_build_object('documentVersionId',document_version_id,'pageId',page_id,'blockId',block_id,'bbox',bbox,'sourceQuote',excerpt,'sourceHash',source_hash) ORDER BY page_number,reading_order,block_id),'[]'::jsonb)
    INTO v_sources FROM packed WHERE excerpt<>'';
  END IF;
  RETURN jsonb_build_object('jobId',v_job.id,'workspaceId',v_job.workspace_id,'learnerId',v_job.learner_id,'documentVersionId',v_request.document_version_id,'maxSourceCharacters',v_request.max_source_characters,'requestedCount',v_request.requested_count,'sources',v_sources);
END;
$$;
REVOKE ALL ON FUNCTION load_question_generation_input_base_difficulty_v1(uuid) FROM PUBLIC;
