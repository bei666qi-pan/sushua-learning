-- A completed preparation from a funded prefix is a partial user delivery.
-- Keep its internal attempt history and successful questions unchanged.
CREATE FUNCTION preparation_source_energy_error_v1(p_preparation uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT j.error_code FROM learning_preparations p
 JOIN LATERAL (SELECT task.id,task.state,task.error_code FROM jobs task
  WHERE task.workspace_id=p.workspace_id AND task.learner_id=p.learner_id AND task.type='document.parse' AND task.resource_id=p.document_version_id
  ORDER BY task.requested_at DESC,task.id DESC LIMIT 1) j ON true
 JOIN energy_work_links l ON l.source='job' AND l.resource_id=j.id AND l.learner_id=p.learner_id
 JOIN energy_requests r ON r.id=l.request_id
 WHERE p.id=p_preparation AND j.state IN('failed','dead_lettered')
  AND j.error_code IN('energy_insufficient','energy_confirmation_required') AND r.required_quantity>r.authorized_quantity AND r.delivered_quantity>0
$$;
REVOKE ALL ON FUNCTION preparation_source_energy_error_v1(uuid) FROM PUBLIC;
DO $$ DECLARE definition text;previous text;BEGIN
 definition:=pg_get_functiondef('console_requests_v2(timestamptz,timestamptz)'::regprocedure);previous:=definition;
 definition:=replace(definition,'WHEN console_preparation_source_complete_v1(p.id) THEN',
  'WHEN p.state IN(''complete'',''partial'',''failed'',''paused'') AND preparation_source_energy_error_v1(p.id) IS NOT NULL THEN ''partial'' WHEN console_preparation_source_complete_v1(p.id) THEN');
 definition:=replace(definition,'p.document_version_id AS resource_id,p.error_code,',
  'p.document_version_id AS resource_id,coalesce(preparation_source_energy_error_v1(p.id),p.error_code) AS error_code,');
 IF definition=previous THEN RAISE EXCEPTION 'partial_energy_observation_boundary_not_found';END IF;
 EXECUTE definition;
END $$;
