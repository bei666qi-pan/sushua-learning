-- Snapshot hint execution before sending either model call.
CREATE OR REPLACE FUNCTION snapshot_model_execution_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  SELECT execution_options INTO NEW.execution_options FROM ai_model_budget_policies
   WHERE provider=NEW.provider AND model=NEW.model AND task_type=NEW.task_type FOR SHARE;
  NEW.execution_options:=coalesce(NEW.execution_options,'{}');
  -- The database resolves the purpose from the authorized job, never client input.
  -- Keep the full budget reservation; only the execution mode becomes direct.
  IF NEW.task_type='explanation.generate' AND NEW.provider='volcano'
   AND NEW.model ~* '^deepseek-v4[.-]1-flash(-|$)'
   AND EXISTS(SELECT 1 FROM learning_assists l WHERE l.job_id=NEW.job_id
    AND l.workspace_id=NEW.workspace_id AND l.learner_id=NEW.learner_id AND l.mode='hint') THEN
   NEW.execution_options:=jsonb_build_object('thinking','disabled','effort',coalesce(NEW.execution_options->>'effort','low'));
  END IF;
 ELSIF NEW.execution_options IS DISTINCT FROM OLD.execution_options THEN RAISE EXCEPTION 'model_execution_immutable'; END IF;
 RETURN NEW;
END $$;
