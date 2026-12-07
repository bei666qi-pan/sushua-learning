CREATE TABLE question_confirmations (
  workspace_id uuid NOT NULL,
  question_id uuid NOT NULL,
  question_version_id uuid NOT NULL,
  learner_id uuid NOT NULL REFERENCES learners(id),
  idempotency_key text NOT NULL,
  confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,question_id,learner_id,idempotency_key),
  FOREIGN KEY(workspace_id,question_id) REFERENCES questions(workspace_id,id),
  FOREIGN KEY(workspace_id,question_version_id) REFERENCES question_versions(workspace_id,id)
);
ALTER TABLE question_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE question_confirmations FORCE ROW LEVEL SECURITY;

CREATE FUNCTION confirm_question_v1(p_question uuid,p_version uuid,p_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE w uuid:=app_current_workspace_id(); actor uuid:=app_current_learner_id();
  q questions%ROWTYPE; s question_sources%ROWTYPE; old_version uuid;
BEGIN
  IF p_key IS NULL OR length(btrim(p_key)) NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'invalid_confirmation_key'; END IF;
  -- Lock the access revocation boundary before the question, matching content deletion.
  PERFORM 1 FROM workspaces ws JOIN workspace_members m ON m.workspace_id=ws.id
    WHERE ws.id=w AND ws.deleted_at IS NULL AND m.learner_id=actor AND m.role IN ('owner','editor') FOR SHARE OF ws,m;
  IF NOT FOUND THEN RAISE EXCEPTION 'question_not_found'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(w::text||':'||p_question::text,0));
  SELECT * INTO q FROM questions WHERE workspace_id=w AND id=p_question AND status<>'archived' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'question_not_found'; END IF;
  IF p_version IS NULL OR q.current_version_id IS DISTINCT FROM p_version THEN RAISE EXCEPTION 'question_version_conflict'; END IF;
  SELECT question_version_id INTO old_version FROM question_confirmations
    WHERE workspace_id=w AND question_id=p_question AND learner_id=actor AND idempotency_key=p_key;
  IF FOUND AND old_version<>p_version THEN RAISE EXCEPTION 'confirmation_idempotency_conflict'; END IF;
  IF q.origin IN ('ai','variant') AND (
    NOT EXISTS(SELECT 1 FROM question_sources WHERE workspace_id=w AND question_version_id=p_version AND relation='supports_stem')
    OR NOT EXISTS(SELECT 1 FROM question_sources WHERE workspace_id=w AND question_version_id=p_version AND relation='supports_answer')) THEN
    RAISE EXCEPTION 'question_source_invalid';
  END IF;
  FOR s IN SELECT * FROM question_sources WHERE workspace_id=w AND question_version_id=p_version LOOP
    PERFORM 1 FROM blocks b JOIN document_versions dv ON dv.workspace_id=b.workspace_id AND dv.id=b.document_version_id
      JOIN documents d ON d.workspace_id=dv.workspace_id AND d.id=dv.document_id
      WHERE b.workspace_id=w AND b.id=s.block_id AND b.page_id=s.page_id AND dv.id=s.document_version_id
        AND b.deleted_at IS NULL AND d.deleted_at IS NULL AND dv.status='ready' AND b.source_hash=s.source_hash
        AND strpos(coalesce(nullif(b.text,''),b.markdown,''),s.source_quote)>0
        AND (s.bbox->>0)::numeric >= (b.bbox->>0)::numeric AND (s.bbox->>1)::numeric >= (b.bbox->>1)::numeric
        AND (s.bbox->>0)::numeric+(s.bbox->>2)::numeric <= (b.bbox->>0)::numeric+(b.bbox->>2)::numeric
        AND (s.bbox->>1)::numeric+(s.bbox->>3)::numeric <= (b.bbox->>1)::numeric+(b.bbox->>3)::numeric
      FOR SHARE OF b,dv,d;
    IF NOT FOUND THEN RAISE EXCEPTION 'question_source_invalid'; END IF;
  END LOOP;
  INSERT INTO question_confirmations(workspace_id,question_id,question_version_id,learner_id,idempotency_key)
    VALUES(w,p_question,p_version,actor,p_key) ON CONFLICT DO NOTHING;
  UPDATE questions SET status='ready' WHERE workspace_id=w AND id=p_question;
  RETURN jsonb_build_object('questionId',p_question,'questionVersionId',p_version,'status','ready');
END;
$$;
REVOKE ALL ON FUNCTION confirm_question_v1(uuid,uuid,text) FROM PUBLIC;
