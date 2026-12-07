ALTER TABLE ai_budget_reservations ADD COLUMN audit_generation_id uuid;
ALTER TABLE ai_budget_reservations ADD CONSTRAINT model_invocation_audit_fk
  FOREIGN KEY(workspace_id,audit_generation_id) REFERENCES ai_generations(workspace_id,id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX model_invocation_audit_unique ON ai_budget_reservations(audit_generation_id)
  WHERE audit_generation_id IS NOT NULL;

CREATE FUNCTION protect_model_invocation_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.audit_generation_id IS NOT NULL AND NEW.audit_generation_id IS DISTINCT FROM OLD.audit_generation_id THEN
    RAISE EXCEPTION 'model_invocation_binding_immutable';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION protect_model_invocation_audit() FROM PUBLIC;
CREATE TRIGGER protect_model_invocation_audit BEFORE UPDATE OF audit_generation_id ON ai_budget_reservations
  FOR EACH ROW EXECUTE FUNCTION protect_model_invocation_audit();

-- This records provenance, not a second charge and not permission to publish.
-- Existing legacy audit input_hash has a different meaning and is not rewritten.
CREATE FUNCTION bind_settled_model_invocation_v1(p_job uuid,p_attempt integer,p_id uuid,p_hash text,p_generation uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE evidence jsonb; g ai_generations%ROWTYPE; prior uuid;
BEGIN
  PERFORM 1 FROM jobs WHERE id=p_job FOR UPDATE;
  SELECT audit_generation_id INTO prior FROM ai_budget_reservations WHERE id=p_id FOR UPDATE;
  evidence:=load_settled_model_invocation_v1(p_job,p_attempt,p_id,p_hash,'question.generate');
  SELECT * INTO g FROM ai_generations WHERE id=p_generation FOR UPDATE;
  IF NOT FOUND OR g.job_id<>p_job OR g.job_attempt<>p_attempt OR g.task_type<>'question.generate'
    OR g.status<>'running' OR g.provider IS DISTINCT FROM evidence->>'provider'
    OR g.model IS DISTINCT FROM evidence->>'model' THEN
    RAISE EXCEPTION 'model_invocation_audit_mismatch';
  END IF;
  IF prior IS NOT NULL AND prior<>p_generation THEN RAISE EXCEPTION 'model_invocation_binding_conflict'; END IF;
  UPDATE ai_budget_reservations SET audit_generation_id=p_generation WHERE id=p_id;
  RETURN evidence || jsonb_build_object('generationId',p_generation);
END;
$$;
REVOKE ALL ON FUNCTION bind_settled_model_invocation_v1(uuid,integer,uuid,text,uuid) FROM PUBLIC;
