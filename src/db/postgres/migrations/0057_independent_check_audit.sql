ALTER TYPE job_type ADD VALUE IF NOT EXISTS 'question.validate';

CREATE FUNCTION start_independent_check_v1(p_job uuid,p_attempt integer,p_id uuid,p_provider text,p_model text,p_prompt text,p_hash text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j jobs%ROWTYPE;
BEGIN
  SELECT * INTO j FROM jobs WHERE id=p_job AND type='question.generate' AND state='running' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'independent_check_job_not_found'; END IF;
  IF p_attempt IS NULL OR j.attempt<>p_attempt THEN RAISE EXCEPTION 'independent_check_attempt_mismatch'; END IF;
  IF NOT EXISTS (SELECT 1 FROM question_generation_requests WHERE job_id=j.id AND workspace_id=j.workspace_id
    AND ai_consent='{"generation":true,"independentValidation":true}'::jsonb AND ai_consented_at IS NOT NULL) THEN
    RAISE EXCEPTION 'external_ai_consent_required';
  END IF;
  INSERT INTO ai_generations(id,workspace_id,job_id,job_attempt,task_type,provider,model,prompt_version,input_hash,status,started_at)
    VALUES(p_id,j.workspace_id,j.id,p_attempt,'question.validate',p_provider,p_model,p_prompt,p_hash,'running',clock_timestamp());
  RETURN p_id;
END;
$$;

CREATE FUNCTION finish_independent_check_v1(p_job uuid,p_attempt integer,p_id uuid,p_outcome text,p_request text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j jobs%ROWTYPE; g ai_generations%ROWTYPE;
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('agreed','disagreed','manual_review_required','failed')
    OR (p_request IS NOT NULL AND length(p_request)>240) THEN RAISE EXCEPTION 'invalid_independent_check_result'; END IF;
  SELECT * INTO j FROM jobs WHERE id=p_job AND type='question.generate' AND state='running' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'independent_check_job_not_found'; END IF;
  IF p_attempt IS NULL OR j.attempt<>p_attempt THEN RAISE EXCEPTION 'independent_check_attempt_mismatch'; END IF;
  SELECT * INTO g FROM ai_generations WHERE id=p_id AND job_id=j.id AND workspace_id=j.workspace_id
    AND task_type='question.validate' AND job_attempt=p_attempt FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'independent_check_not_found'; END IF;
  IF g.status<>'running' THEN
    IF g.settings->>'outcome' IS DISTINCT FROM p_outcome OR g.provider_request_id IS DISTINCT FROM p_request THEN
      RAISE EXCEPTION 'independent_check_conflict';
    END IF;
    RETURN;
  END IF;
  UPDATE ai_generations SET status=CASE WHEN p_outcome='failed' THEN 'failed'::ai_generation_status ELSE 'succeeded'::ai_generation_status END,
    settings=jsonb_build_object('outcome',p_outcome),provider_request_id=p_request,finished_at=clock_timestamp()
    WHERE id=p_id;
  -- Agreement alone does not establish grounding. Keep grounded/usage unknown.
END;
$$;
REVOKE ALL ON FUNCTION start_independent_check_v1(uuid,integer,uuid,text,text,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION finish_independent_check_v1(uuid,integer,uuid,text,text) FROM PUBLIC;
