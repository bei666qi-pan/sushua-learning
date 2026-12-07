-- Record one receipt per independent invocation, atomically with its outcome.
CREATE FUNCTION finish_independent_check_usage_v1(
  p_job uuid,p_attempt integer,p_id uuid,p_outcome text,p_request text,
  p_input integer,p_cached integer,p_output integer,p_cost numeric,p_currency text,p_rates jsonb
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE g ai_generations%ROWTYPE; j jobs%ROWTYPE;
BEGIN
  IF p_input IS NULL OR p_input<0 OR p_cached IS NULL OR p_cached<0 OR p_cached>p_input
    OR p_output IS NULL OR p_output<0 OR p_cost IS NULL OR p_cost<0 OR p_cost>=100000000
    OR p_cost<>round(p_cost,6) OR p_currency IS NULL OR p_currency !~ '^[A-Z]{3}$'
    OR p_rates IS NULL OR jsonb_typeof(p_rates)<>'object' OR octet_length(p_rates::text)>2048 THEN
    RAISE EXCEPTION 'invalid_independent_usage';
  END IF;
  -- The existing function locks the claimed job and generation, checks attempt
  -- and Workspace, and rejects successful outcomes while cancel_requested.
  PERFORM finish_independent_check_v1(p_job,p_attempt,p_id,p_outcome,p_request);
  SELECT * INTO g FROM ai_generations WHERE id=p_id;
  SELECT * INTO j FROM jobs WHERE id=p_job;
  IF EXISTS(SELECT 1 FROM ai_usage WHERE workspace_id=g.workspace_id AND generation_id=g.id) THEN
    IF NOT EXISTS(SELECT 1 FROM ai_usage WHERE workspace_id=g.workspace_id AND generation_id=g.id
      AND learner_id IS NOT DISTINCT FROM j.learner_id AND provider=g.provider AND model=g.model
      AND task_type='question.validate' AND input_tokens=p_input AND cached_tokens=p_cached
      AND output_tokens=p_output AND cost=p_cost AND currency=p_currency AND unit_rates=p_rates) THEN
      RAISE EXCEPTION 'independent_usage_conflict';
    END IF;
    RETURN;
  END IF;
  UPDATE ai_generations SET input_tokens=p_input,cached_tokens=p_cached,output_tokens=p_output,
    cost=p_cost,currency=p_currency WHERE id=g.id;
  -- Reuse stable audit identity in this separate table for retry-safe inserts.
  INSERT INTO ai_usage(id,workspace_id,learner_id,generation_id,provider,model,task_type,
    input_tokens,cached_tokens,output_tokens,cost,currency,unit_rates,occurred_at)
  VALUES(g.id,g.workspace_id,j.learner_id,g.id,g.provider,g.model,'question.validate',
    p_input,p_cached,p_output,p_cost,p_currency,p_rates,clock_timestamp());
END;
$$;
REVOKE ALL ON FUNCTION finish_independent_check_usage_v1(uuid,integer,uuid,text,text,integer,integer,integer,numeric,text,jsonb) FROM PUBLIC;
