-- Call within the publication transaction; the job lock survives until commit.
CREATE FUNCTION verify_variant_audits_v1(p_job uuid,p_attempt integer,p_subject jsonb,p_generation uuid,p_answer uuid,p_meaning uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r jsonb; expected_hash text; matched integer;
BEGIN
  r:=load_variant_request_v1(p_job,p_attempt);
  IF p_subject IS NULL OR jsonb_typeof(p_subject)<>'object'
    OR p_generation IS NULL OR p_answer IS NULL OR p_meaning IS NULL
    OR p_generation=p_answer OR p_generation=p_meaning OR p_answer=p_meaning THEN
    RAISE EXCEPTION 'variant_audit_invalid';
  END IF;
  expected_hash:=variant_subject_hash_v1(p_subject);
  SELECT count(*) INTO matched FROM ai_generations g
    JOIN (VALUES (p_generation,'generation','generated','question.variant'),
                 (p_answer,'answer','agreed','question.validate'),
                 (p_meaning,'meaning','agreed','question.validate')) AS required(id,stage,outcome,task)
      ON g.id=required.id
    WHERE g.job_id=p_job AND g.job_attempt=p_attempt
      AND g.workspace_id=(r->>'workspaceId')::uuid
      AND g.settings->>'stage'=required.stage AND g.settings->>'outcome'=required.outcome
      AND g.task_type::text=required.task AND g.status='succeeded'
      AND g.finished_at IS NOT NULL AND g.subject_hash=expected_hash;
  IF matched<>3 THEN RAISE EXCEPTION 'variant_audit_invalid'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION verify_variant_audits_v1(uuid,integer,jsonb,uuid,uuid,uuid) FROM PUBLIC;
