-- Cumulative preparation limits are enforced at the billable invocation boundary.
ALTER TABLE learning_batches ADD COLUMN review_reserved_tokens bigint NOT NULL DEFAULT 0;
ALTER TABLE learning_batches ADD COLUMN review_reserved_cost numeric NOT NULL DEFAULT 0;
ALTER FUNCTION reserve_model_budget_v2(uuid,integer,uuid,text,text,text,text) RENAME TO reserve_model_budget_before_preparation_v2;
CREATE FUNCTION reserve_model_budget_v2(p_job uuid,p_attempt integer,p_id uuid,p_provider text,p_model text,p_task text,p_input_hash text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE p learning_preparations%ROWTYPE; reserved uuid; tokens bigint; cost numeric; attempts integer; future_tokens bigint:=0; future_cost numeric:=0; check_policy ai_model_budget_policies%ROWTYPE; check_count integer;
BEGIN
 PERFORM 1 FROM jobs WHERE id=p_job FOR UPDATE;
 SELECT lp.* INTO p FROM learning_batches b JOIN learning_preparations lp ON lp.id=b.preparation_id WHERE b.job_id=p_job FOR UPDATE OF lp;
 reserved:=reserve_model_budget_before_preparation_v2(p_job,p_attempt,p_id,p_provider,p_model,p_task,p_input_hash);
 IF reserved IS NULL OR p.plan_snapshot IS NULL THEN RETURN reserved; END IF;
 SELECT coalesce(sum(CASE WHEN r.state='settled' THEN (r.receipt->'usage'->>'inputTokens')::bigint+(r.receipt->'usage'->>'outputTokens')::bigint ELSE r.max_input_tokens::bigint+r.max_output_tokens END),0),coalesce(sum(coalesce(r.actual_cost,r.reserved_cost)),0)
 INTO tokens,cost FROM ai_budget_reservations r JOIN learning_batches b ON b.job_id=r.job_id WHERE b.preparation_id=p.id AND r.state<>'released';
 SELECT coalesce(sum(q.requested_count),0) INTO attempts FROM ai_budget_reservations r JOIN question_generation_requests q ON q.job_id=r.job_id JOIN learning_batches b ON b.job_id=r.job_id WHERE b.preparation_id=p.id AND r.task_type='question.generate' AND r.state<>'released';
 IF p_task='question.generate' THEN
  SELECT * INTO check_policy FROM ai_model_budget_policies WHERE provider=p_provider AND model=p_model AND task_type='question.validate' AND enabled;
  IF NOT FOUND THEN RAISE EXCEPTION 'preparation_budget_exceeded' USING ERRCODE='P2001'; END IF;
  SELECT requested_count INTO check_count FROM question_generation_requests WHERE job_id=p_job;
  UPDATE learning_batches SET review_reserved_tokens=check_count*(check_policy.max_input_tokens::bigint+check_policy.max_output_tokens),
   review_reserved_cost=check_count*(check_policy.max_input_tokens*(check_policy.unit_rates->>'inputPerMillion')::numeric+check_policy.max_output_tokens*(check_policy.unit_rates->>'outputPerMillion')::numeric)/1000000 WHERE job_id=p_job;
 ELSIF p_task='question.validate' THEN
  -- Transfer one pre-authorized check into the invocation's durable reservation.
  SELECT * INTO check_policy FROM ai_model_budget_policies WHERE provider=p_provider AND model=p_model AND task_type='question.validate';
  UPDATE learning_batches SET review_reserved_tokens=greatest(0,review_reserved_tokens-check_policy.max_input_tokens::bigint-check_policy.max_output_tokens),
   review_reserved_cost=greatest(0,review_reserved_cost-(check_policy.max_input_tokens*(check_policy.unit_rates->>'inputPerMillion')::numeric+check_policy.max_output_tokens*(check_policy.unit_rates->>'outputPerMillion')::numeric)/1000000) WHERE job_id=p_job;
 END IF;
 SELECT coalesce(sum(b.review_reserved_tokens),0),coalesce(sum(b.review_reserved_cost),0) INTO future_tokens,future_cost FROM learning_batches b JOIN jobs j ON j.id=b.job_id WHERE b.preparation_id=p.id AND j.state IN ('running','queued');
 IF tokens+future_tokens>(p.plan_snapshot->>'maxTokens')::bigint OR cost+future_cost>(p.plan_snapshot->>'maxCostFen')::numeric/100 OR attempts>(p.plan_snapshot->>'maxAttempts')::integer THEN RAISE EXCEPTION 'preparation_budget_exceeded' USING ERRCODE='P2001'; END IF;
 RETURN reserved;
EXCEPTION WHEN SQLSTATE 'P2001' THEN RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION reserve_model_budget_v2(uuid,integer,uuid,text,text,text,text) FROM PUBLIC;
DO $$ DECLARE r record; BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'reserve_model_budget_before_preparation_v2(uuid,integer,uuid,text,text,text,text)','EXECUTE') LOOP
 EXECUTE format('GRANT EXECUTE ON FUNCTION reserve_model_budget_v2(uuid,integer,uuid,text,text,text,text) TO %I',r.rolname);
 EXECUTE format('REVOKE EXECUTE ON FUNCTION reserve_model_budget_before_preparation_v2(uuid,integer,uuid,text,text,text,text) FROM %I',r.rolname);
END LOOP; END $$;
