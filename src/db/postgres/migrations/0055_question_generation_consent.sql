ALTER TABLE question_generation_requests
  ADD COLUMN ai_consent jsonb,
  ADD COLUMN ai_consented_at timestamptz,
  ADD CONSTRAINT question_generation_consent_valid CHECK (
    (ai_consent IS NULL AND ai_consented_at IS NULL) OR
    (ai_consent IS NOT NULL AND ai_consented_at IS NOT NULL AND
     ai_consent = '{"generation":true,"independentValidation":true}'::jsonb)
  );

-- Old records remain unconsented; a deployment cannot infer user permission.
CREATE FUNCTION schedule_question_generation_v2(
  p_candidate_job_id uuid, p_trace_id uuid, p_document_version_id uuid,
  p_idempotency_key text, p_request_hash text, p_max_source_characters integer,
  p_requested_count integer, p_budget jsonb, p_learner_id uuid,
  p_workspace_id uuid, p_requested_at timestamptz, p_ai_consent jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_result jsonb; v_consent jsonb;
BEGIN
  IF p_ai_consent IS DISTINCT FROM '{"generation":true,"independentValidation":true}'::jsonb THEN
    RAISE EXCEPTION 'external_ai_consent_required' USING ERRCODE='P0001';
  END IF;
  v_result := schedule_question_generation_v1(p_candidate_job_id,p_trace_id,p_document_version_id,
    p_idempotency_key,p_request_hash,p_max_source_characters,p_requested_count,p_budget,
    p_learner_id,p_workspace_id,p_requested_at);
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
$$;
REVOKE ALL ON FUNCTION schedule_question_generation_v2(uuid,uuid,uuid,text,text,integer,integer,jsonb,uuid,uuid,timestamptz,jsonb) FROM PUBLIC;
