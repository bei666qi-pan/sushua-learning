-- Reporting projection only: a preparation waiting for active source work is processing.
-- Reuse the durable jobs and exact source-version links; never rewrite or replay work.
DO $$
DECLARE
 definition text;
 previous text;
 source_jobs text := $scope$j.workspace_id=p.workspace_id AND (
  (j.type='document.parse' AND j.resource_id=p.document_version_id)
  OR (j.type='file.scan' AND j.resource_id IN (
   SELECT a.id FROM source_assets a
   WHERE a.workspace_id=p.workspace_id AND a.document_version_id=p.document_version_id)))$scope$;
 state_expression text;
BEGIN
 definition:=pg_get_functiondef('console_requests_v2(timestamptz,timestamptz)'::regprocedure);
 state_expression:='CASE WHEN p.state=''waiting'' AND EXISTS(SELECT 1 FROM jobs j WHERE '
  ||source_jobs||' AND j.state IN(''running'',''cancel_requested'')) THEN ''running'' ELSE console_request_state_v2(p.state) END';
 previous:=definition;
 -- Both standalone requests and course-owned preparation children use the same rule.
 definition:=replace(definition,'console_request_state_v2(p.state)',state_expression);
 IF definition=previous THEN RAISE EXCEPTION 'console_preparation_state_boundary_missing'; END IF;
 previous:=definition;
 definition:=replace(definition,
  'j.id IN(SELECT b.job_id FROM learning_batches b WHERE b.preparation_id=p.id)',
  '(('||source_jobs||') OR (j.workspace_id=p.workspace_id AND j.learner_id=p.learner_id AND j.id IN(SELECT b.job_id FROM learning_batches b WHERE b.preparation_id=p.id AND b.workspace_id=p.workspace_id)))');
 IF definition=previous THEN RAISE EXCEPTION 'console_preparation_children_boundary_missing'; END IF;
 EXECUTE definition;
END $$;
