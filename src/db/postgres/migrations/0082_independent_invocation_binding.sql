-- The reservation task must match the authoritative audit task. Independent
-- validation owns a distinct reservation; it cannot borrow generation billing.
CREATE OR REPLACE FUNCTION bind_settled_model_invocation_v1(p_job uuid,p_attempt integer,p_id uuid,p_hash text,p_generation uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE evidence jsonb; g ai_generations%ROWTYPE; prior uuid;
BEGIN
  PERFORM 1 FROM jobs WHERE id=p_job FOR UPDATE;
  SELECT audit_generation_id INTO prior FROM ai_budget_reservations WHERE id=p_id FOR UPDATE;
  SELECT * INTO g FROM ai_generations WHERE id=p_generation FOR UPDATE;
  IF NOT FOUND OR g.job_id<>p_job OR g.job_attempt<>p_attempt
    OR g.task_type NOT IN ('question.generate','question.validate') OR g.status<>'running' THEN
    RAISE EXCEPTION 'model_invocation_audit_mismatch';
  END IF;
  evidence:=load_settled_model_invocation_v1(p_job,p_attempt,p_id,p_hash,g.task_type::text);
  IF g.provider IS DISTINCT FROM evidence->>'provider' OR g.model IS DISTINCT FROM evidence->>'model' THEN
    RAISE EXCEPTION 'model_invocation_audit_mismatch';
  END IF;
  IF prior IS NOT NULL AND prior<>p_generation THEN RAISE EXCEPTION 'model_invocation_binding_conflict'; END IF;
  UPDATE ai_budget_reservations SET audit_generation_id=p_generation WHERE id=p_id;
  RETURN evidence || jsonb_build_object('generationId',p_generation);
END;
$$;
REVOKE ALL ON FUNCTION bind_settled_model_invocation_v1(uuid,integer,uuid,text,uuid) FROM PUBLIC;
