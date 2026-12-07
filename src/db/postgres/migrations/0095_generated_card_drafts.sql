-- Trusted worker-only storage; drafts are not eligible for FSRS until confirmed.
CREATE FUNCTION store_generated_card_draft_v1(p_card uuid,p_version uuid,p_deck uuid,p_generation uuid,p_front text,p_back text,p_blocks uuid[])
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE w uuid; b blocks%ROWTYPE; block_id uuid;
BEGIN
 SELECT g.workspace_id INTO w FROM ai_generations g
 JOIN workspaces ws ON ws.id=g.workspace_id AND ws.deleted_at IS NULL
 JOIN flashcard_decks d ON d.workspace_id=g.workspace_id AND d.id=p_deck AND d.deleted_at IS NULL
 WHERE g.id=p_generation AND g.task_type='flashcards.generate' AND g.status='succeeded' AND g.schema_valid IS TRUE
 FOR SHARE OF g,ws,d;
 IF NOT FOUND THEN RAISE EXCEPTION 'card_generation_unavailable'; END IF;
 IF p_blocks IS NULL OR cardinality(p_blocks) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'invalid_card_source'; END IF;
 INSERT INTO flashcards(id,workspace_id,deck_id,type,origin,status) VALUES(p_card,w,p_deck,'basic','ai','draft');
 INSERT INTO flashcard_versions(id,workspace_id,flashcard_id,version,front,back,ai_generation_id)
 VALUES(p_version,w,p_card,1,p_front,p_back,p_generation);
 FOREACH block_id IN ARRAY p_blocks LOOP
  SELECT source.* INTO b FROM blocks source JOIN document_versions dv ON dv.id=source.document_version_id AND dv.workspace_id=source.workspace_id
  WHERE source.id=block_id AND source.workspace_id=w AND source.deleted_at IS NULL AND dv.status='ready' FOR SHARE OF source,dv;
  IF NOT FOUND OR b.text IS NULL OR length(btrim(b.text)) NOT BETWEEN 1 AND 20000 THEN RAISE EXCEPTION 'invalid_card_source'; END IF;
  INSERT INTO flashcard_sources(workspace_id,flashcard_version_id,document_version_id,block_id,source_quote,source_hash)
  VALUES(w,p_version,b.document_version_id,b.id,b.text,b.source_hash) ON CONFLICT DO NOTHING;
 END LOOP;
 UPDATE flashcards SET current_version_id=p_version WHERE id=p_card AND workspace_id=w;
 RETURN p_card;
END;
$$;
REVOKE ALL ON FUNCTION store_generated_card_draft_v1(uuid,uuid,uuid,uuid,text,text,uuid[]) FROM PUBLIC;
