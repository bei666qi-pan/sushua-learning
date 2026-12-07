-- OCR text stored in image blocks is searchable source text; pixel-only
-- placeholders are not. This changes derived indexes, never the original.
CREATE OR REPLACE FUNCTION sync_library_embedding_block_v1(p_block uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b blocks%ROWTYPE;body text;
BEGIN
 SELECT * INTO b FROM blocks WHERE id=p_block;
 IF NOT FOUND THEN RETURN;END IF;
 IF b.deleted_at IS NOT NULL THEN DELETE FROM library_embedding_chunks WHERE block_id=b.id;RETURN;END IF;
 body:=sushua_source_representation(b.text,b.markdown,b.block_type::text,CASE WHEN b.block_type='table' AND nullif(b.markdown,'') IS NOT NULL THEN 'markdown' ELSE 'text' END);
 IF nullif(trim(body),'') IS NULL OR (b.block_type='image' AND trim(body) IN ('原文图表','图片画面（以原图为准）')) THEN
  DELETE FROM library_embedding_chunks WHERE block_id=b.id;RETURN;
 END IF;
 DELETE FROM library_embedding_chunks WHERE block_id=b.id AND (source_hash<>b.source_hash OR input_hash<>encode(sha256(convert_to(substring(body FROM start_character+1 FOR 1800),'UTF8')),'hex'));
 INSERT INTO library_embedding_chunks(workspace_id,document_version_id,block_id,start_character,text_content,source_hash,input_hash)
 SELECT b.workspace_id,b.document_version_id,b.id,pos-1,substring(body FROM pos FOR 1800),b.source_hash,
  encode(sha256(convert_to(substring(body FROM pos FOR 1800),'UTF8')),'hex')
 FROM generate_series(1,length(body),1600) pos
 WHERE length(trim(substring(body FROM pos FOR 1800)))>0 ON CONFLICT DO NOTHING;
END $$;

-- Historical OCR is queued only for an authorized, explicitly scoped search.
-- Limit work per request: deployment does not initiate an unbounded paid backfill.
CREATE FUNCTION queue_scoped_ocr_embeddings_v1(p_scope jsonb,p_blocks uuid[]) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE actor uuid:=app_current_learner_id();r record;queued integer:=0;
BEGIN
 IF actor IS NULL OR (p_scope IS NULL AND p_blocks IS NULL) THEN RETURN 0;END IF;
 IF p_scope IS NOT NULL AND jsonb_typeof(p_scope)<>'array' THEN RAISE EXCEPTION 'invalid_request';END IF;
 FOR r IN
  SELECT b.id FROM blocks b
  JOIN document_versions v ON v.id=b.document_version_id AND v.workspace_id=b.workspace_id AND v.status='ready'
  JOIN documents d ON d.id=v.document_id AND d.current_version_id=v.id AND d.deleted_at IS NULL
  JOIN workspaces w ON w.id=b.workspace_id AND w.created_by_learner_id=actor AND w.deleted_at IS NULL
  JOIN workspace_members m ON m.workspace_id=w.id AND m.learner_id=actor AND m.role IN ('owner','editor')
  WHERE b.block_type='image' AND b.deleted_at IS NULL
   AND nullif(trim(sushua_source_representation(b.text,b.markdown,'image','text')),'') IS NOT NULL
   AND trim(sushua_source_representation(b.text,b.markdown,'image','text')) NOT IN ('原文图表','图片画面（以原图为准）')
   AND (p_blocks IS NULL OR b.id=ANY(p_blocks))
   AND (p_scope IS NULL OR EXISTS(SELECT 1 FROM jsonb_to_recordset(p_scope) s("workspaceId" uuid,"documentVersionId" uuid)
    WHERE s."workspaceId"=b.workspace_id AND (s."documentVersionId" IS NULL OR s."documentVersionId"=b.document_version_id)))
   AND NOT EXISTS(SELECT 1 FROM library_embedding_chunks e WHERE e.block_id=b.id AND e.source_hash=b.source_hash)
  ORDER BY b.id LIMIT 20 FOR UPDATE OF b SKIP LOCKED
 LOOP
  PERFORM sync_library_embedding_block_v1(r.id);queued:=queued+1;
 END LOOP;
 RETURN queued;
END $$;
REVOKE ALL ON FUNCTION queue_scoped_ocr_embeddings_v1(jsonb,uuid[]) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'blocks','SELECT') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION queue_scoped_ocr_embeddings_v1(jsonb,uuid[]) TO %I',r.rolname);
 END LOOP;
END $$;
