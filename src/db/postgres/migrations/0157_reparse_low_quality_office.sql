-- Permit a corrected OCR pass for a terminal zero-output material plan after parser quality rules improve.
-- Delete only the derived empty plan; the retained original, workspace, questions and attempts stay intact.
-- Retry incomplete OCR only before sources have been frozen into a question or material plan.
-- Retain the document version and its cumulative selected OCR page set.
-- Reuse an authorized, scanned original; serialize retries on its document version.
CREATE OR REPLACE FUNCTION reparse_uploaded_document_v1(p_asset_id uuid,p_key text,p_job_id uuid,p_trace_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
 v_asset source_assets%ROWTYPE;
 v_version document_versions%ROWTYPE;
 v_job jobs%ROWTYPE;
 v_key text;
BEGIN
 IF p_key IS NULL OR length(p_key) NOT BETWEEN 1 AND 160 OR btrim(p_key)<>p_key THEN
  RAISE EXCEPTION 'invalid_reparse_key';
 END IF;
 SELECT sa.* INTO v_asset FROM source_assets sa
 JOIN document_versions dv ON dv.id=sa.document_version_id AND dv.workspace_id=sa.workspace_id
 JOIN documents d ON d.id=dv.document_id AND d.current_version_id=dv.id AND d.deleted_at IS NULL
 JOIN workspace_members wm ON wm.workspace_id=sa.workspace_id AND wm.learner_id=app_current_learner_id() AND wm.role IN ('owner','editor')
 WHERE sa.id=p_asset_id AND sa.kind='original' AND sa.upload_state='uploaded';
 IF NOT FOUND THEN RAISE EXCEPTION 'reparse_not_found'; END IF;
 IF v_asset.scan_status<>'clean' OR v_asset.scanned_sha256 IS DISTINCT FROM v_asset.sha256 THEN
  RAISE EXCEPTION 'reparse_source_not_clean';
 END IF;
 SELECT * INTO v_version FROM document_versions WHERE id=v_asset.document_version_id FOR UPDATE;
 v_key:='reparse:'||p_key;
 SELECT * INTO v_job FROM jobs WHERE workspace_id=v_asset.workspace_id AND type='document.parse' AND idempotency_key=v_key;
 IF FOUND THEN
  IF v_job.resource_id<>v_version.id THEN RAISE EXCEPTION 'invalid_reparse_key'; END IF;
  RETURN to_jsonb(v_job);
 END IF;
 SELECT * INTO v_job FROM jobs WHERE workspace_id=v_asset.workspace_id AND resource_id=v_version.id
 AND type='document.parse' AND state IN ('queued','running','cancel_requested') ORDER BY requested_at DESC LIMIT 1;
 IF FOUND THEN RETURN to_jsonb(v_job); END IF;
 IF v_version.status='ready' AND EXISTS(
   SELECT 1 FROM learning_preparations lp
   WHERE lp.document_version_id=v_version.id
   AND lp.state IN ('failed','partial','paused')
   AND lp.error_code IN ('insufficient_grounding','quality_filtered')
   AND NOT EXISTS(SELECT 1 FROM learning_generation_items li WHERE li.preparation_id=lp.id AND li.question_version_id IS NOT NULL)
 ) AND NOT EXISTS(SELECT 1 FROM question_sources WHERE document_version_id=v_version.id) THEN
   DELETE FROM learning_generation_items WHERE preparation_id IN (SELECT id FROM learning_preparations WHERE document_version_id=v_version.id);
   DELETE FROM learning_batches WHERE preparation_id IN (SELECT id FROM learning_preparations WHERE document_version_id=v_version.id);
   DELETE FROM learning_preparations WHERE document_version_id=v_version.id;
 ELSIF v_version.status NOT IN ('failed','parsing','scanned') AND NOT (
   v_version.status='ready' AND (v_version.parse_coverage->>'complete'='false' OR coalesce((v_version.parse_coverage->>'ocrNeededPages')::integer,0)>0)
   AND NOT EXISTS(SELECT 1 FROM question_sources WHERE document_version_id=v_version.id)
   AND NOT EXISTS(SELECT 1 FROM learning_preparations WHERE document_version_id=v_version.id AND plan_snapshot IS NOT NULL)
 ) THEN RAISE EXCEPTION 'reparse_not_failed'; END IF;
 INSERT INTO jobs(id,resource_id,type,workspace_id,idempotency_key,request_hash,schema_version,trace_id,learner_id,
 priority,budget,state,progress,attempt,max_attempts,run_after,requested_at,updated_at)
 VALUES(p_job_id,v_version.id,'document.parse',v_asset.workspace_id,v_key,
 md5(v_version.id::text)||md5(v_key),1,p_trace_id,app_current_learner_id(),0,'{}','queued',
 jsonb_build_object('phase','queued','percent',0,'updatedAt',now()),0,3,now(),now(),now()) RETURNING * INTO v_job;
 UPDATE document_versions SET status='scanned',parse_job_id=NULL,error_code=NULL WHERE id=v_version.id;
 UPDATE documents SET parse_status='parsing',updated_at=now() WHERE id=v_version.document_id;
 RETURN to_jsonb(v_job);
END;$$;
