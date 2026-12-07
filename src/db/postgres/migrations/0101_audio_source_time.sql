ALTER TABLE blocks
  ADD COLUMN source_start_ms integer,
  ADD COLUMN source_end_ms integer,
  ADD CONSTRAINT blocks_source_time_range CHECK (
    (source_start_ms IS NULL AND source_end_ms IS NULL) OR
    (source_start_ms IS NOT NULL AND source_end_ms IS NOT NULL
      AND source_start_ms >= 0 AND source_end_ms > source_start_ms AND source_end_ms <= 3601000)
  );

-- Additive wrapper keeps the existing document indexer/permissions intact.
-- Content and temporal anchors are committed in the same statement/transaction.
CREATE FUNCTION index_audio_document_ir_v1(
  p_job_id uuid, p_expected_attempt integer, p_ir_sha256 text,
  p_payload jsonb, p_indexed_at timestamptz
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  result jsonb;
  j jobs%ROWTYPE;
  item jsonb;
  affected integer;
BEGIN
  result := index_document_ir_v1(p_job_id,p_expected_attempt,p_ir_sha256,p_payload,p_indexed_at);
  SELECT * INTO j FROM jobs WHERE id=p_job_id;
  IF NOT EXISTS (SELECT 1 FROM document_versions dv JOIN documents d ON d.id=dv.document_id AND d.workspace_id=dv.workspace_id
    WHERE dv.id=j.resource_id AND dv.workspace_id=j.workspace_id AND d.mime_type LIKE 'audio/%') THEN
    RAISE EXCEPTION 'invalid_audio_ir_target';
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p_payload->'blocks') LOOP
    IF jsonb_typeof(item->'sourceTimeRangeMs') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'invalid_audio_time_range'; END IF;
    IF jsonb_array_length(item->'sourceTimeRangeMs')<>2
      OR (item->'sourceTimeRangeMs'->>0) !~ '^[0-9]+$'
      OR (item->'sourceTimeRangeMs'->>1) !~ '^[0-9]+$' THEN RAISE EXCEPTION 'invalid_audio_time_range'; END IF;
    IF NOT (result->>'replayed')::boolean THEN
      UPDATE blocks SET source_start_ms=(item->'sourceTimeRangeMs'->>0)::integer,
        source_end_ms=(item->'sourceTimeRangeMs'->>1)::integer
      WHERE id=(item->>'id')::uuid AND workspace_id=j.workspace_id AND document_version_id=j.resource_id;
      GET DIAGNOSTICS affected = ROW_COUNT;
      IF affected<>1 THEN RAISE EXCEPTION 'invalid_audio_time_target'; END IF;
    END IF;
  END LOOP;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION index_audio_document_ir_v1(uuid,integer,text,jsonb,timestamptz) FROM PUBLIC;
