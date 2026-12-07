-- Return only the policy already paid-for by this reservation, never the
-- mutable current policy. No source content, credentials or global balances.
CREATE FUNCTION load_model_budget_policy_v1(p_job uuid,p_attempt integer,p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r ai_budget_reservations%ROWTYPE;
BEGIN
  SELECT b.* INTO r FROM ai_budget_reservations b JOIN jobs j ON j.id=b.job_id AND j.workspace_id=b.workspace_id
    WHERE b.id=p_id AND b.job_id=p_job AND b.job_attempt=p_attempt AND b.state='reserved'
    AND j.type='question.generate' AND j.learner_id=b.learner_id
    AND j.state='running' AND j.attempt=p_attempt AND j.timeout_at>clock_timestamp();
  IF NOT FOUND THEN RAISE EXCEPTION 'model_budget_reservation_unavailable'; END IF;
  IF NOT EXISTS(SELECT 1 FROM workspaces w JOIN workspace_members m ON m.workspace_id=w.id
    WHERE w.id=r.workspace_id AND w.deleted_at IS NULL AND m.learner_id=r.learner_id AND m.role IN ('owner','editor')) THEN
    RAISE EXCEPTION 'model_budget_workspace_unavailable';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM question_generation_requests WHERE job_id=r.job_id AND workspace_id=r.workspace_id
    AND ai_consent='{"generation":true,"independentValidation":true}'::jsonb AND ai_consented_at IS NOT NULL) THEN
    RAISE EXCEPTION 'external_ai_consent_required';
  END IF;
  RETURN jsonb_build_object('schemaVersion',1,'reservationId',r.id,'provider',r.provider,'model',r.model,
    'taskType',r.task_type,'maxInputTokens',r.max_input_tokens,'maxOutputTokens',r.max_output_tokens,
    'currency','CNY','unitRates',r.unit_rates);
END;
$$;
REVOKE ALL ON FUNCTION load_model_budget_policy_v1(uuid,integer,uuid) FROM PUBLIC;
