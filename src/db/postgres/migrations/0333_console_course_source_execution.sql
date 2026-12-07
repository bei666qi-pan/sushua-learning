-- Source dependencies are execution, not worker-slot queueing, for every request.
CREATE FUNCTION console_source_jobs_v1(p_workspace uuid,p_version text)
RETURNS TABLE(id uuid,type text,state text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH version AS (SELECT CASE WHEN p_version ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  THEN p_version::uuid END AS id)
 SELECT j.id,j.type::text,console_request_state_v2(j.state::text)
 FROM jobs j CROSS JOIN version v WHERE j.workspace_id=p_workspace AND (
  (j.type='document.parse' AND j.resource_id=v.id) OR
  (j.type='file.scan' AND j.resource_id IN(SELECT a.id FROM source_assets a
   WHERE a.workspace_id=p_workspace AND a.document_version_id=v.id)))
$$;
REVOKE ALL ON FUNCTION console_source_jobs_v1(uuid,text) FROM PUBLIC;

DO $$ DECLARE definition text;previous text;old_source text;BEGIN
 definition:=pg_get_functiondef('console_requests_v2(timestamptz,timestamptz)'::regprocedure);
 old_source:=$scope$EXISTS(SELECT 1 FROM jobs j WHERE j.workspace_id=p.workspace_id AND (
  (j.type='document.parse' AND j.resource_id=p.document_version_id)
  OR (j.type='file.scan' AND j.resource_id IN (
   SELECT a.id FROM source_assets a
   WHERE a.workspace_id=p.workspace_id AND a.document_version_id=p.document_version_id))) AND j.state IN('running','cancel_requested'))$scope$;
 previous:=definition;
 definition:=replace(definition,old_source,
  $new$EXISTS(SELECT 1 FROM console_source_jobs_v1(p.workspace_id,p.document_version_id::text) j WHERE j.state='running')$new$);
 IF definition=previous THEN RAISE EXCEPTION 'preparation_source_execution_boundary_missing';END IF;
 previous:=definition;
 definition:=replace(definition,'), course_rows AS (',$new$), course_sources AS MATERIALIZED(
  SELECT c.id AS course_id,j.* FROM course_jobs c
  CROSS JOIN LATERAL console_source_jobs_v1(c.workspace_id,c.input->>'documentVersionId') j
  WHERE c.created_at>=p_from AND c.created_at<p_to
 ), course_rows AS ($new$);
 IF definition=previous THEN RAISE EXCEPTION 'course_source_boundary_missing';END IF;
 previous:=definition;
 definition:=replace(definition,$old$'[]'::jsonb) AS child_rows,$old$,
  $new$'[]'::jsonb)||coalesce((SELECT jsonb_agg(jsonb_build_object('id',x.id,'source','task','state',x.state,'type',x.type) ORDER BY x.id) FROM course_sources x WHERE x.course_id=c.id),'[]'::jsonb) AS child_rows,$new$);
 IF definition=previous THEN RAISE EXCEPTION 'course_source_children_boundary_missing';END IF;
 previous:=definition;
 definition:=replace(definition,$old$WHEN c.state IN('queued','running') THEN c.state$old$,
  $new$WHEN c.state='queued' AND (EXISTS(SELECT 1 FROM course_sources x WHERE x.course_id=c.id AND x.state='running')
     OR EXISTS(SELECT 1 FROM course_children x WHERE x.course_id=c.id AND x.state='running')) THEN 'running'
    WHEN c.state IN('queued','running') THEN c.state$new$);
 IF definition=previous THEN RAISE EXCEPTION 'course_source_state_boundary_missing';END IF;
 EXECUTE definition;
END $$;
