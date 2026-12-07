-- Compute repeat weight from authorized persisted responses, never from client claims.
CREATE FUNCTION mastery_response_novelty_v1(p_response_id uuid)
RETURNS double precision
LANGUAGE sql STABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM responses previous
    JOIN attempts pa ON pa.workspace_id=previous.workspace_id AND pa.id=previous.attempt_id
    JOIN question_versions pv ON pv.workspace_id=previous.workspace_id AND pv.id=previous.question_version_id
    WHERE previous.workspace_id=target.workspace_id AND pa.learner_id=ta.learner_id
      AND pv.question_id=tv.question_id AND previous.id<>target.id
      AND previous.correctness<>'ungraded'
      AND previous.answered_at > target.answered_at - interval '10 minutes'
      AND previous.answered_at <= target.answered_at
      AND (pa.status='completed' OR pa.id=ta.id)
      AND (pa.id<>ta.id OR previous.sequence<target.sequence
        OR (previous.sequence=target.sequence AND previous.id<target.id))
  ) THEN 0.5 ELSE 1.0 END
  FROM responses target
  JOIN attempts ta ON ta.workspace_id=target.workspace_id AND ta.id=target.attempt_id
  JOIN question_versions tv ON tv.workspace_id=target.workspace_id AND tv.id=target.question_version_id
  WHERE target.id=p_response_id AND target.workspace_id=app_current_workspace_id()
    AND ta.learner_id=app_current_learner_id();
$$;
REVOKE ALL ON FUNCTION mastery_response_novelty_v1(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION complete_attempt_v1(
  p_attempt_id uuid,
  p_workspace_id uuid,
  p_completed_at timestamptz,
  p_updates jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_attempt attempts%ROWTYPE;
  v_item jsonb;
  v_expected_count integer;
  v_keys text[] := ARRAY[]::text[];
  v_key text;
  v_state mastery_states%ROWTYPE;
  v_replay jsonb;
BEGIN
  IF app_current_learner_id() IS NULL
    OR app_current_workspace_id() IS DISTINCT FROM p_workspace_id THEN
    RAISE EXCEPTION 'invalid_attempt_completion_context' USING ERRCODE = 'P0001';
  END IF;
  IF p_completed_at IS NULL
    OR p_updates IS NULL
    OR jsonb_typeof(p_updates) <> 'array'
    OR jsonb_array_length(p_updates) > 1000 THEN
    RAISE EXCEPTION 'invalid_attempt_completion' USING ERRCODE = 'P0001';
  END IF;

  PERFORM prepare_attempt_completion_v1(p_attempt_id, p_workspace_id);

  SELECT * INTO v_attempt
  FROM attempts
  WHERE id = p_attempt_id
    AND workspace_id = p_workspace_id
    AND learner_id = app_current_learner_id()
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'P0001';
  END IF;
  IF v_attempt.status = 'completed' THEN
    RETURN jsonb_build_object('status', 'replayed', 'attemptId', v_attempt.id, 'masteryUpdates', 0);
  END IF;
  IF v_attempt.status <> 'active' OR p_completed_at < v_attempt.started_at OR p_completed_at > now() + interval '5 minutes' THEN
    RAISE EXCEPTION 'attempt_not_completable' USING ERRCODE = 'P0001';
  END IF;

  SELECT count(*) INTO v_expected_count
  FROM responses r
  JOIN question_concepts qc
    ON qc.workspace_id = r.workspace_id
   AND qc.question_version_id = r.question_version_id
  WHERE r.workspace_id = p_workspace_id
    AND r.attempt_id = p_attempt_id
    AND r.correctness <> 'ungraded';
  IF NOT EXISTS (SELECT 1 FROM responses WHERE attempt_id=p_attempt_id AND workspace_id=p_workspace_id) THEN
    RAISE EXCEPTION 'attempt_has_no_responses' USING ERRCODE = 'P0001';
  END IF;
  IF jsonb_array_length(p_updates) <> v_expected_count THEN
    RAISE EXCEPTION 'invalid_attempt_mastery_updates' USING ERRCODE = 'P0001';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_updates) LOOP
    IF jsonb_typeof(v_item) <> 'object'
      OR v_item - ARRAY['id','responseId','conceptId','beforeProbability','beforeEvidenceCount','afterProbability','evidenceWeight','algorithmVersion'] <> '{}'::jsonb
      OR NOT (v_item ?& ARRAY['id','responseId','conceptId','beforeProbability','beforeEvidenceCount','afterProbability','evidenceWeight','algorithmVersion'])
      OR substring(v_item->>'id' FROM 15 FOR 1) <> '7'
      OR substring(v_item->>'responseId' FROM 15 FOR 1) <> '7'
      OR substring(v_item->>'conceptId' FROM 15 FOR 1) <> '7'
      OR jsonb_typeof(v_item->'beforeProbability') <> 'number'
      OR jsonb_typeof(v_item->'beforeEvidenceCount') <> 'number'
      OR (v_item->>'beforeEvidenceCount')::numeric < 0
      OR (v_item->>'beforeEvidenceCount')::numeric <> trunc((v_item->>'beforeEvidenceCount')::numeric)
      OR jsonb_typeof(v_item->'afterProbability') <> 'number'
      OR jsonb_typeof(v_item->'evidenceWeight') <> 'number'
      OR (v_item->>'beforeProbability')::double precision NOT BETWEEN 0 AND 1
      OR (v_item->>'afterProbability')::double precision NOT BETWEEN 0 AND 1
      OR (v_item->>'evidenceWeight')::double precision <= 0
      OR v_item->>'algorithmVersion' <> 'mastery-v1' THEN
      RAISE EXCEPTION 'invalid_attempt_mastery_updates' USING ERRCODE = 'P0001';
    END IF;
    v_key := (v_item->>'responseId') || ':' || (v_item->>'conceptId');
    IF v_key = ANY(v_keys) THEN
      RAISE EXCEPTION 'duplicate_attempt_mastery_update' USING ERRCODE = 'P0001';
    END IF;
    v_keys := array_append(v_keys, v_key);
    IF NOT EXISTS (
      SELECT 1
      FROM responses r
      JOIN question_concepts qc
        ON qc.workspace_id = r.workspace_id
       AND qc.question_version_id = r.question_version_id
      WHERE r.id = (v_item->>'responseId')::uuid
        AND r.workspace_id = p_workspace_id
        AND r.attempt_id = p_attempt_id
        AND r.correctness <> 'ungraded'
        AND qc.concept_id = (v_item->>'conceptId')::uuid
    ) THEN
      RAISE EXCEPTION 'invalid_attempt_mastery_updates' USING ERRCODE = 'P0001';
    END IF;
  END LOOP;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_updates) LOOP
    SELECT * INTO v_state FROM mastery_states
      WHERE workspace_id=p_workspace_id AND learner_id=app_current_learner_id()
        AND concept_id=(v_item->>'conceptId')::uuid
      FOR UPDATE;
    IF (v_item->>'beforeEvidenceCount')::numeric IS DISTINCT FROM COALESCE(v_state.evidence_count, 0)
      OR (v_item->>'beforeProbability')::double precision IS DISTINCT FROM COALESCE(v_state.probability, 0.35::double precision) THEN
      RAISE EXCEPTION 'stale_attempt_mastery_state' USING ERRCODE = 'P0001';
    END IF;
    SELECT jsonb_build_object(
      'schemaVersion', 1, 'algorithmRevision', 'mastery-v2-repeat-10m',
      'before', jsonb_build_object(
        'probability', COALESCE(v_state.probability, 0.35::double precision),
        'evidenceCount', COALESCE(v_state.evidence_count, 0),
        'lastEvidenceAt', v_state.last_evidence_at),
      'evidence', jsonb_build_object(
        'correct', r.correctness='correct', 'hintsUsed', r.hints_used,
        'difficulty', qv.difficulty, 'durationMs', r.duration_ms,
        'novelty', mastery_response_novelty_v1(r.id), 'conceptWeight', qc.weight, 'at', p_completed_at),
      'after', jsonb_build_object(
        'probability', (v_item->>'afterProbability')::double precision,
        'evidenceCount', COALESCE(v_state.evidence_count, 0) + 1,
        'lastEvidenceAt', p_completed_at)
    ) INTO v_replay
    FROM responses r
    JOIN question_versions qv ON qv.workspace_id=r.workspace_id AND qv.id=r.question_version_id
    JOIN question_concepts qc ON qc.workspace_id=r.workspace_id AND qc.question_version_id=r.question_version_id
    WHERE r.workspace_id=p_workspace_id AND r.id=(v_item->>'responseId')::uuid
      AND qc.concept_id=(v_item->>'conceptId')::uuid;
    INSERT INTO mastery_events(
      id, workspace_id, learner_id, concept_id, response_id,
      before_probability, after_probability, evidence_weight, algorithm_version, occurred_at, replay_payload
    ) VALUES (
      (v_item->>'id')::uuid, p_workspace_id, app_current_learner_id(),
      (v_item->>'conceptId')::uuid, (v_item->>'responseId')::uuid,
      (v_item->>'beforeProbability')::double precision, (v_item->>'afterProbability')::double precision,
      (v_item->>'evidenceWeight')::double precision, v_item->>'algorithmVersion', p_completed_at, v_replay
    );
    INSERT INTO mastery_states(
      workspace_id, learner_id, concept_id, probability, evidence_count, last_evidence_at, algorithm_version
    ) VALUES (
      p_workspace_id, app_current_learner_id(), (v_item->>'conceptId')::uuid,
      (v_item->>'afterProbability')::double precision, 1, p_completed_at, v_item->>'algorithmVersion'
    ) ON CONFLICT (learner_id, concept_id) DO UPDATE
      SET probability = EXCLUDED.probability,
          evidence_count = mastery_states.evidence_count + 1,
          last_evidence_at = EXCLUDED.last_evidence_at,
          algorithm_version = EXCLUDED.algorithm_version;
  END LOOP;

  UPDATE attempts
  SET status = 'completed', completed_at = p_completed_at
  WHERE id = p_attempt_id
    AND workspace_id = p_workspace_id;
  RETURN jsonb_build_object('status', 'completed', 'attemptId', p_attempt_id, 'masteryUpdates', v_expected_count);
END;
$$;
REVOKE ALL ON FUNCTION complete_attempt_v1(uuid, uuid, timestamptz, jsonb) FROM PUBLIC;
