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
