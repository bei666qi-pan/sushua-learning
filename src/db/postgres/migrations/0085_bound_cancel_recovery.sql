-- Durable counterpart of the Worker cancellation finalizer. Redelivery may
-- cancel a Job without re-entering its handler, so close prior paid work in
-- the same transaction before the state change becomes visible.
CREATE FUNCTION close_bound_generation_on_job_cancel() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE invocation record;
BEGIN
  FOR invocation IN
    SELECT r.id,r.input_hash,r.audit_generation_id,g.started_at
    FROM ai_budget_reservations r
    JOIN ai_generations g ON g.id=r.audit_generation_id AND g.workspace_id=r.workspace_id
    WHERE r.job_id=OLD.id AND r.workspace_id=OLD.workspace_id
      AND r.job_attempt=OLD.attempt AND r.task_type='question.generate'
      AND r.state='settled' AND g.status='running'
    ORDER BY r.id
  LOOP
    PERFORM finish_bound_question_generation_v1(
      OLD.id,OLD.attempt,invocation.id,invocation.input_hash,
      invocation.audit_generation_id,invocation.audit_generation_id,
      'cancelled',false,false,
      LEAST(2147483647,GREATEST(0,EXTRACT(EPOCH FROM (clock_timestamp()-invocation.started_at))*1000))::integer,
      'question_generation_cancelled');
  END LOOP;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION close_bound_generation_on_job_cancel() FROM PUBLIC;
CREATE TRIGGER close_bound_generation_on_job_cancel
BEFORE UPDATE OF state ON jobs FOR EACH ROW
WHEN (OLD.type='question.generate' AND OLD.state='cancel_requested' AND NEW.state='cancelled')
EXECUTE FUNCTION close_bound_generation_on_job_cancel();
