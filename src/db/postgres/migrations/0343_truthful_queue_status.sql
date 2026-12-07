-- A newly claimed attempt cannot inherit an earlier capacity-wait indicator.
DO $$
DECLARE definition text; previous text;
BEGIN
 definition:=pg_get_functiondef('claim_job_v2(uuid,integer)'::regprocedure);previous:=definition;
 definition:=replace(definition,
  $old$jsonb_set(progress, '{phase}', to_jsonb('running'::text), true)$old$,
  $new$jsonb_set(CASE WHEN progress->>'messageCode'='capacity_waiting' THEN progress-'messageCode' ELSE progress END, '{phase}', to_jsonb('running'::text), true)$new$);
 IF definition=previous THEN RAISE EXCEPTION 'claim_queue_progress_boundary_missing'; END IF;
 EXECUTE definition;
END $$;

-- The business report follows activity in the request's own source and batches.
-- Settled states remain authoritative; no task or historical record is changed.
DO $$
DECLARE definition text; previous text;
BEGIN
 definition:=pg_get_functiondef('console_requests_v2(timestamptz,timestamptz)'::regprocedure);previous:=definition;
 definition:=replace(definition,
  $old$CASE WHEN p.state='waiting' AND EXISTS(SELECT 1 FROM console_source_jobs_v1(p.workspace_id,p.document_version_id::text) j WHERE j.state='running') THEN 'running' ELSE console_request_state_v2(p.state) END$old$,
  $new$CASE WHEN p.state='waiting' AND (
   EXISTS(SELECT 1 FROM console_source_jobs_v1(p.workspace_id,p.document_version_id::text) j WHERE j.state='running') OR
   EXISTS(SELECT 1 FROM learning_batches b JOIN jobs j ON j.id=b.job_id
    WHERE b.preparation_id=p.id AND b.workspace_id=p.workspace_id AND j.workspace_id=p.workspace_id
    AND j.learner_id=p.learner_id AND j.state IN('running','cancel_requested'))
  ) THEN 'running' ELSE console_request_state_v2(p.state) END$new$);
 IF definition=previous THEN RAISE EXCEPTION 'preparation_queue_state_boundary_missing'; END IF;
 previous:=definition;
 definition:=replace(definition,
  $old$CASE WHEN d.parse_status='ready' THEN 'complete' ELSE console_request_state_v2(d.parse_status::text) END$old$,
  $new$CASE WHEN d.parse_status='ready' THEN 'complete' WHEN d.parse_status='uploading' THEN 'running'
   WHEN d.parse_status='scan_pending' AND EXISTS(SELECT 1 FROM console_source_jobs_v1(d.workspace_id,v.id::text) j WHERE j.state='running') THEN 'running'
   ELSE console_request_state_v2(d.parse_status::text) END$new$);
 IF definition=previous THEN RAISE EXCEPTION 'document_queue_state_boundary_missing'; END IF;
 EXECUTE definition;
END $$;
