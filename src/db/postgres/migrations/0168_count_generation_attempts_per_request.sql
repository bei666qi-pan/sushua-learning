-- A provider fallback is another billable model invocation, so it continues to
-- consume token and cost limits. It is still the same frozen question-generation
-- request and must consume the planned question-attempt allowance only once.
CREATE OR REPLACE FUNCTION reserve_model_budget_v2(p_job uuid,p_attempt integer,p_id uuid,p_provider text,p_model text,p_task text,p_input_hash text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE p learning_preparations%ROWTYPE; reserved uuid; tokens bigint; cost numeric; attempts integer;
BEGIN
 PERFORM 1 FROM jobs WHERE id=p_job FOR UPDATE;
 SELECT lp.* INTO p FROM learning_batches b JOIN learning_preparations lp ON lp.id=b.preparation_id WHERE b.job_id=p_job FOR UPDATE OF lp;
 reserved:=reserve_model_budget_before_preparation_v2(p_job,p_attempt,p_id,p_provider,p_model,p_task,p_input_hash);
 IF reserved IS NULL OR p.plan_snapshot IS NULL THEN RETURN reserved; END IF;
 SELECT coalesce(sum(CASE WHEN r.state='settled' THEN (r.receipt->'usage'->>'inputTokens')::bigint+(r.receipt->'usage'->>'outputTokens')::bigint ELSE r.max_input_tokens::bigint+r.max_output_tokens END),0),coalesce(sum(coalesce(r.actual_cost,r.reserved_cost)),0)
 INTO tokens,cost FROM ai_budget_reservations r JOIN learning_batches b ON b.job_id=r.job_id WHERE b.preparation_id=p.id AND r.state<>'released';
 SELECT coalesce(sum(requested_count),0) INTO attempts FROM (
  SELECT DISTINCT q.job_id,q.requested_count
  FROM question_generation_requests q
  JOIN learning_batches b ON b.job_id=q.job_id
  WHERE b.preparation_id=p.id
    AND EXISTS(SELECT 1 FROM ai_budget_reservations r WHERE r.job_id=q.job_id AND r.task_type='question.generate' AND r.state<>'released')
 ) frozen_requests;
 IF tokens>(p.plan_snapshot->>'maxTokens')::bigint OR cost>(p.plan_snapshot->>'maxCostFen')::numeric/100 OR attempts>(p.plan_snapshot->>'maxAttempts')::integer THEN RAISE EXCEPTION 'preparation_budget_exceeded' USING ERRCODE='P2001'; END IF;
 RETURN reserved;
EXCEPTION WHEN SQLSTATE 'P2001' THEN RETURN NULL;
END $$;
