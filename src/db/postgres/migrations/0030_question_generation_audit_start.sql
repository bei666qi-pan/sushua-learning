ALTER TABLE ai_generations
  ADD COLUMN job_attempt integer NOT NULL DEFAULT 1 CHECK (job_attempt BETWEEN 1 AND 10);

CREATE INDEX ai_generations_job_attempt_idx ON ai_generations(workspace_id, job_id, job_attempt, created_at, id);

CREATE OR REPLACE FUNCTION start_question_generation_audit_v1(
  p_job_id uuid,
  p_expected_attempt integer,
  p_generation_id uuid,
  p_provider text,
  p_model text,
  p_prompt_version text,
  p_input_hash text,
  p_settings jsonb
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
  v_created boolean := false;
BEGIN
  IF p_expected_attempt IS NULL OR p_expected_attempt NOT BETWEEN 1 AND 10
    OR substring(p_generation_id::text FROM 15 FOR 1) <> '7'
    OR p_provider IS NULL OR length(p_provider) NOT BETWEEN 1 AND 120
    OR p_model IS NULL OR length(p_model) NOT BETWEEN 1 AND 240
    OR p_prompt_version IS NULL OR length(p_prompt_version) NOT BETWEEN 1 AND 120
    OR p_input_hash IS NULL OR p_input_hash !~ '^[0-9a-f]{64}$'
    OR p_settings IS NULL OR jsonb_typeof(p_settings) <> 'object' OR octet_length(p_settings::text) > 4096 THEN
    RAISE EXCEPTION 'invalid_question_generation_audit' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_job
  FROM jobs
  WHERE id = p_job_id
    AND type = 'question.generate'
    AND state = 'running'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'question_generation_job_not_found' USING ERRCODE = 'P0001';
  END IF;
  IF v_job.attempt <> p_expected_attempt THEN
    RAISE EXCEPTION 'question_generation_attempt_mismatch' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO ai_generations(
    id, workspace_id, job_id, job_attempt, task_type, provider, model,
    prompt_version, input_hash, settings, status, started_at
  ) VALUES (
    p_generation_id, v_job.workspace_id, v_job.id, p_expected_attempt, 'question.generate',
    p_provider, p_model, p_prompt_version, p_input_hash, p_settings, 'running', clock_timestamp()
  ) ON CONFLICT (id) DO NOTHING
  RETURNING id INTO v_generation.id;
  v_created := FOUND;

  SELECT * INTO v_generation FROM ai_generations WHERE id = p_generation_id FOR UPDATE;
  IF NOT FOUND
    OR v_generation.workspace_id <> v_job.workspace_id
    OR v_generation.job_id <> v_job.id
    OR v_generation.job_attempt <> p_expected_attempt
    OR v_generation.task_type <> 'question.generate'
    OR v_generation.provider <> p_provider
    OR v_generation.model <> p_model
    OR v_generation.prompt_version <> p_prompt_version
    OR v_generation.input_hash <> p_input_hash
    OR v_generation.settings <> p_settings THEN
    RAISE EXCEPTION 'question_generation_audit_conflict' USING ERRCODE = 'P0001';
  END IF;
  IF v_generation.status <> 'running' THEN
    RAISE EXCEPTION 'question_generation_audit_not_running' USING ERRCODE = 'P0001';
  END IF;

  v_status := CASE WHEN v_created THEN 'started' ELSE 'replayed' END;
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

REVOKE ALL ON FUNCTION start_question_generation_audit_v1(uuid, integer, uuid, text, text, text, text, jsonb) FROM PUBLIC;
