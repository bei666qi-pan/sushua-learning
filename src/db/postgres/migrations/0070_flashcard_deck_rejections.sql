-- Persist terminal title conflicts so delayed retries cannot later create a deck.
CREATE TABLE flashcard_deck_rejections (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  client_key text NOT NULL CHECK(length(client_key) BETWEEN 1 AND 200 AND btrim(client_key)=client_key),
  request_hash text NOT NULL CHECK(request_hash ~ '^[a-f0-9]{64}$'),
  reason text NOT NULL CHECK(reason='title_conflict'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,learner_id,client_key)
);
CREATE INDEX flashcard_deck_rejections_learner ON flashcard_deck_rejections(learner_id);
ALTER TABLE flashcard_deck_rejections ENABLE ROW LEVEL SECURITY;
ALTER TABLE flashcard_deck_rejections FORCE ROW LEVEL SECURITY;
CREATE POLICY flashcard_deck_rejections_private ON flashcard_deck_rejections FOR SELECT USING(
  workspace_id=app_current_workspace_id() AND learner_id=app_current_learner_id()
  AND app_learning_workspace_active(workspace_id));
CREATE TRIGGER flashcard_deck_rejections_immutable BEFORE UPDATE ON flashcard_deck_rejections
  FOR EACH ROW EXECUTE FUNCTION reject_flashcard_history_update();

CREATE OR REPLACE FUNCTION create_flashcard_deck_v1(p_id uuid,p_title text,p_key text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  w uuid:=app_current_workspace_id(); actor uuid:=app_current_learner_id();
  prior flashcard_deck_requests%ROWTYPE; rejected flashcard_deck_rejections%ROWTYPE;
  deck flashcard_decks%ROWTYPE; hash text; snapshot jsonb; violated text;
BEGIN
  IF w IS NULL OR actor IS NULL OR p_id IS NULL OR substring(p_id::text FROM 15 FOR 1)<>'7'
    OR p_title IS NULL OR length(p_title) NOT BETWEEN 1 AND 200 OR btrim(p_title)<>p_title OR p_title ~ '[[:cntrl:]]'
    OR p_key IS NULL OR length(p_key) NOT BETWEEN 1 AND 200 OR btrim(p_key)<>p_key THEN RAISE EXCEPTION 'invalid_flashcard_deck_request'; END IF;
  PERFORM 1 FROM workspaces ws JOIN workspace_members m ON m.workspace_id=ws.id
    WHERE ws.id=w AND ws.deleted_at IS NULL AND m.learner_id=actor AND m.role IN ('owner','editor') FOR SHARE OF ws,m;
  IF NOT FOUND THEN RAISE EXCEPTION 'flashcard_deck_not_found'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('deck-create:'||w::text||':'||actor::text||':'||p_key,0));
  hash:=encode(sha256(convert_to(p_title,'UTF8')),'hex');
  SELECT * INTO rejected FROM flashcard_deck_rejections WHERE workspace_id=w AND learner_id=actor AND client_key=p_key;
  IF FOUND THEN
    IF rejected.request_hash<>hash THEN RAISE EXCEPTION 'flashcard_deck_idempotency_conflict'; END IF;
    RETURN jsonb_build_object('status','rejected','reason','title_conflict');
  END IF;
  SELECT * INTO prior FROM flashcard_deck_requests WHERE workspace_id=w AND learner_id=actor AND client_key=p_key;
  IF FOUND THEN
    IF prior.request_hash<>hash THEN RAISE EXCEPTION 'flashcard_deck_idempotency_conflict'; END IF;
    PERFORM 1 FROM flashcard_decks WHERE id=prior.deck_id AND workspace_id=w AND deleted_at IS NULL FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'flashcard_deck_not_found'; END IF;
    RETURN jsonb_build_object('status','replayed','deck',prior.result);
  END IF;
  BEGIN
    INSERT INTO flashcard_decks(id,workspace_id,title) VALUES(p_id,w,p_title) RETURNING * INTO deck;
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS violated=CONSTRAINT_NAME;
    IF violated='flashcard_decks_title_active' THEN
      INSERT INTO flashcard_deck_rejections(workspace_id,learner_id,client_key,request_hash,reason)
        VALUES(w,actor,p_key,hash,'title_conflict');
      -- The caller must commit this result before translating it to an HTTP error.
      RETURN jsonb_build_object('status','rejected','reason','title_conflict');
    END IF;
    RAISE;
  END;
  snapshot:=jsonb_build_object('id',deck.id,'workspaceId',w,'title',deck.title,'createdAt',deck.created_at);
  INSERT INTO flashcard_deck_requests(workspace_id,learner_id,client_key,request_hash,deck_id,result)
    VALUES(w,actor,p_key,hash,deck.id,snapshot);
  RETURN jsonb_build_object('status','created','deck',snapshot);
END;
$$;
REVOKE ALL ON FUNCTION create_flashcard_deck_v1(uuid,text,text) FROM PUBLIC;
