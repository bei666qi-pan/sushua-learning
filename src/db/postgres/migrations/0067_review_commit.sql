ALTER TABLE review_logs ADD COLUMN request_hash text CHECK(request_hash ~ '^[a-f0-9]{64}$');
ALTER TABLE review_logs ADD COLUMN revision integer CHECK(revision>0);
CREATE UNIQUE INDEX review_logs_revision ON review_logs(learner_id,flashcard_id,revision) WHERE revision IS NOT NULL;

CREATE FUNCTION commit_review_v1(p_log_id uuid,p_card_id uuid,p_version_id uuid,p_client_key text,p_request_hash text,p_base_revision integer,p_evidence jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  v_workspace uuid:=app_current_workspace_id(); v_learner uuid:=app_current_learner_id();
  v_card flashcards%ROWTYPE; v_state review_states%ROWTYPE; v_log review_logs%ROWTYPE;
  v_before jsonb; v_after jsonb; v_time timestamptz; v_rating integer;
BEGIN
  IF v_learner IS NULL OR v_workspace IS NULL OR p_base_revision IS NULL OR p_base_revision<0
    OR p_client_key IS NULL OR length(p_client_key) NOT BETWEEN 1 AND 200 OR btrim(p_client_key)<>p_client_key
    OR p_request_hash IS NULL OR p_request_hash !~ '^[a-f0-9]{64}$'
    OR p_log_id IS NULL OR substring(p_log_id::text FROM 15 FOR 1)<>'7' THEN RAISE EXCEPTION 'invalid_review_request'; END IF;
  -- Lock revocation targets until both facts have been saved.
  SELECT c.* INTO v_card FROM flashcards c
    JOIN flashcard_decks d ON d.id=c.deck_id AND d.workspace_id=c.workspace_id
    JOIN workspaces w ON w.id=c.workspace_id
    JOIN workspace_members m ON m.workspace_id=w.id AND m.learner_id=v_learner
    WHERE c.id=p_card_id AND c.workspace_id=v_workspace AND c.deleted_at IS NULL AND d.deleted_at IS NULL AND w.deleted_at IS NULL
    FOR SHARE OF c,d,w,m;
  IF NOT FOUND THEN RAISE EXCEPTION 'review_card_not_found'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('review-key:'||v_learner::text||':'||p_client_key,0));
  SELECT * INTO v_log FROM review_logs WHERE learner_id=v_learner AND client_key=p_client_key;
  IF FOUND THEN
    IF v_log.workspace_id<>v_workspace OR v_log.flashcard_id<>p_card_id OR v_log.request_hash IS DISTINCT FROM p_request_hash THEN
      RAISE EXCEPTION 'review_idempotency_conflict'; END IF;
    RETURN jsonb_build_object('status','replayed','log',to_jsonb(v_log));
  END IF;
  IF v_card.status<>'ready' OR v_card.current_version_id IS DISTINCT FROM p_version_id THEN RAISE EXCEPTION 'review_card_version_conflict'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('review-card:'||v_learner::text||':'||p_card_id::text,0));
  SELECT * INTO v_state FROM review_states WHERE learner_id=v_learner AND flashcard_id=p_card_id FOR UPDATE;
  IF coalesce(v_state.revision,0)<>p_base_revision THEN RAISE EXCEPTION 'review_revision_conflict'; END IF;
  IF p_evidence IS NULL OR jsonb_typeof(p_evidence)<>'object' OR p_evidence->>'schemaVersion' IS DISTINCT FROM '1'
    OR p_evidence->>'fsrsVersion' IS DISTINCT FROM 'v5.4.2 using FSRS-6.0'
    OR jsonb_typeof(p_evidence->'parameters') IS DISTINCT FROM 'object'
    OR jsonb_typeof(p_evidence->'before') IS DISTINCT FROM 'object'
    OR jsonb_typeof(p_evidence->'after') IS DISTINCT FROM 'object'
    OR jsonb_typeof(p_evidence->'schedulerLog') IS DISTINCT FROM 'object'
    OR p_evidence->>'parametersHash' IS NULL OR p_evidence->>'parametersHash' !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'invalid_review_evidence'; END IF;
  v_time:=(p_evidence->>'reviewedAt')::timestamptz;
  IF v_time IS NULL OR v_time>clock_timestamp()+interval '5 minutes' OR v_time<v_card.created_at
    OR (v_state.last_review IS NOT NULL AND v_time<=v_state.last_review) THEN RAISE EXCEPTION 'invalid_review_time'; END IF;
  v_rating:=CASE p_evidence->>'rating' WHEN 'again' THEN 1 WHEN 'hard' THEN 2 WHEN 'good' THEN 3 WHEN 'easy' THEN 4 ELSE NULL END;
  IF v_rating IS NULL THEN RAISE EXCEPTION 'invalid_review_rating'; END IF;
  IF v_state.flashcard_id IS NULL THEN
    v_before:=jsonb_build_object('due',p_evidence->>'reviewedAt','stability',0,'difficulty',0,'elapsed_days',0,'scheduled_days',0,'learning_steps',0,'reps',0,'lapses',0,'state',0);
  ELSE
    IF v_state.fsrs_version IS DISTINCT FROM p_evidence->>'fsrsVersion' OR v_state.parameters_hash IS DISTINCT FROM p_evidence->>'parametersHash' THEN RAISE EXCEPTION 'review_scheduler_version_conflict'; END IF;
    v_before:=jsonb_build_object('due',to_char(v_state.due AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'stability',v_state.stability,'difficulty',v_state.difficulty,'elapsed_days',v_state.elapsed_days,'scheduled_days',v_state.scheduled_days,
      'learning_steps',v_state.learning_steps,'reps',v_state.reps,'lapses',v_state.lapses,'state',v_state.state);
    IF v_state.last_review IS NOT NULL THEN v_before:=v_before||jsonb_build_object('last_review',to_char(v_state.last_review AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')); END IF;
  END IF;
  IF p_evidence->'before' IS DISTINCT FROM v_before THEN RAISE EXCEPTION 'review_revision_conflict'; END IF;
  v_after:=p_evidence->'after';
  IF (v_after->>'reps')::integer IS DISTINCT FROM coalesce(v_state.reps,0)+1
    OR (v_after->>'last_review')::timestamptz IS DISTINCT FROM v_time
    OR (p_evidence->'schedulerLog'->>'rating')::integer IS DISTINCT FROM v_rating
    OR (p_evidence->'schedulerLog'->>'review')::timestamptz IS DISTINCT FROM v_time THEN RAISE EXCEPTION 'invalid_review_evidence'; END IF;
  INSERT INTO review_logs(id,workspace_id,learner_id,flashcard_id,flashcard_version_id,client_key,rating,reviewed_at,fsrs_version,parameters_hash,parameters,before_state,after_state,scheduler_log,request_hash,revision)
    VALUES(p_log_id,v_workspace,v_learner,p_card_id,p_version_id,p_client_key,v_rating,v_time,p_evidence->>'fsrsVersion',p_evidence->>'parametersHash',p_evidence->'parameters',v_before,v_after,p_evidence->'schedulerLog',p_request_hash,p_base_revision+1)
    RETURNING * INTO v_log;
  INSERT INTO review_states(workspace_id,learner_id,flashcard_id,revision,due,last_review,stability,difficulty,elapsed_days,scheduled_days,learning_steps,reps,lapses,state,fsrs_version,parameters_hash)
    VALUES(v_workspace,v_learner,p_card_id,p_base_revision+1,(v_after->>'due')::timestamptz,v_time,
      (v_after->>'stability')::double precision,(v_after->>'difficulty')::double precision,(v_after->>'elapsed_days')::integer,
      (v_after->>'scheduled_days')::integer,(v_after->>'learning_steps')::integer,(v_after->>'reps')::integer,(v_after->>'lapses')::integer,
      (v_after->>'state')::smallint,p_evidence->>'fsrsVersion',p_evidence->>'parametersHash')
    ON CONFLICT(learner_id,flashcard_id) DO UPDATE SET revision=EXCLUDED.revision,due=EXCLUDED.due,last_review=EXCLUDED.last_review,
      stability=EXCLUDED.stability,difficulty=EXCLUDED.difficulty,elapsed_days=EXCLUDED.elapsed_days,scheduled_days=EXCLUDED.scheduled_days,
      learning_steps=EXCLUDED.learning_steps,reps=EXCLUDED.reps,lapses=EXCLUDED.lapses,state=EXCLUDED.state,fsrs_version=EXCLUDED.fsrs_version,parameters_hash=EXCLUDED.parameters_hash;
  RETURN jsonb_build_object('status','created','log',to_jsonb(v_log));
END;
$$;
REVOKE ALL ON FUNCTION commit_review_v1(uuid,uuid,uuid,text,text,integer,jsonb) FROM PUBLIC;
