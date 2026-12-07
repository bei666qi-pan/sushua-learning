ALTER TABLE document_chunks ADD COLUMN fragments jsonb NOT NULL DEFAULT '[]';
ALTER TABLE document_chunks ADD COLUMN chapter_path jsonb NOT NULL DEFAULT '[]';
ALTER TABLE document_chunks ADD CONSTRAINT chunk_size_v2 CHECK(length(text)<=2000) NOT VALID;
CREATE OR REPLACE FUNCTION store_document_chunks_v1(p_document_version uuid, p_chunks jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE ws uuid; c jsonb; n integer := 0;
BEGIN
  SELECT dv.workspace_id INTO ws FROM document_versions dv
    JOIN documents d ON d.id=dv.document_id AND d.deleted_at IS NULL
    WHERE dv.id=p_document_version;
  IF ws IS NULL OR ws IS DISTINCT FROM app_current_workspace_id() THEN RAISE EXCEPTION 'document_chunks_not_found'; END IF;
  PERFORM 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id
    WHERE m.workspace_id=ws AND m.learner_id=app_current_learner_id() AND m.role IN ('owner','editor') AND w.deleted_at IS NULL FOR SHARE OF m,w;
  IF NOT FOUND THEN RAISE EXCEPTION 'document_chunks_not_found'; END IF;
  IF p_chunks IS NOT NULL AND jsonb_typeof(p_chunks)<>'array' THEN RAISE EXCEPTION 'invalid_document_chunks'; END IF;
  DELETE FROM document_chunks WHERE workspace_id=ws AND document_version_id=p_document_version;
  IF p_chunks IS NULL THEN RETURN 0; END IF;
  FOR c IN SELECT value FROM jsonb_array_elements(p_chunks) LOOP
    INSERT INTO document_chunks (
      workspace_id, document_version_id, chunk_key, ordinal, chapter_index, chapter_label,
      page_start, page_end, block_ids, text, char_count, effective_characters, boilerplate_ratio,
      has_heading, has_table, has_formula, has_list, heading_level, ocr_confidence_min,
      is_chapter_start, qvs, qvs_version, fragments, chapter_path
    ) VALUES (
      ws, p_document_version, lower(c->>'chunkId'), coalesce((c->>'ordinal')::integer, n),
      coalesce((c->>'chapterIndex')::integer, 0), c->>'chapterLabel',
      (c->>'pageStart')::integer, (c->>'pageEnd')::integer, coalesce(c->'blockIds','[]'::jsonb),
      coalesce(c->>'text',''), coalesce((c->>'charCount')::integer, 0),
      coalesce((c->>'effectiveCharacters')::integer, 0), coalesce((c->>'boilerplateRatio')::numeric, 0),
      coalesce((c->>'hasHeading')::boolean, false), coalesce((c->>'hasTable')::boolean, false),
      coalesce((c->>'hasFormula')::boolean, false), coalesce((c->>'hasList')::boolean, false),
      NULLIF(c->>'headingLevel','')::smallint, coalesce((c->>'ocrConfidenceMin')::numeric, 1),
      coalesce((c->>'isChapterStart')::boolean, false), coalesce((c->>'qvs')::numeric, 0),
      coalesce(NULLIF(c->>'qvsVersion',''), 'sushua.qvs.v2'),coalesce(c->'fragments','[]'::jsonb),coalesce(c->'chapterPath','[]'::jsonb)
    );
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;
