CREATE TABLE flashcard_creation_requests (
  workspace_id uuid NOT NULL,
  learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  client_key text NOT NULL CHECK(length(client_key) BETWEEN 1 AND 200 AND btrim(client_key)=client_key),
  request_hash text NOT NULL CHECK(request_hash ~ '^[a-f0-9]{64}$'),
  flashcard_id uuid NOT NULL, flashcard_version_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,learner_id,client_key),
  FOREIGN KEY(workspace_id,flashcard_id,flashcard_version_id) REFERENCES flashcard_versions(workspace_id,flashcard_id,id) ON DELETE CASCADE
);
CREATE INDEX flashcard_creation_requests_learner ON flashcard_creation_requests(learner_id);
CREATE INDEX flashcard_creation_requests_version ON flashcard_creation_requests(workspace_id,flashcard_id,flashcard_version_id);
ALTER TABLE flashcard_creation_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE flashcard_creation_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY flashcard_creation_requests_private ON flashcard_creation_requests FOR SELECT USING(
  workspace_id=app_current_workspace_id() AND learner_id=app_current_learner_id() AND app_learning_workspace_active(workspace_id));
CREATE TRIGGER flashcard_creation_requests_immutable BEFORE UPDATE ON flashcard_creation_requests
  FOR EACH ROW EXECUTE FUNCTION reject_flashcard_history_update();

CREATE FUNCTION create_manual_flashcard_v1(p_card uuid,p_version uuid,p_deck uuid,p_front text,p_back text,p_key text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  w uuid:=app_current_workspace_id(); actor uuid:=app_current_learner_id();
  prior flashcard_creation_requests%ROWTYPE; c flashcards%ROWTYPE; v flashcard_versions%ROWTYPE;
  hash text; result_status text:='created';
BEGIN
  IF w IS NULL OR actor IS NULL OR p_card IS NULL OR p_version IS NULL OR p_deck IS NULL
    OR substring(p_card::text FROM 15 FOR 1)<>'7' OR substring(p_version::text FROM 15 FOR 1)<>'7'
    OR p_front IS NULL OR p_back IS NULL OR length(btrim(p_front)) NOT BETWEEN 1 AND 20000 OR length(btrim(p_back)) NOT BETWEEN 1 AND 20000
    OR btrim(p_front)<>p_front OR btrim(p_back)<>p_back
    OR translate(p_front,E'\n\r\t','') ~ '[[:cntrl:]]' OR translate(p_back,E'\n\r\t','') ~ '[[:cntrl:]]'
    OR p_key IS NULL OR length(p_key) NOT BETWEEN 1 AND 200 OR btrim(p_key)<>p_key THEN RAISE EXCEPTION 'invalid_flashcard_request'; END IF;
  PERFORM 1 FROM workspaces ws JOIN workspace_members m ON m.workspace_id=ws.id
    JOIN flashcard_decks d ON d.workspace_id=ws.id AND d.id=p_deck
    WHERE ws.id=w AND ws.deleted_at IS NULL AND d.deleted_at IS NULL AND m.learner_id=actor AND m.role IN ('owner','editor') FOR SHARE OF ws,m,d;
  IF NOT FOUND THEN RAISE EXCEPTION 'flashcard_not_found'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('card-create:'||w::text||':'||actor::text||':'||p_key,0));
  hash:=encode(sha256(convert_to(jsonb_build_array(p_deck,p_front,p_back)::text,'UTF8')),'hex');
  SELECT * INTO prior FROM flashcard_creation_requests WHERE workspace_id=w AND learner_id=actor AND client_key=p_key;
  IF FOUND THEN
    IF prior.request_hash<>hash THEN RAISE EXCEPTION 'flashcard_idempotency_conflict'; END IF;
    SELECT * INTO c FROM flashcards WHERE workspace_id=w AND id=prior.flashcard_id AND deleted_at IS NULL FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'flashcard_not_found'; END IF;
    SELECT * INTO v FROM flashcard_versions WHERE workspace_id=w AND id=prior.flashcard_version_id;
    result_status:='replayed';
  ELSE
    INSERT INTO flashcards(id,workspace_id,deck_id,type,origin) VALUES(p_card,w,p_deck,'basic','user');
    INSERT INTO flashcard_versions(id,workspace_id,flashcard_id,version,front,back) VALUES(p_version,w,p_card,1,p_front,p_back) RETURNING * INTO v;
    UPDATE flashcards SET current_version_id=p_version,status='ready' WHERE workspace_id=w AND id=p_card RETURNING * INTO c;
    INSERT INTO flashcard_creation_requests(workspace_id,learner_id,client_key,request_hash,flashcard_id,flashcard_version_id)
      VALUES(w,actor,p_key,hash,p_card,p_version);
  END IF;
  RETURN jsonb_build_object('status',result_status,'card',jsonb_build_object('id',c.id,'workspaceId',w,'deckId',c.deck_id,
    'versionId',v.id,'version',v.version,'type','basic','origin','user','status','ready','front',v.front,'back',v.back,'createdAt',v.created_at));
END;
$$;
REVOKE ALL ON FUNCTION create_manual_flashcard_v1(uuid,uuid,uuid,text,text,text) FROM PUBLIC;
