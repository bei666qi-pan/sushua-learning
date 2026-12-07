-- Freeze authorized excerpts before dispatch, through the same audited boundary as question sources.
ALTER TABLE flashcard_generation_requests ADD COLUMN source_selection jsonb;

CREATE FUNCTION set_flashcard_generation_sources_v1(p_job uuid,p_sources jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j jobs%ROWTYPE; r flashcard_generation_requests%ROWTYPE; s jsonb; selected jsonb;
BEGIN
 SELECT * INTO j FROM jobs WHERE id=p_job FOR UPDATE;
 IF NOT FOUND OR j.type<>'flashcards.generate' OR j.state<>'queued' OR j.attempt<>0
  OR j.workspace_id IS DISTINCT FROM app_current_workspace_id()
  OR j.learner_id IS DISTINCT FROM app_current_learner_id() THEN RAISE EXCEPTION 'generation_sources_unavailable'; END IF;
 SELECT * INTO r FROM flashcard_generation_requests WHERE job_id=p_job FOR UPDATE;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM workspaces w JOIN workspace_members m ON m.workspace_id=w.id
  JOIN flashcard_decks d ON d.workspace_id=w.id AND d.id=r.deck_id
  WHERE w.id=j.workspace_id AND w.deleted_at IS NULL AND d.deleted_at IS NULL
  AND m.learner_id=j.learner_id AND m.role IN('owner','editor')) THEN RAISE EXCEPTION 'generation_sources_unavailable'; END IF;
 IF p_sources IS NULL OR jsonb_typeof(p_sources)<>'array' OR jsonb_array_length(p_sources) NOT BETWEEN 1 AND 20
  OR (SELECT sum(length(v->>'sourceQuote')) FROM jsonb_array_elements(p_sources) v)>20000 THEN RAISE EXCEPTION 'invalid_generation_sources'; END IF;
 FOR s IN SELECT value FROM jsonb_array_elements(p_sources) LOOP
  PERFORM 1 FROM blocks b JOIN document_versions v ON v.id=b.document_version_id AND v.workspace_id=b.workspace_id
   JOIN documents d ON d.id=v.document_id AND d.workspace_id=v.workspace_id
  WHERE b.id=(s->>'blockId')::uuid AND b.workspace_id=j.workspace_id AND b.document_version_id=r.document_version_id
   AND b.page_id=(s->>'pageId')::uuid AND b.document_version_id=(s->>'documentVersionId')::uuid
   AND b.source_hash=s->>'sourceHash' AND b.bbox=s->'bbox' AND b.deleted_at IS NULL
   AND d.deleted_at IS NULL AND d.current_version_id=v.id AND v.status='ready'
   AND coalesce(s->>'sourceRepresentation','text') IN('text','markdown')
   AND length(btrim(s->>'sourceQuote'))>0
   AND strpos(sushua_source_representation(b.text,b.markdown,b.block_type::text,coalesce(s->>'sourceRepresentation','text')),s->>'sourceQuote')>0
  FOR SHARE OF b,v,d;
  IF NOT FOUND THEN RAISE EXCEPTION 'generation_source_invalid'; END IF;
 END LOOP;
 SELECT jsonb_agg(jsonb_build_object('id',v->>'blockId','text',v->>'sourceQuote') ORDER BY ordinal)
  INTO selected FROM jsonb_array_elements(p_sources) WITH ORDINALITY AS items(v,ordinal);
 IF r.source_selection IS NOT NULL AND r.source_selection<>selected THEN RAISE EXCEPTION 'generation_sources_conflict'; END IF;
 UPDATE flashcard_generation_requests SET sources=selected,source_selection=selected WHERE job_id=p_job;
END $$;
REVOKE ALL ON FUNCTION set_flashcard_generation_sources_v1(uuid,jsonb) FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper
  AND has_function_privilege(rolname,'prepare_flashcard_generation_v1(uuid,uuid,uuid,integer,boolean)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION set_flashcard_generation_sources_v1(uuid,jsonb) TO %I',r.rolname);
 END LOOP;
END $$;
