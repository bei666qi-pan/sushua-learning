CREATE TABLE flashcard_generation_requests (
 job_id uuid PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
 workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
 document_version_id uuid NOT NULL,
 deck_id uuid NOT NULL,
 requested_count integer NOT NULL CHECK(requested_count BETWEEN 1 AND 50),
 sources jsonb NOT NULL,
 consented_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(workspace_id,document_version_id) REFERENCES document_versions(workspace_id,id),
 FOREIGN KEY(workspace_id,deck_id) REFERENCES flashcard_decks(workspace_id,id)
);
CREATE INDEX flashcard_generation_requests_document ON flashcard_generation_requests(workspace_id,document_version_id);
CREATE INDEX flashcard_generation_requests_deck ON flashcard_generation_requests(workspace_id,deck_id);
ALTER TABLE flashcard_generation_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE flashcard_generation_requests FORCE ROW LEVEL SECURITY;

CREATE FUNCTION prepare_flashcard_generation_v1(p_job uuid,p_deck uuid,p_document uuid,p_count integer,p_consent boolean)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j jobs%ROWTYPE; prior flashcard_generation_requests%ROWTYPE; selected jsonb;
BEGIN
 IF p_consent IS DISTINCT FROM true THEN RAISE EXCEPTION 'ai_consent_required'; END IF;
 IF p_count IS NULL OR p_count NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'invalid_flashcard_request'; END IF;
 SELECT * INTO j FROM jobs WHERE id=p_job FOR UPDATE;
 IF NOT FOUND OR j.type<>'flashcards.generate' OR j.resource_id IS DISTINCT FROM p_deck
 OR j.workspace_id IS DISTINCT FROM app_current_workspace_id() OR j.learner_id IS DISTINCT FROM app_current_learner_id()
 OR j.state NOT IN ('queued','running') THEN RAISE EXCEPTION 'flashcard_job_unavailable'; END IF;
 PERFORM 1 FROM workspaces ws JOIN workspace_members m ON m.workspace_id=ws.id
 JOIN flashcard_decks d ON d.workspace_id=ws.id AND d.id=p_deck
 JOIN document_versions dv ON dv.workspace_id=ws.id AND dv.id=p_document
 JOIN documents doc ON doc.workspace_id=ws.id AND doc.id=dv.document_id
 WHERE ws.id=j.workspace_id AND ws.deleted_at IS NULL AND d.deleted_at IS NULL AND doc.deleted_at IS NULL
 AND dv.status='ready' AND m.learner_id=j.learner_id AND m.role IN ('owner','editor') FOR SHARE OF ws,m,d,dv,doc;
 IF NOT FOUND THEN RAISE EXCEPTION 'flashcard_sources_unavailable'; END IF;
 SELECT * INTO prior FROM flashcard_generation_requests WHERE job_id=p_job;
 IF FOUND THEN
  IF prior.deck_id<>p_deck OR prior.document_version_id<>p_document OR prior.requested_count<>p_count
  THEN RAISE EXCEPTION 'flashcard_request_conflict'; END IF;
  RETURN p_job;
 END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'text',text) ORDER BY page_number,reading_order,id),'[]'::jsonb)
 INTO selected FROM (
  SELECT b.id,b.text,p.page_number,b.reading_order,
   sum(length(b.text)) OVER(ORDER BY p.page_number,b.reading_order,b.id) AS characters
  FROM blocks b JOIN pages p ON p.id=b.page_id AND p.workspace_id=b.workspace_id
  WHERE b.workspace_id=j.workspace_id AND b.document_version_id=p_document AND b.deleted_at IS NULL AND length(btrim(b.text))>0
 ) bounded WHERE characters<=20000;
 IF jsonb_array_length(selected)=0 THEN RAISE EXCEPTION 'insufficient_grounding'; END IF;
 INSERT INTO flashcard_generation_requests(job_id,workspace_id,document_version_id,deck_id,requested_count,sources)
 VALUES(p_job,j.workspace_id,p_document,p_deck,p_count,selected);
 RETURN p_job;
END;
$$;
REVOKE ALL ON FUNCTION prepare_flashcard_generation_v1(uuid,uuid,uuid,integer,boolean) FROM PUBLIC;

CREATE FUNCTION load_flashcard_generation_v1(p_job uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 SELECT jsonb_build_object('jobId',j.id,'workspaceId',j.workspace_id,'learnerId',j.learner_id,
 'deckId',r.deck_id,'requestedCount',r.requested_count,'sources',r.sources) INTO result
 FROM jobs j JOIN flashcard_generation_requests r ON r.job_id=j.id AND r.workspace_id=j.workspace_id
 JOIN workspaces ws ON ws.id=j.workspace_id JOIN flashcard_decks d ON d.id=r.deck_id AND d.workspace_id=j.workspace_id
 WHERE j.id=p_job AND j.type='flashcards.generate' AND j.state='running' AND j.timeout_at>clock_timestamp()
 AND ws.deleted_at IS NULL AND d.deleted_at IS NULL;
 IF result IS NULL THEN RAISE EXCEPTION 'flashcard_job_unavailable'; END IF;
 RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION load_flashcard_generation_v1(uuid) FROM PUBLIC;
