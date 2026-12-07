CREATE FUNCTION finish_bound_independent_check_v1(
  p_job uuid,p_attempt integer,p_reservation uuid,p_hash text,p_audit uuid,p_outcome text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE bound_id uuid; evidence jsonb; usage jsonb; g ai_generations%ROWTYPE;
BEGIN
  PERFORM 1 FROM jobs WHERE id=p_job FOR UPDATE;
  SELECT audit_generation_id INTO bound_id FROM ai_budget_reservations WHERE id=p_reservation FOR UPDATE;
  IF bound_id IS NULL OR bound_id IS DISTINCT FROM p_audit THEN RAISE EXCEPTION 'model_invocation_binding_conflict'; END IF;
  evidence:=load_settled_model_invocation_v1(p_job,p_attempt,p_reservation,p_hash,'question.validate');
  SELECT * INTO g FROM ai_generations WHERE id=p_audit FOR UPDATE;
  IF NOT FOUND OR g.job_id<>p_job OR g.job_attempt<>p_attempt OR g.task_type<>'question.validate'
    OR g.provider IS DISTINCT FROM evidence->>'provider' OR g.model IS DISTINCT FROM evidence->>'model' THEN
    RAISE EXCEPTION 'model_invocation_audit_mismatch';
  END IF;
  usage:=evidence->'usage';
  -- Legacy finish updates status before usage. Populate trusted receipt fields
  -- first so bound invariants hold throughout; all changes share one transaction.
  IF g.status='running' THEN
    UPDATE ai_generations SET input_tokens=(usage->>'inputTokens')::integer,
      cached_tokens=(usage->>'cachedTokens')::integer,output_tokens=(usage->>'outputTokens')::integer,
      cost=(usage->>'cost')::numeric,currency=usage->>'currency',provider_request_id=evidence->>'requestId'
      WHERE id=p_audit;
  END IF;
  PERFORM finish_independent_check_usage_v1(p_job,p_attempt,p_audit,p_outcome,evidence->>'requestId',
    (usage->>'inputTokens')::integer,(usage->>'cachedTokens')::integer,(usage->>'outputTokens')::integer,
    (usage->>'cost')::numeric,usage->>'currency',usage->'unitRates');
END;
$$;
REVOKE ALL ON FUNCTION finish_bound_independent_check_v1(uuid,integer,uuid,text,uuid,text) FROM PUBLIC;
