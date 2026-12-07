CREATE TABLE flashcard_generation_publications (
 job_id uuid PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
 workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
 generation_id uuid NOT NULL REFERENCES ai_generations(id) ON DELETE CASCADE,
 request_hash text NOT NULL,
 result jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX flashcard_generation_publications_workspace ON flashcard_generation_publications(workspace_id);
CREATE INDEX flashcard_generation_publications_generation ON flashcard_generation_publications(generation_id);
ALTER TABLE flashcard_generation_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE flashcard_generation_publications FORCE ROW LEVEL SECURITY;

-- Worker-only atomic publication. A retry must reuse its persisted generation
-- receipt; changed output is never silently substituted for already saved cards.
CREATE FUNCTION publish_generated_cards_v1(p_job uuid,p_attempt integer,p_generation uuid,p_deck uuid,p_cards jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j jobs%ROWTYPE; prior flashcard_generation_publications%ROWTYPE; item jsonb; refs uuid[];
 h text; result jsonb; saved jsonb:='[]'::jsonb;
BEGIN
 SELECT * INTO j FROM jobs WHERE id=p_job FOR UPDATE;
 IF NOT FOUND OR j.type<>'flashcards.generate' OR j.state<>'running' OR j.attempt IS DISTINCT FROM p_attempt
 OR j.timeout_at IS NULL OR j.timeout_at<=clock_timestamp()
 THEN RAISE EXCEPTION 'flashcard_job_lease_lost'; END IF;
 IF j.resource_id IS DISTINCT FROM p_deck THEN RAISE EXCEPTION 'card_generation_unavailable'; END IF;
 IF p_cards IS NULL OR jsonb_typeof(p_cards)<>'array' OR jsonb_array_length(p_cards)>50
 THEN RAISE EXCEPTION 'invalid_card_batch'; END IF;
 h:=encode(sha256(convert_to(jsonb_build_array(p_generation,p_deck,p_cards)::text,'UTF8')),'hex');
 SELECT * INTO prior FROM flashcard_generation_publications WHERE job_id=p_job;
 IF FOUND THEN
  IF prior.request_hash<>h THEN RAISE EXCEPTION 'flashcard_publication_conflict'; END IF;
  RETURN prior.result;
 END IF;
 PERFORM 1 FROM ai_generations g JOIN workspaces ws ON ws.id=g.workspace_id
 JOIN flashcard_decks d ON d.workspace_id=g.workspace_id AND d.id=p_deck
 WHERE g.id=p_generation AND g.job_id=p_job AND g.workspace_id=j.workspace_id
 AND g.task_type='flashcards.generate' AND g.status='succeeded' AND g.schema_valid IS TRUE
 AND ws.deleted_at IS NULL AND d.deleted_at IS NULL FOR SHARE OF g,ws,d;
 IF NOT FOUND THEN RAISE EXCEPTION 'card_generation_unavailable'; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(p_cards) LOOP
  IF jsonb_typeof(item)<>'object' OR jsonb_typeof(item->'source_ids') IS DISTINCT FROM 'array'
   OR jsonb_typeof(item->'front') IS DISTINCT FROM 'string' OR jsonb_typeof(item->'back') IS DISTINCT FROM 'string'
   OR length(btrim(item->>'front')) NOT BETWEEN 1 AND 20000 OR length(btrim(item->>'back')) NOT BETWEEN 1 AND 20000
  THEN RAISE EXCEPTION 'invalid_card_batch'; END IF;
  SELECT array_agg(value::uuid) INTO refs FROM jsonb_array_elements_text(item->'source_ids');
  PERFORM store_generated_card_draft_v1((item->>'card_id')::uuid,(item->>'version_id')::uuid,p_deck,p_generation,item->>'front',item->>'back',refs);
  saved:=saved||jsonb_build_array(jsonb_build_object('cardId',item->>'card_id','versionId',item->>'version_id'));
 END LOOP;
 result:=jsonb_build_object('generationId',p_generation,'cards',saved);
 INSERT INTO flashcard_generation_publications(job_id,workspace_id,generation_id,request_hash,result)
 VALUES(p_job,j.workspace_id,p_generation,h,result);
 RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION publish_generated_cards_v1(uuid,integer,uuid,uuid,jsonb) FROM PUBLIC;
