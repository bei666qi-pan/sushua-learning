-- Failed closure of prior paid validation is allowed during cancellation;
-- agreement and all active-processing evidence reads retain their old guards.
CREATE OR REPLACE FUNCTION finish_bound_independent_check_v1(
  p_job uuid,p_attempt integer,p_reservation uuid,p_hash text,p_audit uuid,p_outcome text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE bound_id uuid; evidence jsonb; usage jsonb; g ai_generations%ROWTYPE;
BEGIN
  PERFORM 1 FROM jobs WHERE id=p_job FOR UPDATE;
  SELECT audit_generation_id INTO bound_id FROM ai_budget_reservations WHERE id=p_reservation FOR UPDATE;
  IF bound_id IS NULL OR bound_id IS DISTINCT FROM p_audit THEN RAISE EXCEPTION 'model_invocation_binding_conflict'; END IF;
  IF p_outcome='failed' AND EXISTS(SELECT 1 FROM jobs WHERE id=p_job AND state='cancel_requested') THEN
    SELECT jsonb_build_object('provider',r.provider,'model',r.model,'requestId',r.provider_request_id,'usage',r.receipt->'usage')
      INTO evidence FROM ai_budget_reservations r JOIN jobs j ON j.id=r.job_id AND j.workspace_id=r.workspace_id
      WHERE r.id=p_reservation AND r.job_id=p_job AND r.job_attempt=p_attempt AND r.input_hash=p_hash
        AND r.audit_generation_id=p_audit AND r.task_type='question.validate' AND r.state='settled' AND r.receipt IS NOT NULL
        AND j.type='question.generate' AND j.state='cancel_requested' AND j.attempt=p_attempt AND j.learner_id=r.learner_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'model_invocation_unavailable'; END IF;
  ELSE
    evidence:=load_settled_model_invocation_v1(p_job,p_attempt,p_reservation,p_hash,'question.validate');
  END IF;
  SELECT * INTO g FROM ai_generations WHERE id=p_audit FOR UPDATE;
  IF NOT FOUND OR g.job_id<>p_job OR g.job_attempt<>p_attempt OR g.task_type<>'question.validate'
    OR g.provider IS DISTINCT FROM evidence->>'provider' OR g.model IS DISTINCT FROM evidence->>'model' THEN
    RAISE EXCEPTION 'model_invocation_audit_mismatch';
  END IF;
  usage:=evidence->'usage';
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

CREATE OR REPLACE FUNCTION close_bound_generation_on_job_cancel() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE invocation record;
BEGIN
  FOR invocation IN
    SELECT r.id,r.input_hash,r.audit_generation_id,r.task_type,g.started_at
    FROM ai_budget_reservations r
    JOIN ai_generations g ON g.id=r.audit_generation_id AND g.workspace_id=r.workspace_id
    WHERE r.job_id=OLD.id AND r.workspace_id=OLD.workspace_id
      AND r.job_attempt=OLD.attempt AND r.task_type IN ('question.generate','question.validate')
      AND r.state='settled' AND g.status='running'
    ORDER BY r.id
  LOOP
    IF invocation.task_type='question.validate' THEN
      PERFORM finish_bound_independent_check_v1(OLD.id,OLD.attempt,invocation.id,
        invocation.input_hash,invocation.audit_generation_id,'failed');
    ELSE
      PERFORM finish_bound_question_generation_v1(
        OLD.id,OLD.attempt,invocation.id,invocation.input_hash,
        invocation.audit_generation_id,invocation.audit_generation_id,
        'cancelled',false,false,
        LEAST(2147483647,GREATEST(0,EXTRACT(EPOCH FROM (clock_timestamp()-invocation.started_at))*1000))::integer,
        'question_generation_cancelled');
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION close_bound_generation_on_job_cancel() FROM PUBLIC;
