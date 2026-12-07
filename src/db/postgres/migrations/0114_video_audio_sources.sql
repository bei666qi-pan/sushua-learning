CREATE OR REPLACE FUNCTION index_audio_document_ir_v1(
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
    WHERE dv.id=j.resource_id AND dv.workspace_id=j.workspace_id AND (d.mime_type LIKE 'audio/%' OR d.mime_type='video/mp4')) THEN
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

CREATE OR REPLACE FUNCTION complete_source_upload_v1(
  p_asset_id uuid,
  p_workspace_id uuid,
  p_learner_id uuid,
  p_storage_upload_id text,
  p_size_bytes bigint,
  p_sha256 text,
  p_mime_type text,
  p_completion_idempotency_key text,
  p_completion_request_hash text,
  p_job_request_hash text,
  p_candidate_job_id uuid,
  p_trace_id uuid,
  p_completed_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_asset source_assets%ROWTYPE;
  v_document_id uuid;
  v_job jobs%ROWTYPE;
  v_submitted jsonb;
BEGIN
  IF app_current_learner_id() IS DISTINCT FROM p_learner_id
    OR app_current_workspace_id() IS DISTINCT FROM p_workspace_id THEN
    RAISE EXCEPTION 'upload_not_found' USING ERRCODE = 'P0001';
  END IF;
  IF p_storage_upload_id IS NULL OR length(p_storage_upload_id) NOT BETWEEN 1 AND 1024
    OR p_size_bytes < 1 OR p_size_bytes > (CASE WHEN p_mime_type='video/mp4' THEN 536870912 ELSE 209715200 END)
    OR p_sha256 !~ '^[0-9a-f]{64}$'
    OR p_mime_type !~ '^[a-z0-9][a-z0-9.+-]*/[a-z0-9][a-z0-9.+-]*$'
    OR p_completion_idempotency_key IS NULL
    OR length(p_completion_idempotency_key) NOT BETWEEN 1 AND 200
    OR btrim(p_completion_idempotency_key) <> p_completion_idempotency_key
    OR p_completion_request_hash !~ '^[0-9a-f]{64}$'
    OR p_job_request_hash !~ '^[0-9a-f]{64}$'
    OR p_completed_at IS NULL THEN
    RAISE EXCEPTION 'invalid_upload_completion' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_workspace_id::text || ':upload-complete:' || p_asset_id::text, 0));
  SELECT sa.* INTO v_asset
  FROM source_assets sa
  JOIN document_versions dv
    ON dv.id = sa.document_version_id AND dv.workspace_id = sa.workspace_id
  JOIN documents d
    ON d.id = dv.document_id AND d.workspace_id = sa.workspace_id
  JOIN workspace_members wm
    ON wm.workspace_id = sa.workspace_id
      AND wm.learner_id = p_learner_id
      AND wm.role IN ('owner', 'editor')
  WHERE sa.id = p_asset_id
    AND sa.workspace_id = p_workspace_id
    AND sa.kind = 'original'
    AND d.deleted_at IS NULL
  FOR UPDATE OF sa, dv, d;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'upload_not_found' USING ERRCODE = 'P0001';
  END IF;
  SELECT document_id INTO v_document_id
  FROM document_versions
  WHERE id = v_asset.document_version_id;

  IF v_asset.upload_state = 'uploaded' THEN
    IF v_asset.storage_upload_id IS DISTINCT FROM p_storage_upload_id
      OR v_asset.size_bytes IS DISTINCT FROM p_size_bytes
      OR v_asset.sha256 IS DISTINCT FROM p_sha256
      OR v_asset.mime_type IS DISTINCT FROM p_mime_type
      OR v_asset.completion_idempotency_key IS DISTINCT FROM p_completion_idempotency_key
      OR v_asset.completion_request_hash IS DISTINCT FROM p_completion_request_hash THEN
      RAISE EXCEPTION 'upload_completion_idempotency_conflict' USING ERRCODE = 'P0001';
    END IF;
    SELECT * INTO v_job FROM jobs
    WHERE workspace_id = p_workspace_id
      AND resource_id = p_asset_id
      AND type = 'file.scan'
      AND idempotency_key = 'file.scan:' || p_asset_id::text;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'upload_completion_job_missing' USING ERRCODE = 'P0001';
    END IF;
    RETURN jsonb_build_object('status', 'replayed', 'job', to_jsonb(v_job));
  END IF;

  IF v_asset.upload_state IS DISTINCT FROM 'initiated'
    OR v_asset.storage_upload_id IS DISTINCT FROM p_storage_upload_id
    OR v_asset.size_bytes IS DISTINCT FROM p_size_bytes
    OR v_asset.sha256 IS DISTINCT FROM p_sha256
    OR v_asset.mime_type IS DISTINCT FROM p_mime_type THEN
    RAISE EXCEPTION 'upload_metadata_mismatch' USING ERRCODE = 'P0001';
  END IF;

  UPDATE source_assets
  SET upload_state = 'uploaded', upload_completed_at = p_completed_at,
    completion_idempotency_key = p_completion_idempotency_key,
    completion_request_hash = p_completion_request_hash
  WHERE id = p_asset_id;
  UPDATE document_versions SET status = 'scan_pending' WHERE id = v_asset.document_version_id;
  UPDATE documents SET parse_status = 'scan_pending', updated_at = p_completed_at WHERE id = v_document_id;

  v_submitted := submit_job_v1(
    p_candidate_job_id,
    p_asset_id,
    'file.scan',
    p_workspace_id,
    'file.scan:' || p_asset_id::text,
    p_job_request_hash,
    0,
    '{}'::jsonb,
    2,
    p_trace_id,
    p_learner_id,
    p_completed_at
  );
  RETURN jsonb_build_object('status', 'created', 'job', v_submitted->'job');
END;
$$;
