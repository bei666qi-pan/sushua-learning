-- Keep the original paid receipt immutable; only the active lease may replay its exact staged result.
CREATE OR REPLACE FUNCTION guard_bound_generation_receipt() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r ai_budget_reservations%ROWTYPE; u jsonb;
BEGIN
  SELECT * INTO r FROM ai_budget_reservations WHERE audit_generation_id=OLD.id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  u:=r.receipt->'usage';
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.workspace_id IS DISTINCT FROM r.workspace_id
    OR NEW.job_id IS DISTINCT FROM r.job_id OR (NEW.job_attempt IS DISTINCT FROM r.job_attempt AND NOT (
      NEW.job_attempt>r.job_attempt AND EXISTS(
       SELECT 1 FROM learning_batches b JOIN jobs j ON j.id=b.job_id
       WHERE b.job_id=r.job_id AND b.generation_id=NEW.id
        AND b.generated_result->'invocation'->>'reservationId'=r.id::text
        AND j.state='running' AND j.attempt=NEW.job_attempt AND j.timeout_at>clock_timestamp()
      )))
    OR NEW.task_type::text IS DISTINCT FROM r.task_type OR NEW.provider IS DISTINCT FROM r.provider
    OR NEW.model IS DISTINCT FROM r.model THEN RAISE EXCEPTION 'bound_model_receipt_mismatch'; END IF;
  IF NEW.cost IS NOT NULL OR NEW.status NOT IN ('queued','running') THEN
    IF NEW.cost IS DISTINCT FROM r.actual_cost OR NEW.currency IS DISTINCT FROM u->>'currency'
      OR NEW.input_tokens IS DISTINCT FROM (u->>'inputTokens')::integer
      OR NEW.cached_tokens IS DISTINCT FROM (u->>'cachedTokens')::integer
      OR NEW.output_tokens IS DISTINCT FROM (u->>'outputTokens')::integer
      OR NEW.provider_request_id IS DISTINCT FROM r.provider_request_id THEN
      RAISE EXCEPTION 'bound_model_receipt_mismatch';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION guard_bound_generation_receipt() FROM PUBLIC;
