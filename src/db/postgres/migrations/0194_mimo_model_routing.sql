-- MiMo prices are ordinary API estimates used for budget controls, not Token Plan invoices.
-- Source: https://mimo.mi.com/models/zh-CN/mimo-v2.6-pro (2026-10-12).
-- Preserve operator changes and intentionally disabled existing policies.
INSERT INTO ai_model_budget_policies(provider,model,task_type,enabled,max_input_tokens,max_output_tokens,unit_rates)
SELECT 'mimo','mimo-v2.6-pro',task,true,110000,8192,
 '{"schemaVersion":1,"basis":"rate_calculated","rounding":"ceil_6","version":"mimo-v2.6-pro-cny-estimate-20261012","inputPerMillion":"3","cachedInputPerMillion":"0.025","outputPerMillion":"6"}'::jsonb
FROM unnest(ARRAY['question.generate','question.validate','flashcards.generate','explanation.generate']) task
ON CONFLICT(provider,model,task_type) DO NOTHING;

CREATE OR REPLACE FUNCTION save_admin_ai_routing_v1(p_base_version integer,p_routing jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE target jsonb; name text; next_version integer;
BEGIN
  IF p_base_version IS NULL OR p_base_version<0 OR p_base_version>=2147483647
    OR jsonb_typeof(p_routing) IS DISTINCT FROM 'object'
    OR NOT (p_routing ?& ARRAY['primary','fallback'])
    OR (p_routing - ARRAY['primary','fallback']) <> '{}'::jsonb THEN
    RAISE EXCEPTION 'invalid_admin_ai_routing';
  END IF;
  FOREACH name IN ARRAY ARRAY['primary','fallback'] LOOP
    target:=p_routing->name;
    IF jsonb_typeof(target) IS DISTINCT FROM 'object'
      OR NOT (target ?& ARRAY['provider','baseUrl','model'])
      OR (target - ARRAY['provider','baseUrl','model']) <> '{}'::jsonb
      OR jsonb_typeof(target->'model') IS DISTINCT FROM 'string'
      OR (target->>'model') !~ '^[A-Za-z0-9][A-Za-z0-9_./:-]{0,159}$'
      OR jsonb_typeof(target->'baseUrl') IS DISTINCT FROM 'string'
      OR jsonb_typeof(target->'provider') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'invalid_admin_ai_routing';
    END IF;
    IF NOT (
      (target->>'provider'='minimax' AND target->>'baseUrl' IN ('https://api.minimaxi.com/v1','https://api.minimax.io/v1','https://api.minimax.cn/v1'))
      OR (target->>'provider'='volcano' AND target->>'baseUrl' IN ('https://ark.cn-beijing.volces.com/api/v3','https://ark.cn-beijing.volces.com/api/plan/v3'))
      OR (target->>'provider'='mimo' AND target->>'baseUrl' IN ('https://api.xiaomimimo.com/v1','https://token-plan-cn.xiaomimimo.com/v1','https://token-plan-sgp.xiaomimimo.com/v1','https://token-plan-ams.xiaomimimo.com/v1'))
    ) THEN
      RAISE EXCEPTION 'invalid_admin_ai_routing';
    END IF;
  END LOOP;
  IF p_routing->'primary'->>'provider'=p_routing->'fallback'->>'provider' THEN RAISE EXCEPTION 'invalid_admin_ai_routing'; END IF;
  IF p_base_version=0 THEN
    INSERT INTO admin_ai_settings(singleton,version,routing) VALUES(true,1,p_routing)
      ON CONFLICT(singleton) DO NOTHING RETURNING version INTO next_version;
  ELSE
    UPDATE admin_ai_settings SET version=version+1,routing=p_routing,updated_at=clock_timestamp()
      WHERE singleton AND version=p_base_version RETURNING version INTO next_version;
  END IF;
  IF next_version IS NULL THEN RAISE EXCEPTION 'admin_ai_version_conflict'; END IF;
  RETURN next_version;
END;
$$;
REVOKE ALL ON FUNCTION save_admin_ai_routing_v1(integer,jsonb) FROM PUBLIC;
