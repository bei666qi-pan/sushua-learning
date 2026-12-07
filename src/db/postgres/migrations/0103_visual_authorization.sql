-- Worker-bound, current consent. Browser flags cannot authorize sending a source.
CREATE FUNCTION document_visual_authorized_v1(p_job uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT app_current_learner_id()=p_job AND EXISTS(
   SELECT 1 FROM jobs j
   JOIN document_versions v ON v.id=j.resource_id AND v.workspace_id=j.workspace_id AND v.parse_job_id=j.id
   JOIN documents d ON d.id=v.document_id AND d.current_version_id=v.id AND d.deleted_at IS NULL
   JOIN source_assets s ON s.document_version_id=v.id AND s.kind='original' AND s.scan_status='clean' AND s.upload_state='uploaded'
   JOIN learner_feature_consents c ON c.learner_id=j.learner_id AND c.feature='site_ai' AND c.revoked_at IS NULL
   WHERE j.id=p_job AND j.type='document.parse' AND j.state='running' AND v.status='parsing'
 );
$$;
