-- Legacy and new audit writers share this invariant once provenance is bound.
CREATE FUNCTION guard_bound_generation_receipt() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r ai_budget_reservations%ROWTYPE; u jsonb;
BEGIN
  SELECT * INTO r FROM ai_budget_reservations WHERE audit_generation_id=OLD.id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  u:=r.receipt->'usage';
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.workspace_id IS DISTINCT FROM r.workspace_id
    OR NEW.job_id IS DISTINCT FROM r.job_id OR NEW.job_attempt IS DISTINCT FROM r.job_attempt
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
CREATE TRIGGER guard_bound_generation_receipt BEFORE UPDATE ON ai_generations
  FOR EACH ROW EXECUTE FUNCTION guard_bound_generation_receipt();

CREATE FUNCTION guard_bound_usage_receipt() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r ai_budget_reservations%ROWTYPE; u jsonb;
BEGIN
  IF TG_OP='UPDATE' THEN
    SELECT * INTO r FROM ai_budget_reservations WHERE audit_generation_id=OLD.generation_id;
    IF FOUND AND NEW.generation_id IS DISTINCT FROM OLD.generation_id THEN
      RAISE EXCEPTION 'bound_model_receipt_mismatch';
    END IF;
  END IF;
  SELECT * INTO r FROM ai_budget_reservations WHERE audit_generation_id=NEW.generation_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  u:=r.receipt->'usage';
  IF NEW.workspace_id IS DISTINCT FROM r.workspace_id OR NEW.learner_id IS DISTINCT FROM r.learner_id
    OR NEW.task_type::text IS DISTINCT FROM r.task_type OR NEW.provider IS DISTINCT FROM r.provider
    OR NEW.model IS DISTINCT FROM r.model OR NEW.cost IS DISTINCT FROM r.actual_cost
    OR NEW.currency IS DISTINCT FROM u->>'currency' OR NEW.unit_rates IS DISTINCT FROM u->'unitRates'
    OR NEW.input_tokens IS DISTINCT FROM (u->>'inputTokens')::integer
    OR NEW.cached_tokens IS DISTINCT FROM (u->>'cachedTokens')::integer
    OR NEW.output_tokens IS DISTINCT FROM (u->>'outputTokens')::integer THEN
    RAISE EXCEPTION 'bound_model_receipt_mismatch';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION guard_bound_usage_receipt() FROM PUBLIC;
CREATE TRIGGER guard_bound_usage_receipt BEFORE INSERT OR UPDATE ON ai_usage
  FOR EACH ROW EXECUTE FUNCTION guard_bound_usage_receipt();
