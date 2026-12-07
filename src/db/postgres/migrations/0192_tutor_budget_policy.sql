-- Reuse operator-approved review prices and caps. Existing tutor policies,
-- including policies intentionally disabled by an operator, remain authoritative.
INSERT INTO ai_model_budget_policies(provider,model,task_type,enabled,max_input_tokens,max_output_tokens,unit_rates)
SELECT provider,model,'explanation.generate',true,max_input_tokens,max_output_tokens,unit_rates
FROM ai_model_budget_policies
WHERE task_type='question.validate' AND enabled
ON CONFLICT(provider,model,task_type) DO NOTHING;

CREATE FUNCTION assert_tutor_budget_routing_v1(p_routing jsonb)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE target jsonb; slot text;
BEGIN
  FOREACH slot IN ARRAY ARRAY['primary','fallback'] LOOP
    target:=p_routing->slot;
    IF target IS NULL OR NOT EXISTS(
      SELECT 1 FROM ai_model_budget_policies
      WHERE provider=target->>'provider' AND model=target->>'model'
        AND task_type='explanation.generate' AND enabled
    ) THEN
      RAISE EXCEPTION 'tutor_budget_policy_missing';
    END IF;
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION assert_tutor_budget_routing_v1(jsonb) FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper
    AND has_function_privilege(rolname,'reserve_model_budget_v2(uuid,integer,uuid,text,text,text,text)','EXECUTE') LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION assert_tutor_budget_routing_v1(jsonb) TO %I',r.rolname);
  END LOOP;
END $$;

CREATE FUNCTION guard_tutor_budget_routing_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  PERFORM assert_tutor_budget_routing_v1(NEW.routing);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION guard_tutor_budget_routing_v1() FROM PUBLIC;
CREATE TRIGGER admin_ai_tutor_budget_guard
BEFORE INSERT OR UPDATE OF routing ON admin_ai_settings
FOR EACH ROW EXECUTE FUNCTION guard_tutor_budget_routing_v1();
