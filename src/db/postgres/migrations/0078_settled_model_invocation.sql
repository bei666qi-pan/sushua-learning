-- Evidence for a currently authorized Worker, not a general financial reader.
-- A later audit write must recheck this binding in its own transaction.
CREATE FUNCTION load_settled_model_invocation_v1(p_job uuid,p_attempt integer,p_id uuid,p_input_hash text,p_task text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r ai_budget_reservations%ROWTYPE;
BEGIN
  SELECT b.* INTO r FROM ai_budget_reservations b
    JOIN jobs j ON j.id=b.job_id AND j.workspace_id=b.workspace_id
    JOIN workspaces w ON w.id=b.workspace_id
    JOIN workspace_members m ON m.workspace_id=w.id AND m.learner_id=b.learner_id
    JOIN question_generation_requests q ON q.job_id=j.id AND q.workspace_id=j.workspace_id
  WHERE b.id=p_id AND b.job_id=p_job AND b.job_attempt=p_attempt
    AND b.input_hash=p_input_hash AND b.task_type=p_task
    AND b.state='settled' AND b.receipt IS NOT NULL
    AND j.type='question.generate' AND j.state='running' AND j.attempt=p_attempt
    AND j.learner_id=b.learner_id AND j.timeout_at>clock_timestamp()
    AND w.deleted_at IS NULL AND m.role IN ('owner','editor')
    AND q.ai_consent='{"generation":true,"independentValidation":true}'::jsonb
    AND q.ai_consented_at IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'model_invocation_unavailable'; END IF;
  RETURN jsonb_build_object('schemaVersion',1,'reservationId',r.id,'inputHash',r.input_hash,
    'provider',r.provider,'model',r.model,'taskType',r.task_type,'usage',r.receipt->'usage')
    || CASE WHEN r.provider_request_id IS NULL THEN '{}'::jsonb
      ELSE jsonb_build_object('requestId',r.provider_request_id) END;
END;
$$;
REVOKE ALL ON FUNCTION load_settled_model_invocation_v1(uuid,integer,uuid,text,text) FROM PUBLIC;
