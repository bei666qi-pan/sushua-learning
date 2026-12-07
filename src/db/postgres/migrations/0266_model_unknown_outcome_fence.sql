-- Serialize identical logical calls on the existing job lock. An unresolved
-- reservation may have been billed, so neither a new attempt nor another
-- provider may send the same request until it is reconciled.
ALTER FUNCTION reserve_model_budget_v2(uuid,integer,uuid,text,text,text,text) RENAME TO reserve_model_budget_before_unknown_fence_v2;
CREATE FUNCTION reserve_model_budget_v2(p_job uuid,p_attempt integer,p_id uuid,p_provider text,p_model text,p_task text,p_hash text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 PERFORM 1 FROM jobs WHERE id=p_job FOR UPDATE;
 IF NOT EXISTS(SELECT 1 FROM ai_budget_reservations WHERE id=p_id) AND EXISTS(SELECT 1 FROM ai_budget_reservations r
   WHERE r.job_id=p_job AND r.id<>p_id AND r.task_type=p_task AND r.input_hash=p_hash AND r.state IN ('reserved','unknown')) THEN
  RAISE EXCEPTION 'model_outcome_unknown';
 END IF;
 RETURN reserve_model_budget_before_unknown_fence_v2(p_job,p_attempt,p_id,p_provider,p_model,p_task,p_hash);
END $$;
REVOKE ALL ON FUNCTION reserve_model_budget_v2(uuid,integer,uuid,text,text,text,text) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'reserve_model_budget_before_unknown_fence_v2(uuid,integer,uuid,text,text,text,text)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION reserve_model_budget_v2(uuid,integer,uuid,text,text,text,text) TO %I',r.rolname);
 END LOOP;
END $$;
