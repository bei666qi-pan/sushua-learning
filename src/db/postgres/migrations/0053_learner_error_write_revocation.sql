CREATE OR REPLACE FUNCTION record_learner_error_v1(
  p_id uuid, p_response_id uuid, p_workspace_id uuid, p_error_type text, p_note text
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_correctness response_correctness;
  v_existing error_events%ROWTYPE;
  v_inserted uuid;
BEGIN
  IF app_current_learner_id() IS NULL OR app_current_workspace_id() IS DISTINCT FROM p_workspace_id THEN
    RAISE EXCEPTION 'invalid_learner_error_context' USING ERRCODE='P0001';
  END IF;
  IF p_id IS NULL OR substring(p_id::text FROM 15 FOR 1)<>'7'
    OR p_error_type IS NULL OR length(p_error_type) NOT BETWEEN 1 AND 100 OR length(btrim(p_error_type))=0
    OR p_note IS NULL OR length(p_note)>2000 THEN
    RAISE EXCEPTION 'invalid_learner_error' USING ERRCODE='P0001';
  END IF;
  -- A concurrent soft delete must wait for an already authorized write to finish.
  PERFORM 1 FROM workspaces WHERE id=p_workspace_id AND deleted_at IS NULL FOR SHARE;
  IF NOT FOUND OR NOT app_learning_workspace_active(p_workspace_id) THEN
    RAISE EXCEPTION 'error_response_not_found' USING ERRCODE='P0001';
  END IF;
  SELECT r.correctness INTO v_correctness FROM responses r
    JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id
    WHERE r.id=p_response_id AND r.workspace_id=p_workspace_id AND a.learner_id=app_current_learner_id();
  IF NOT FOUND THEN RAISE EXCEPTION 'error_response_not_found' USING ERRCODE='P0001'; END IF;
  IF v_correctness NOT IN ('incorrect','partial') THEN
    RAISE EXCEPTION 'response_has_no_error' USING ERRCODE='P0001';
  END IF;
  INSERT INTO error_events(id,workspace_id,response_id,error_type,source,details)
    VALUES(p_id,p_workspace_id,p_response_id,p_error_type,'learner',jsonb_build_object('note',p_note))
    ON CONFLICT(id) DO NOTHING RETURNING id INTO v_inserted;
  IF v_inserted IS NOT NULL THEN
    RETURN jsonb_build_object('id',p_id,'status','created');
  END IF;
  SELECT * INTO v_existing FROM error_events WHERE id=p_id;
  IF NOT FOUND OR v_existing.workspace_id IS DISTINCT FROM p_workspace_id
    OR v_existing.response_id IS DISTINCT FROM p_response_id OR v_existing.source<>'learner'
    OR v_existing.concept_id IS NOT NULL OR v_existing.confidence IS NOT NULL
    OR v_existing.error_type IS DISTINCT FROM p_error_type
    OR v_existing.details IS DISTINCT FROM jsonb_build_object('note',p_note) THEN
    RAISE EXCEPTION 'error_event_idempotency_conflict' USING ERRCODE='P0001';
  END IF;
  RETURN jsonb_build_object('id',p_id,'status','replayed');
END;
$$;
REVOKE ALL ON FUNCTION record_learner_error_v1(uuid,uuid,uuid,text,text) FROM PUBLIC;
