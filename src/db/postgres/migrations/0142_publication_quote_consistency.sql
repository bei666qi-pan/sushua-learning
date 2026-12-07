-- Final publication applies the same whitespace matching as the grounded worker gate.
CREATE OR REPLACE FUNCTION publish_learning_question_v1(p_version uuid, p_reason text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE q questions%ROWTYPE; v question_versions%ROWTYPE; s question_sources%ROWTYPE;
BEGIN
 SELECT * INTO v FROM question_versions WHERE id=p_version AND workspace_id=app_current_workspace_id();
 IF NOT FOUND THEN RAISE EXCEPTION 'question_not_found'; END IF;
 PERFORM 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=v.workspace_id
 AND m.learner_id=app_current_learner_id() AND m.role IN ('owner','editor') AND w.deleted_at IS NULL FOR SHARE OF m,w;
 IF NOT FOUND THEN RAISE EXCEPTION 'question_not_found'; END IF;
 SELECT * INTO q FROM questions WHERE id=v.question_id AND workspace_id=v.workspace_id FOR UPDATE;
 IF q.current_version_id IS DISTINCT FROM p_version OR q.status='archived' THEN RAISE EXCEPTION 'question_version_conflict'; END IF;
 IF p_reason NOT IN ('validated_generation','source_import') OR jsonb_array_length(v.answer)=0 THEN RETURN false; END IF;
 IF p_reason='validated_generation' AND NOT EXISTS(SELECT 1 FROM ai_question_publications a WHERE a.workspace_id=v.workspace_id AND a.question_version_id=p_version) THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM question_sources WHERE question_version_id=p_version AND relation='supports_stem')
 OR NOT EXISTS(SELECT 1 FROM question_sources WHERE question_version_id=p_version AND relation='supports_answer') THEN RETURN false; END IF;
 FOR s IN SELECT * FROM question_sources WHERE question_version_id=p_version AND workspace_id=v.workspace_id LOOP
  PERFORM 1 FROM blocks b JOIN document_versions dv ON dv.id=b.document_version_id AND dv.workspace_id=b.workspace_id
  JOIN documents d ON d.id=dv.document_id AND d.deleted_at IS NULL
  WHERE b.id=s.block_id AND b.workspace_id=s.workspace_id AND b.document_version_id=s.document_version_id AND b.page_id=s.page_id
  AND b.deleted_at IS NULL AND dv.status='ready' AND b.source_hash=s.source_hash
  AND length(sushua_normalize_quote(s.source_quote))>0 AND strpos(sushua_normalize_quote(coalesce(nullif(b.text,''),b.markdown,'')),sushua_normalize_quote(s.source_quote))>0
  AND (s.bbox->>0)::numeric >= (b.bbox->>0)::numeric AND (s.bbox->>1)::numeric >= (b.bbox->>1)::numeric
  AND (s.bbox->>0)::numeric+(s.bbox->>2)::numeric <= (b.bbox->>0)::numeric+(b.bbox->>2)::numeric
  AND (s.bbox->>1)::numeric+(s.bbox->>3)::numeric <= (b.bbox->>1)::numeric+(b.bbox->>3)::numeric FOR SHARE OF b,dv,d;
  IF NOT FOUND THEN RETURN false; END IF;
 END LOOP;
 INSERT INTO question_auto_publications(workspace_id,question_version_id,reason) VALUES(v.workspace_id,p_version,p_reason) ON CONFLICT DO NOTHING;
 UPDATE questions SET status='ready' WHERE id=q.id AND workspace_id=q.workspace_id;
 RETURN true;
END $$;
