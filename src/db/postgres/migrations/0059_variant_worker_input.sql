CREATE FUNCTION load_variant_request_v1(p_job uuid,p_attempt integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j jobs%ROWTYPE; r variant_requests%ROWTYPE;
BEGIN
  SELECT * INTO j FROM jobs WHERE id=p_job AND type='question.variant' AND state='running' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'variant_job_not_found'; END IF;
  IF p_attempt IS NULL OR j.attempt<>p_attempt THEN RAISE EXCEPTION 'variant_attempt_mismatch'; END IF;
  SELECT * INTO r FROM variant_requests WHERE job_id=j.id AND workspace_id=j.workspace_id;
  IF NOT FOUND OR r.parent_version_id<>j.resource_id THEN RAISE EXCEPTION 'variant_request_not_found'; END IF;
  IF r.ai_consent IS DISTINCT FROM '{"generation":true,"independentValidation":true}'::jsonb OR r.ai_consented_at IS NULL THEN
    RAISE EXCEPTION 'external_ai_consent_required';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id AND w.deleted_at IS NULL
    WHERE m.workspace_id=j.workspace_id AND m.learner_id=j.learner_id AND m.role IN ('owner','editor')) THEN
    RAISE EXCEPTION 'variant_parent_not_found';
  END IF;
  RETURN jsonb_build_object('jobId',j.id,'workspaceId',j.workspace_id,'learnerId',j.learner_id,
    'parentVersionId',r.parent_version_id,'targetDifficulty',r.target_difficulty,'style',r.style,'maxSourceCharacters',r.max_source_characters);
END;
$$;
REVOKE ALL ON FUNCTION load_variant_request_v1(uuid,integer) FROM PUBLIC;
