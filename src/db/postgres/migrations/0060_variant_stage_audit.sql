ALTER TABLE ai_generations ADD COLUMN subject_hash char(64)
  CHECK (subject_hash IS NULL OR subject_hash ~ '^[0-9a-f]{64}$');

CREATE FUNCTION start_variant_audit_v1(p_job uuid,p_attempt integer,p_id uuid,p_stage text,p_provider text,p_model text,p_prompt text,p_hash text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r jsonb;
BEGIN
  IF p_stage IS NULL OR p_stage NOT IN ('generation','answer','meaning') THEN RAISE EXCEPTION 'invalid_variant_audit_stage'; END IF;
  r:=load_variant_request_v1(p_job,p_attempt);
  INSERT INTO ai_generations(id,workspace_id,job_id,job_attempt,task_type,provider,model,prompt_version,input_hash,settings,status,started_at)
    VALUES(p_id,(r->>'workspaceId')::uuid,p_job,p_attempt,
      CASE WHEN p_stage='generation' THEN 'question.variant'::job_type ELSE 'question.validate'::job_type END,
      p_provider,p_model,p_prompt,p_hash,jsonb_build_object('stage',p_stage),'running',clock_timestamp());
  RETURN p_id;
END;
$$;

CREATE FUNCTION finish_variant_audit_v1(p_job uuid,p_attempt integer,p_id uuid,p_outcome text,p_subject text,p_request text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r jsonb; g ai_generations%ROWTYPE;
BEGIN
  r:=load_variant_request_v1(p_job,p_attempt);
  SELECT * INTO g FROM ai_generations WHERE id=p_id AND job_id=p_job AND job_attempt=p_attempt
    AND workspace_id=(r->>'workspaceId')::uuid AND settings->>'stage' IN ('generation','answer','meaning') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'variant_audit_not_found'; END IF;
  IF p_outcome IS NULL OR
    (g.settings->>'stage'='generation' AND p_outcome NOT IN ('generated','failed')) OR
    (g.settings->>'stage'<>'generation' AND p_outcome NOT IN ('agreed','disagreed','failed')) THEN
    RAISE EXCEPTION 'invalid_variant_audit_outcome';
  END IF;
  IF (p_outcome<>'failed' AND p_subject IS NULL) OR (p_subject IS NOT NULL AND p_subject !~ '^[0-9a-f]{64}$')
    OR (p_request IS NOT NULL AND length(p_request)>240) THEN RAISE EXCEPTION 'invalid_variant_audit_result'; END IF;
  IF g.status<>'running' THEN
    IF g.settings->>'outcome' IS DISTINCT FROM p_outcome OR g.subject_hash IS DISTINCT FROM p_subject
      OR g.provider_request_id IS DISTINCT FROM p_request THEN RAISE EXCEPTION 'variant_audit_conflict'; END IF;
    RETURN;
  END IF;
  UPDATE ai_generations SET settings=settings||jsonb_build_object('outcome',p_outcome),subject_hash=p_subject,
    provider_request_id=p_request,finished_at=clock_timestamp(),
    status=CASE WHEN p_outcome='failed' THEN 'failed'::ai_generation_status ELSE 'succeeded'::ai_generation_status END
    WHERE id=p_id;
  -- Subject equality binds stages, but never substitutes for grounding or usage.
END;
$$;
REVOKE ALL ON FUNCTION start_variant_audit_v1(uuid,integer,uuid,text,text,text,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION finish_variant_audit_v1(uuid,integer,uuid,text,text,text) FROM PUBLIC;
