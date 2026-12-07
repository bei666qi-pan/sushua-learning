-- Historical reservations remain unbound: never infer their source payload.
ALTER TABLE ai_budget_reservations ADD COLUMN input_hash text
  CHECK (input_hash IS NULL OR input_hash ~ '^[a-f0-9]{64}$');

CREATE FUNCTION protect_model_budget_input_hash() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
  IF OLD.input_hash IS NOT NULL AND NEW.input_hash IS DISTINCT FROM OLD.input_hash THEN
    RAISE EXCEPTION 'model_budget_input_immutable';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION protect_model_budget_input_hash() FROM PUBLIC;
CREATE TRIGGER protect_model_budget_input_hash BEFORE UPDATE OF input_hash
  ON ai_budget_reservations FOR EACH ROW EXECUTE FUNCTION protect_model_budget_input_hash();

CREATE FUNCTION reserve_model_budget_v2(p_job uuid,p_attempt integer,p_id uuid,p_provider text,p_model text,p_task text,p_input_hash text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE existing_hash text; reserved_id uuid;
BEGIN
  IF p_input_hash IS NULL OR p_input_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'invalid_model_budget_input_hash';
  END IF;
  -- Same lock order as v1: Job, reservation, accounts. Serializes creation and
  -- legacy-null detection before v1 can return an existing reservation.
  PERFORM 1 FROM jobs WHERE id=p_job FOR UPDATE;
  SELECT input_hash INTO existing_hash FROM ai_budget_reservations WHERE id=p_id FOR UPDATE;
  IF FOUND THEN
    IF existing_hash IS NULL THEN RAISE EXCEPTION 'model_budget_input_unavailable'; END IF;
    IF existing_hash<>p_input_hash THEN RAISE EXCEPTION 'model_budget_input_conflict'; END IF;
  END IF;
  reserved_id:=reserve_model_budget_v1(p_job,p_attempt,p_id,p_provider,p_model,p_task);
  IF reserved_id IS NULL THEN RETURN NULL; END IF;
  UPDATE ai_budget_reservations SET input_hash=p_input_hash
    WHERE id=reserved_id AND (input_hash IS NULL OR input_hash=p_input_hash);
  IF NOT FOUND THEN RAISE EXCEPTION 'model_budget_input_conflict'; END IF;
  RETURN reserved_id;
END;
$$;
REVOKE ALL ON FUNCTION reserve_model_budget_v2(uuid,integer,uuid,text,text,text,text) FROM PUBLIC;

CREATE FUNCTION load_model_budget_policy_v2(p_job uuid,p_attempt integer,p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE policy jsonb; bound_hash text;
BEGIN
  policy:=load_model_budget_policy_v1(p_job,p_attempt,p_id);
  SELECT input_hash INTO bound_hash FROM ai_budget_reservations WHERE id=p_id;
  IF bound_hash IS NULL THEN RAISE EXCEPTION 'model_budget_input_unavailable'; END IF;
  RETURN policy || jsonb_build_object('inputHash',bound_hash);
END;
$$;
REVOKE ALL ON FUNCTION load_model_budget_policy_v2(uuid,integer,uuid) FROM PUBLIC;
