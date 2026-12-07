-- 阶段2 持久化（设计 §10）：语义 Chunk 落库 + 出题策略/题量元数据。
-- 幂等重建：同一 document_version 的 chunks 由 store_document_chunks_v1 覆盖写入。

CREATE TABLE document_chunks (
  workspace_id uuid NOT NULL,
  document_version_id uuid NOT NULL,
  chunk_key char(64) NOT NULL,
  ordinal integer NOT NULL,
  chapter_index integer NOT NULL DEFAULT 0,
  chapter_label text,
  page_start integer NOT NULL,
  page_end integer NOT NULL,
  block_ids jsonb NOT NULL,
  text text NOT NULL,
  char_count integer NOT NULL CHECK (char_count >= 0),
  effective_characters integer NOT NULL CHECK (effective_characters >= 0),
  boilerplate_ratio numeric(5,4) NOT NULL DEFAULT 0,
  has_heading boolean NOT NULL DEFAULT false,
  has_table boolean NOT NULL DEFAULT false,
  has_formula boolean NOT NULL DEFAULT false,
  has_list boolean NOT NULL DEFAULT false,
  heading_level smallint,
  ocr_confidence_min numeric(5,4) NOT NULL DEFAULT 1,
  is_chapter_start boolean NOT NULL DEFAULT false,
  qvs numeric(5,4) NOT NULL DEFAULT 0,
  qvs_version text NOT NULL DEFAULT 'sushua.qvs.v1',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, document_version_id, chunk_key),
  FOREIGN KEY (workspace_id, document_version_id) REFERENCES document_versions(workspace_id, id)
);
CREATE INDEX document_chunks_scheduling_idx ON document_chunks (document_version_id, chapter_index, qvs DESC);
CREATE INDEX document_chunks_ordinal_idx ON document_chunks (document_version_id, ordinal);

ALTER TABLE document_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_chunks FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_member_read ON document_chunks FOR SELECT USING (EXISTS (SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=document_chunks.workspace_id AND m.learner_id=app_current_learner_id() AND w.deleted_at IS NULL));
CREATE POLICY learning_editor_write ON document_chunks FOR ALL USING (EXISTS (SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=document_chunks.workspace_id AND m.learner_id=app_current_learner_id() AND m.role IN ('owner','editor') AND w.deleted_at IS NULL));

-- 出题策略与题量元数据（设计 §6/§7）。requested_count 仍复用为自定义题量。
ALTER TABLE learning_preparations ADD COLUMN generation_strategy text NOT NULL DEFAULT 'coverage';
ALTER TABLE learning_preparations ADD CONSTRAINT learning_preparations_generation_strategy_check CHECK (generation_strategy IN ('coverage','priority','random'));
ALTER TABLE learning_preparations ADD COLUMN target_questions integer;
ALTER TABLE learning_preparations ADD COLUMN ecu integer;
ALTER TABLE learning_preparations ADD COLUMN candidate_chunk_count integer;
ALTER TABLE learning_preparations ADD COLUMN qvs_version text;
ALTER TABLE question_generation_requests ADD COLUMN generation_strategy text;

-- 覆盖式写入一个 document_version 的全部 chunks（worker 上下文调用）。
CREATE FUNCTION store_document_chunks_v1(p_document_version uuid, p_chunks jsonb) RETURNS integer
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
      is_chapter_start, qvs, qvs_version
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
      coalesce(NULLIF(c->>'qvsVersion',''), 'sushua.qvs.v1')
    );
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION store_document_chunks_v1(uuid,jsonb) FROM PUBLIC;

-- 按阅读顺序读回一个 document_version 的 chunks（含 qvs），供调度器消费。
CREATE FUNCTION load_document_chunks_v1(p_document_version uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE ws uuid; result jsonb;
BEGIN
  SELECT dv.workspace_id INTO ws FROM document_versions dv WHERE dv.id=p_document_version;
  IF ws IS NULL OR ws IS DISTINCT FROM app_current_workspace_id() THEN RAISE EXCEPTION 'document_chunks_not_found'; END IF;
  PERFORM 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id
    WHERE m.workspace_id=ws AND m.learner_id=app_current_learner_id() AND w.deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'document_chunks_not_found'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'chunkId', chunk_key, 'ordinal', ordinal, 'chapterIndex', chapter_index, 'chapterLabel', chapter_label,
      'pageStart', page_start, 'pageEnd', page_end, 'blockIds', block_ids, 'text', text,
      'charCount', char_count, 'effectiveCharacters', effective_characters, 'boilerplateRatio', boilerplate_ratio,
      'hasHeading', has_heading, 'hasTable', has_table, 'hasFormula', has_formula, 'hasList', has_list,
      'headingLevel', heading_level, 'ocrConfidenceMin', ocr_confidence_min, 'isChapterStart', is_chapter_start,
      'qvs', qvs, 'qvsVersion', qvs_version
    ) ORDER BY ordinal), '[]'::jsonb) INTO result
    FROM document_chunks WHERE workspace_id=ws AND document_version_id=p_document_version;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION load_document_chunks_v1(uuid) FROM PUBLIC;

DO $$ DECLARE r record; api boolean; worker boolean; BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper LOOP
    api := EXISTS(SELECT 1 FROM pg_proc p WHERE proname='schedule_question_generation_v2' AND has_function_privilege(r.rolname, p.oid, 'EXECUTE'));
    worker := has_function_privilege(r.rolname, 'claim_learning_preparations_v1(integer)', 'EXECUTE');
    IF api OR worker THEN
      EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON document_chunks TO %I', r.rolname);
      EXECUTE format('GRANT EXECUTE ON FUNCTION store_document_chunks_v1(uuid,jsonb),load_document_chunks_v1(uuid) TO %I', r.rolname);
    END IF;
  END LOOP;
END $$;
