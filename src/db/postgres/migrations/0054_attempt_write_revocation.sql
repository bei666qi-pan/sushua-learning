-- Serialize learning writes with Workspace soft deletion before taking child locks.
CREATE FUNCTION lock_active_learning_workspace_v1(p_workspace_id uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM workspaces
    WHERE id = p_workspace_id AND deleted_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  RETURN app_learning_workspace_active(p_workspace_id);
END;
$$;
REVOKE ALL ON FUNCTION lock_active_learning_workspace_v1(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION create_attempt_v1(
  p_attempt_id uuid,
  p_workspace_id uuid,
  p_mode text,
  p_client_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_attempt attempts%ROWTYPE;
BEGIN
  IF app_current_learner_id() IS NULL
    OR app_current_workspace_id() IS DISTINCT FROM p_workspace_id THEN
    RAISE EXCEPTION 'invalid_attempt_context' USING ERRCODE = 'P0001';
  END IF;
  IF substring(p_attempt_id::text FROM 15 FOR 1) <> '7' THEN
    RAISE EXCEPTION 'invalid_attempt_id' USING ERRCODE = 'P0001';
  END IF;
  IF p_mode NOT IN ('practice', 'exam', 'review') THEN
    RAISE EXCEPTION 'invalid_attempt_mode' USING ERRCODE = 'P0001';
  END IF;
  IF p_client_key IS NULL
    OR length(p_client_key) NOT BETWEEN 1 AND 200
    OR btrim(p_client_key) <> p_client_key THEN
    RAISE EXCEPTION 'invalid_attempt_client_key' USING ERRCODE = 'P0001';
  END IF;
  IF NOT lock_active_learning_workspace_v1(p_workspace_id) THEN
    RAISE EXCEPTION 'attempt_workspace_forbidden' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM workspace_members
    WHERE workspace_id = p_workspace_id
      AND learner_id = app_current_learner_id()
      AND role IN ('owner', 'editor')
  ) THEN
    RAISE EXCEPTION 'attempt_workspace_forbidden' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    p_workspace_id::text || ':' || app_current_learner_id()::text || ':' || p_client_key,
    0
  ));
  SELECT * INTO v_attempt
  FROM attempts
  WHERE learner_id = app_current_learner_id()
    AND client_key = p_client_key
  FOR UPDATE;
  IF FOUND THEN
    IF v_attempt.workspace_id <> p_workspace_id OR v_attempt.mode::text <> p_mode THEN
      RAISE EXCEPTION 'attempt_idempotency_conflict' USING ERRCODE = 'P0001';
    END IF;
    RETURN jsonb_build_object(
      'status', 'replayed',
      'attempt', jsonb_build_object(
        'id', v_attempt.id,
        'workspaceId', v_attempt.workspace_id,
        'learnerId', v_attempt.learner_id,
        'mode', v_attempt.mode,
        'status', v_attempt.status,
        'clientKey', v_attempt.client_key
      )
    );
  END IF;

  INSERT INTO attempts(id, workspace_id, learner_id, mode, client_key)
  VALUES(p_attempt_id, p_workspace_id, app_current_learner_id(), p_mode::attempt_mode, p_client_key)
  RETURNING * INTO v_attempt;
  RETURN jsonb_build_object(
    'status', 'created',
    'attempt', jsonb_build_object(
      'id', v_attempt.id,
      'workspaceId', v_attempt.workspace_id,
      'learnerId', v_attempt.learner_id,
      'mode', v_attempt.mode,
      'status', v_attempt.status,
      'clientKey', v_attempt.client_key
    )
  );
END;
$$;
REVOKE ALL ON FUNCTION create_attempt_v1(uuid, uuid, text, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION write_attempt_responses_v1(
  p_attempt_id uuid,
  p_workspace_id uuid,
  p_responses jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_attempt attempts%ROWTYPE;
  v_item jsonb;
  v_existing responses%ROWTYPE;
  v_created boolean := false;
  v_keys text[] := ARRAY[]::text[];
  v_key text;
  v_output jsonb := '[]'::jsonb;
BEGIN
  IF app_current_learner_id() IS NULL
    OR app_current_workspace_id() IS DISTINCT FROM p_workspace_id THEN
    RAISE EXCEPTION 'invalid_response_context' USING ERRCODE = 'P0001';
  END IF;
  IF p_responses IS NULL
    OR jsonb_typeof(p_responses) <> 'array'
    OR jsonb_array_length(p_responses) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'invalid_response_batch' USING ERRCODE = 'P0001';
  END IF;

  IF NOT lock_active_learning_workspace_v1(p_workspace_id) THEN
    RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_attempt
  FROM attempts
  WHERE id = p_attempt_id
    AND workspace_id = p_workspace_id
    AND learner_id = app_current_learner_id()
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0001';
  END IF;
  IF v_attempt.status <> 'active' THEN
    RAISE EXCEPTION 'attempt_not_active' USING ERRCODE = 'P0001';
  END IF;

  -- Older clients omit hintsUsed; explicit null or malformed values remain invalid.
  SELECT jsonb_agg(CASE WHEN value ? 'hintsUsed' THEN value
    ELSE value || '{"hintsUsed":0}'::jsonb END) INTO p_responses
    FROM jsonb_array_elements(p_responses);

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_responses) LOOP
    IF jsonb_typeof(v_item) <> 'object'
      OR v_item - ARRAY['id','questionVersionId','sequence','response','normalizedResponse','correctness','score','maxScore','durationMs','hintsUsed'] <> '{}'::jsonb
      OR NOT (v_item ?& ARRAY['id','questionVersionId','sequence','response','normalizedResponse','correctness','score','maxScore','durationMs','hintsUsed'])
      OR substring(v_item->>'id' FROM 15 FOR 1) <> '7'
      OR substring(v_item->>'questionVersionId' FROM 15 FOR 1) <> '7'
      OR jsonb_typeof(v_item->'sequence') <> 'number'
      OR (v_item->>'sequence')::numeric < 1
      OR (v_item->>'sequence')::numeric <> trunc((v_item->>'sequence')::numeric)
      OR jsonb_typeof(v_item->'response') <> 'array'
      OR jsonb_typeof(v_item->'normalizedResponse') <> 'array'
      OR v_item->>'correctness' NOT IN ('correct','incorrect','partial','ungraded')
      OR jsonb_typeof(v_item->'score') <> 'number'
      OR jsonb_typeof(v_item->'maxScore') <> 'number'
      OR (v_item->>'score')::numeric < 0
      OR (v_item->>'maxScore')::numeric <= 0
      OR jsonb_typeof(v_item->'hintsUsed') <> 'number'
      OR (v_item->>'hintsUsed')::numeric NOT BETWEEN 0 AND 2147483647
      OR (v_item->>'hintsUsed')::numeric <> trunc((v_item->>'hintsUsed')::numeric)
      OR jsonb_typeof(v_item->'durationMs') <> 'number'
      OR (v_item->>'durationMs')::numeric < 0
      OR (v_item->>'durationMs')::numeric <> trunc((v_item->>'durationMs')::numeric) THEN
      RAISE EXCEPTION 'invalid_response_batch' USING ERRCODE = 'P0001';
    END IF;
    v_key := (v_item->>'questionVersionId') || ':' || (v_item->>'sequence');
    IF v_key = ANY(v_keys) THEN
      RAISE EXCEPTION 'duplicate_response_sequence' USING ERRCODE = 'P0001';
    END IF;
    v_keys := array_append(v_keys, v_key);
    IF NOT EXISTS (
      SELECT 1 FROM question_versions
      WHERE id = (v_item->>'questionVersionId')::uuid
        AND workspace_id = p_workspace_id
    ) THEN
      RAISE EXCEPTION 'question_version_not_found' USING ERRCODE = 'P0001';
    END IF;
    SELECT * INTO v_existing
    FROM responses
    WHERE attempt_id = p_attempt_id
      AND question_version_id = (v_item->>'questionVersionId')::uuid
      AND sequence = (v_item->>'sequence')::integer
    FOR UPDATE;
    IF FOUND AND (
      v_existing.response <> v_item->'response'
      OR v_existing.normalized_response <> v_item->'normalizedResponse'
      OR v_existing.correctness::text <> v_item->>'correctness'
      OR v_existing.score <> (v_item->>'score')::numeric
      OR v_existing.max_score <> (v_item->>'maxScore')::numeric
      OR v_existing.hints_used <> (v_item->>'hintsUsed')::integer
      OR v_existing.duration_ms <> (v_item->>'durationMs')::integer
    ) THEN
      RAISE EXCEPTION 'response_idempotency_conflict' USING ERRCODE = 'P0001';
    END IF;
  END LOOP;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_responses) LOOP
    SELECT * INTO v_existing
    FROM responses
    WHERE attempt_id = p_attempt_id
      AND question_version_id = (v_item->>'questionVersionId')::uuid
      AND sequence = (v_item->>'sequence')::integer;
    IF NOT FOUND THEN
      INSERT INTO responses(
        id, workspace_id, attempt_id, question_version_id, sequence, response,
        normalized_response, correctness, score, max_score, duration_ms, hints_used
      ) VALUES (
        (v_item->>'id')::uuid, p_workspace_id, p_attempt_id,
        (v_item->>'questionVersionId')::uuid, (v_item->>'sequence')::integer,
        v_item->'response', v_item->'normalizedResponse', (v_item->>'correctness')::response_correctness,
        (v_item->>'score')::numeric, (v_item->>'maxScore')::numeric, (v_item->>'durationMs')::integer, (v_item->>'hintsUsed')::integer
      ) RETURNING * INTO v_existing;
      v_created := true;
    END IF;
    v_output := v_output || jsonb_build_array(jsonb_build_object(
      'id', v_existing.id,
      'questionVersionId', v_existing.question_version_id,
      'sequence', v_existing.sequence,
      'response', v_existing.response,
      'normalizedResponse', v_existing.normalized_response,
      'correctness', v_existing.correctness,
      'score', v_existing.score,
      'maxScore', v_existing.max_score
    ));
  END LOOP;
  RETURN jsonb_build_object('status', CASE WHEN v_created THEN 'created' ELSE 'replayed' END, 'responses', v_output);
END;
$$;
REVOKE ALL ON FUNCTION write_attempt_responses_v1(uuid, uuid, jsonb) FROM PUBLIC;

-- Lock order: Workspace SHARE, learner/workspace advisory lock, Attempt row.
CREATE OR REPLACE FUNCTION prepare_attempt_completion_v1(p_attempt_id uuid, p_workspace_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_status text;
BEGIN
  IF app_current_learner_id() IS NULL
    OR app_current_workspace_id() IS DISTINCT FROM p_workspace_id THEN
    RAISE EXCEPTION 'invalid_attempt_completion_context' USING ERRCODE = 'P0001';
  END IF;
  IF NOT lock_active_learning_workspace_v1(p_workspace_id) THEN
    RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0001';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'mastery:' || p_workspace_id::text || ':' || app_current_learner_id()::text, 0));
  SELECT status::text INTO v_status FROM attempts
    WHERE id=p_attempt_id AND workspace_id=p_workspace_id
      AND learner_id=app_current_learner_id()
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0001';
  END IF;
  RETURN v_status;
END;
$$;
REVOKE ALL ON FUNCTION prepare_attempt_completion_v1(uuid,uuid) FROM PUBLIC;
