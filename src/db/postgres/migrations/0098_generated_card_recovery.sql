CREATE FUNCTION recover_generated_cards_v1(p_job uuid,p_attempt integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j jobs%ROWTYPE; result jsonb;
BEGIN
 SELECT * INTO j FROM jobs WHERE id=p_job FOR SHARE;
 IF NOT FOUND OR j.workspace_id IS DISTINCT FROM app_current_workspace_id()
 OR j.learner_id IS DISTINCT FROM app_current_learner_id()
 OR j.type<>'flashcards.generate' OR j.state<>'running' OR j.attempt IS DISTINCT FROM p_attempt
 OR j.timeout_at IS NULL OR j.timeout_at<=clock_timestamp()
 THEN RAISE EXCEPTION 'flashcard_job_lease_lost'; END IF;
 PERFORM 1 FROM workspaces ws JOIN flashcard_decks d ON d.workspace_id=ws.id
 WHERE ws.id=j.workspace_id AND d.id=j.resource_id AND ws.deleted_at IS NULL AND d.deleted_at IS NULL FOR SHARE OF ws,d;
 IF NOT FOUND THEN RAISE EXCEPTION 'card_generation_unavailable'; END IF;
 SELECT p.result INTO result FROM flashcard_generation_publications p WHERE p.job_id=p_job AND p.workspace_id=j.workspace_id;
 RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION recover_generated_cards_v1(uuid,integer) FROM PUBLIC;
