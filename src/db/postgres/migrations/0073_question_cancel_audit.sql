-- Cancellation may terminate existing audits, never approve or start new work.
-- Retain attempt, workspace, replay, row-lock and execute-permission guards.

CREATE OR REPLACE FUNCTION finish_question_generation_audit_v1(
  p_job_id uuid,
  p_expected_attempt integer,
  p_generation_id uuid,
  p_usage_id uuid,
  p_status text,
  p_schema_valid boolean,
  p_grounded boolean,
  p_input_tokens integer,
  p_cached_tokens integer,
  p_output_tokens integer,
  p_cost numeric,
  p_currency text,
  p_latency_ms integer,
  p_provider_request_id text,
  p_error_code text,
  p_unit_rates jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_job jobs%ROWTYPE;
  v_generation ai_generations%ROWTYPE;
  v_status text;
  v_completed boolean := false;
BEGIN
  IF p_expected_attempt IS NULL OR p_expected_attempt NOT BETWEEN 1 AND 10
    OR substring(p_generation_id::text FROM 15 FOR 1) <> '7'
    OR substring(p_usage_id::text FROM 15 FOR 1) <> '7'
    OR p_status NOT IN ('succeeded','failed','cancelled')
    OR p_input_tokens IS NULL OR p_input_tokens < 0
    OR p_cached_tokens IS NULL OR p_cached_tokens < 0
    OR p_output_tokens IS NULL OR p_output_tokens < 0
    OR p_cost IS NULL OR p_cost < 0
    OR p_currency IS NULL OR p_currency !~ '^[A-Z]{3}$'
    OR p_latency_ms IS NULL OR p_latency_ms < 0
    OR (p_provider_request_id IS NOT NULL AND (length(p_provider_request_id) NOT BETWEEN 1 AND 500))
    OR (p_error_code IS NOT NULL AND p_error_code !~ '^[a-z][a-z0-9_.-]{0,119}$')
    OR p_unit_rates IS NULL OR jsonb_typeof(p_unit_rates) <> 'object' OR octet_length(p_unit_rates::text) > 2048
    OR (p_status = 'succeeded' AND (p_schema_valid IS NOT TRUE OR p_grounded IS NOT TRUE OR p_error_code IS NOT NULL)) THEN
    RAISE EXCEPTION 'invalid_question_generation_audit_finish' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_job
  FROM jobs
  WHERE id = p_job_id
    AND type = 'question.generate'
    AND (state = 'running' OR (state = 'cancel_requested' AND p_status = 'cancelled'))
  FOR UPDATE;
  IF NOT FOUND OR v_job.learner_id IS NULL THEN
    RAISE EXCEPTION 'question_generation_job_not_found' USING ERRCODE = 'P0001';
  END IF;
  IF v_job.attempt <> p_expected_attempt THEN
    RAISE EXCEPTION 'question_generation_attempt_mismatch' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_generation
  FROM ai_generations
  WHERE id = p_generation_id
    AND workspace_id = v_job.workspace_id
    AND job_id = v_job.id
    AND job_attempt = p_expected_attempt
    AND task_type = 'question.generate'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'question_generation_audit_not_found' USING ERRCODE = 'P0001';
  END IF;

  IF v_generation.status = 'running' THEN
    UPDATE ai_generations
       SET status = p_status::ai_generation_status,
           schema_valid = p_schema_valid,
           grounded = p_grounded,
           input_tokens = p_input_tokens,
           cached_tokens = p_cached_tokens,
           output_tokens = p_output_tokens,
           cost = p_cost,
           currency = p_currency,
           latency_ms = p_latency_ms,
           provider_request_id = p_provider_request_id,
           error_code = p_error_code,
           finished_at = clock_timestamp()
     WHERE id = v_generation.id;
    INSERT INTO ai_usage(
      id, workspace_id, learner_id, generation_id, provider, model, task_type,
      input_tokens, cached_tokens, output_tokens, unit_rates, cost, currency, occurred_at
    ) VALUES (
      p_usage_id, v_job.workspace_id, v_job.learner_id, v_generation.id, v_generation.provider,
      v_generation.model, 'question.generate', p_input_tokens, p_cached_tokens, p_output_tokens,
      p_unit_rates, p_cost, p_currency, clock_timestamp()
    ) ON CONFLICT (workspace_id, generation_id) DO NOTHING;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'question_generation_usage_conflict' USING ERRCODE = 'P0001';
    END IF;
    v_completed := true;
  ELSIF v_generation.status IS NOT DISTINCT FROM p_status::ai_generation_status
    AND v_generation.schema_valid IS NOT DISTINCT FROM p_schema_valid
    AND v_generation.grounded IS NOT DISTINCT FROM p_grounded
    AND v_generation.input_tokens IS NOT DISTINCT FROM p_input_tokens
    AND v_generation.cached_tokens IS NOT DISTINCT FROM p_cached_tokens
    AND v_generation.output_tokens IS NOT DISTINCT FROM p_output_tokens
    AND v_generation.cost IS NOT DISTINCT FROM p_cost
    AND v_generation.currency IS NOT DISTINCT FROM p_currency
    AND v_generation.latency_ms IS NOT DISTINCT FROM p_latency_ms
    AND v_generation.provider_request_id IS NOT DISTINCT FROM p_provider_request_id
    AND v_generation.error_code IS NOT DISTINCT FROM p_error_code
    AND EXISTS (
      SELECT 1 FROM ai_usage u
      WHERE u.workspace_id = v_job.workspace_id
        AND u.generation_id = v_generation.id
        AND u.id = p_usage_id
        AND u.learner_id IS NOT DISTINCT FROM v_job.learner_id
        AND u.input_tokens = p_input_tokens
        AND u.cached_tokens = p_cached_tokens
        AND u.output_tokens = p_output_tokens
        AND u.cost = p_cost
        AND u.currency = p_currency
        AND u.unit_rates = p_unit_rates
    ) THEN
    v_completed := false;
  ELSE
    RAISE EXCEPTION 'question_generation_audit_conflict' USING ERRCODE = 'P0001';
  END IF;

  v_status := CASE WHEN v_completed THEN 'completed' ELSE 'replayed' END;
  RETURN jsonb_build_object(
    'status', v_status,
    'generationId', v_generation.id,
    'jobId', v_job.id,
    'workspaceId', v_job.workspace_id,
    'learnerId', v_job.learner_id,
    'attempt', v_job.attempt
  );
END;
$$;

REVOKE ALL ON FUNCTION finish_question_generation_audit_v1(uuid, integer, uuid, uuid, text, boolean, boolean, integer, integer, integer, numeric, text, integer, text, text, jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION finish_independent_check_v1(p_job uuid,p_attempt integer,p_id uuid,p_outcome text,p_request text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j jobs%ROWTYPE; g ai_generations%ROWTYPE;
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('agreed','disagreed','manual_review_required','failed')
    OR (p_request IS NOT NULL AND length(p_request)>240) THEN RAISE EXCEPTION 'invalid_independent_check_result'; END IF;
  SELECT * INTO j FROM jobs WHERE id=p_job AND type='question.generate' AND (state='running' OR (state='cancel_requested' AND p_outcome='failed')) FOR UPDATE;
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

