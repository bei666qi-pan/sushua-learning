-- Financial projection of a settled invocation, not a second budget charge.
-- Caller supplies quality outcome only; identity, tokens and prices are read
-- from the authoritative receipt in the same transaction as audit completion.
CREATE FUNCTION finish_bound_question_generation_v1(
  p_job uuid,p_attempt integer,p_reservation uuid,p_hash text,p_generation uuid,p_usage uuid,
  p_status text,p_schema_valid boolean,p_grounded boolean,p_latency integer,p_error text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE bound_id uuid; evidence jsonb; usage jsonb; g ai_generations%ROWTYPE;
BEGIN
  PERFORM 1 FROM jobs WHERE id=p_job FOR UPDATE;
  SELECT audit_generation_id INTO bound_id FROM ai_budget_reservations WHERE id=p_reservation FOR UPDATE;
  IF bound_id IS NULL OR bound_id IS DISTINCT FROM p_generation THEN
    RAISE EXCEPTION 'model_invocation_binding_conflict';
  END IF;
  evidence:=load_settled_model_invocation_v1(p_job,p_attempt,p_reservation,p_hash,'question.generate');
  SELECT * INTO g FROM ai_generations WHERE id=p_generation FOR UPDATE;
  IF NOT FOUND OR g.job_id<>p_job OR g.job_attempt<>p_attempt OR g.task_type<>'question.generate'
    OR g.provider IS DISTINCT FROM evidence->>'provider' OR g.model IS DISTINCT FROM evidence->>'model' THEN
    RAISE EXCEPTION 'model_invocation_audit_mismatch';
  END IF;
  usage:=evidence->'usage';
  RETURN finish_question_generation_audit_v1(p_job,p_attempt,p_generation,p_usage,p_status,p_schema_valid,p_grounded,
    (usage->>'inputTokens')::integer,(usage->>'cachedTokens')::integer,(usage->>'outputTokens')::integer,
    (usage->>'cost')::numeric,usage->>'currency',p_latency,evidence->>'requestId',p_error,usage->'unitRates');
END;
$$;
REVOKE ALL ON FUNCTION finish_bound_question_generation_v1(uuid,integer,uuid,text,uuid,uuid,text,boolean,boolean,integer,text) FROM PUBLIC;
