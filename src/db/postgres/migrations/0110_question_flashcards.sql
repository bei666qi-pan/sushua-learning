CREATE TABLE question_flashcard_links (
 workspace_id uuid NOT NULL, question_version_id uuid NOT NULL, flashcard_version_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,question_version_id),
 FOREIGN KEY(workspace_id,question_version_id) REFERENCES question_versions(workspace_id,id),
 FOREIGN KEY(workspace_id,flashcard_version_id) REFERENCES flashcard_versions(workspace_id,id)
);
ALTER TABLE question_flashcard_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE question_flashcard_links FORCE ROW LEVEL SECURITY;
CREATE POLICY question_card_member_read ON question_flashcard_links FOR SELECT USING(EXISTS(SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=question_flashcard_links.workspace_id AND m.learner_id=app_current_learner_id() AND w.deleted_at IS NULL));
CREATE FUNCTION convert_question_flashcard_v1(p_question_version uuid,p_card uuid,p_version uuid,p_deck uuid,p_front text,p_back text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE w uuid:=app_current_workspace_id();actor uuid:=app_current_learner_id();existing uuid;created jsonb;s question_sources%ROWTYPE;
BEGIN
 PERFORM 1 FROM questions q JOIN question_versions v ON v.id=q.current_version_id
 JOIN workspace_members m ON m.workspace_id=q.workspace_id AND m.learner_id=actor AND m.role IN ('owner','editor')
 JOIN workspaces ws ON ws.id=q.workspace_id AND ws.deleted_at IS NULL
 WHERE q.workspace_id=w AND v.id=p_question_version AND q.status='ready' AND jsonb_array_length(v.answer)>0 FOR SHARE OF q,v,m,ws;
 IF NOT FOUND THEN RAISE EXCEPTION 'question_not_ready'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('question-card:'||w::text,0));
 SELECT l.flashcard_version_id INTO existing FROM question_flashcard_links l JOIN flashcard_versions fv ON fv.id=l.flashcard_version_id JOIN flashcards f ON f.id=fv.flashcard_id AND f.deleted_at IS NULL WHERE l.workspace_id=w AND l.question_version_id=p_question_version;
 IF FOUND THEN RETURN existing; END IF;
 IF NOT EXISTS(SELECT 1 FROM question_sources WHERE question_version_id=p_question_version AND workspace_id=w AND relation='supports_answer') THEN RAISE EXCEPTION 'question_source_invalid'; END IF;
 FOR s IN SELECT * FROM question_sources WHERE question_version_id=p_question_version AND workspace_id=w LOOP
  PERFORM 1 FROM blocks b JOIN document_versions dv ON dv.id=b.document_version_id AND dv.workspace_id=b.workspace_id JOIN documents d ON d.id=dv.document_id AND d.deleted_at IS NULL
  WHERE b.workspace_id=w AND b.id=s.block_id AND b.deleted_at IS NULL AND dv.status='ready' AND b.source_hash=s.source_hash AND strpos(coalesce(nullif(b.text,''),b.markdown,''),s.source_quote)>0;
  IF NOT FOUND THEN RAISE EXCEPTION 'question_source_invalid'; END IF;
 END LOOP;
 -- Identical content shares one card; every originating immutable question remains linked.
 SELECT fv.id INTO existing FROM flashcards f JOIN flashcard_versions fv ON fv.id=f.current_version_id WHERE f.workspace_id=w AND f.deck_id=p_deck AND f.deleted_at IS NULL
 AND regexp_replace(lower(fv.front),'\s','','g')=regexp_replace(lower(p_front),'\s','','g') AND regexp_replace(lower(fv.back),'\s','','g')=regexp_replace(lower(p_back),'\s','','g') LIMIT 1;
 IF existing IS NULL THEN
  created:=create_manual_flashcard_v1(p_card,p_version,p_deck,p_front,p_back,'question:'||p_question_version::text);
  existing:=(created->'card'->>'versionId')::uuid;
  UPDATE flashcards SET origin='ai' WHERE id=(created->'card'->>'id')::uuid AND workspace_id=w;
 END IF;
 INSERT INTO question_flashcard_links(workspace_id,question_version_id,flashcard_version_id) VALUES(w,p_question_version,existing);
 INSERT INTO flashcard_sources(workspace_id,flashcard_version_id,document_version_id,block_id,source_quote,source_hash)
 SELECT DISTINCT ON(block_id,source_hash) w,existing,document_version_id,block_id,source_quote,source_hash FROM question_sources WHERE question_version_id=p_question_version AND workspace_id=w ORDER BY block_id,source_hash,relation ON CONFLICT DO NOTHING;
 RETURN existing;
END $$;
REVOKE ALL ON FUNCTION convert_question_flashcard_v1(uuid,uuid,uuid,uuid,text,text) FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'create_manual_flashcard_v1(uuid,uuid,uuid,text,text,text)','EXECUTE') LOOP
  EXECUTE format('GRANT SELECT ON question_flashcard_links TO %I',r.rolname);
  EXECUTE format('GRANT EXECUTE ON FUNCTION convert_question_flashcard_v1(uuid,uuid,uuid,uuid,text,text) TO %I',r.rolname);
 END LOOP;
END $$;
