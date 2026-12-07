-- Confirmation publishes only the exact source-backed version the editor reviewed.
CREATE FUNCTION confirm_generated_card_v1(p_card uuid,p_version uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE w uuid:=app_current_workspace_id(); actor uuid:=app_current_learner_id(); c flashcards%ROWTYPE;
BEGIN
 PERFORM 1 FROM workspaces ws JOIN workspace_members m ON m.workspace_id=ws.id
 WHERE ws.id=w AND ws.deleted_at IS NULL AND m.learner_id=actor AND m.role IN ('owner','editor') FOR SHARE OF ws,m;
 IF NOT FOUND THEN RAISE EXCEPTION 'flashcard_not_found'; END IF;
 SELECT card.* INTO c FROM flashcards card JOIN flashcard_decks d ON d.id=card.deck_id AND d.workspace_id=card.workspace_id
 WHERE card.id=p_card AND card.workspace_id=w AND card.deleted_at IS NULL AND d.deleted_at IS NULL FOR UPDATE OF card;
 IF NOT FOUND THEN RAISE EXCEPTION 'flashcard_not_found'; END IF;
 IF c.current_version_id IS DISTINCT FROM p_version THEN RAISE EXCEPTION 'flashcard_version_conflict'; END IF;
 IF c.origin<>'ai' OR c.status NOT IN ('draft','ready') THEN RAISE EXCEPTION 'flashcard_not_confirmable'; END IF;
 IF NOT EXISTS(SELECT 1 FROM flashcard_sources WHERE workspace_id=w AND flashcard_version_id=p_version)
 OR EXISTS(SELECT 1 FROM flashcard_sources s
 LEFT JOIN blocks b ON b.id=s.block_id AND b.workspace_id=s.workspace_id
 LEFT JOIN document_versions dv ON dv.id=s.document_version_id AND dv.workspace_id=s.workspace_id
 LEFT JOIN documents d ON d.id=dv.document_id AND d.workspace_id=dv.workspace_id
 WHERE s.workspace_id=w AND s.flashcard_version_id=p_version AND
 (b.id IS NULL OR b.deleted_at IS NOT NULL OR b.source_hash IS DISTINCT FROM s.source_hash
 OR dv.status IS DISTINCT FROM 'ready' OR d.id IS NULL OR d.deleted_at IS NOT NULL))
 THEN RAISE EXCEPTION 'invalid_card_source'; END IF;
 UPDATE flashcards SET status='ready' WHERE id=p_card AND workspace_id=w;
 RETURN p_version;
END;
$$;
REVOKE ALL ON FUNCTION confirm_generated_card_v1(uuid,uuid) FROM PUBLIC;
