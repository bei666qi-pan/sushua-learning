-- Split per-person AI and parse caps: learner = registered, guest = anonymous.
-- Shared site / function / task limits stay unchanged. Claiming an account
-- moves the same learner onto the registered cap; historical guest spend stays put.
ALTER TABLE ai_budget_limits DROP CONSTRAINT ai_budget_limits_scope_check;
ALTER TABLE ai_budget_limits ADD CONSTRAINT ai_budget_limits_scope_check
  CHECK (scope IN ('site', 'learner', 'guest', 'function', 'task'));
ALTER TABLE ai_budget_accounts DROP CONSTRAINT ai_budget_accounts_scope_check;
ALTER TABLE ai_budget_accounts ADD CONSTRAINT ai_budget_accounts_scope_check
  CHECK (scope IN ('site', 'learner', 'guest', 'function', 'task'));
ALTER TABLE document_parse_limits DROP CONSTRAINT document_parse_limits_scope_check;
ALTER TABLE document_parse_limits ADD CONSTRAINT document_parse_limits_scope_check
  CHECK (scope IN ('site', 'learner', 'guest'));

INSERT INTO ai_budget_limits(scope, limit_cost, currency)
SELECT 'guest', limit_cost, currency FROM ai_budget_limits WHERE scope = 'learner'
ON CONFLICT DO NOTHING;
INSERT INTO document_parse_limits(scope, max_pages_per_day, max_cost_per_day, currency, version)
SELECT 'guest', max_pages_per_day, max_cost_per_day, currency, version
  FROM document_parse_limits WHERE scope = 'learner'
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION reserve_model_budget_v1(p_job uuid, p_attempt integer, p_id uuid, p_provider text, p_model text, p_task text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE j jobs%ROWTYPE; r ai_budget_reservations%ROWTYPE; policy ai_model_budget_policies%ROWTYPE;
  cap numeric; requested_cost numeric; requested_tokens numeric; cap_tokens bigint;
  day_start timestamptz; l record; k text; bucket timestamptz; a ai_budget_accounts%ROWTYPE;
  person_scope text;
BEGIN
  IF p_id IS NULL OR substring(p_id::text FROM 15 FOR 1) <> '7' OR p_attempt IS NULL OR p_attempt NOT BETWEEN 1 AND 10
    OR p_task IS NULL OR p_task NOT IN ('question.generate', 'question.validate', 'flashcards.generate', 'explanation.generate') THEN
    RAISE EXCEPTION 'invalid_model_budget_request';
  END IF;
  SELECT * INTO j FROM jobs WHERE id = p_job AND type IN ('question.generate', 'flashcards.generate', 'learning.assist', 'question.answer') AND state = 'running' FOR UPDATE;
  IF NOT FOUND OR j.attempt <> p_attempt OR j.learner_id IS NULL OR j.timeout_at IS NULL OR j.timeout_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'model_budget_job_not_running';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id
    WHERE w.id = j.workspace_id AND w.deleted_at IS NULL AND m.learner_id = j.learner_id AND m.role IN ('owner', 'editor')) THEN
    RAISE EXCEPTION 'model_budget_workspace_unavailable';
  END IF;
  IF NOT model_job_consent_v1(p_job) THEN RAISE EXCEPTION 'external_ai_consent_required'; END IF;
  IF NOT ((j.type = 'question.answer' AND p_task = 'question.validate') OR (j.type = 'question.generate' AND p_task IN ('question.generate', 'question.validate')) OR (j.type = 'flashcards.generate' AND p_task = 'flashcards.generate') OR (j.type = 'learning.assist' AND p_task IN ('explanation.generate', 'question.validate'))) THEN RAISE EXCEPTION 'invalid_model_budget_task'; END IF;
  SELECT * INTO r FROM ai_budget_reservations WHERE id = p_id FOR UPDATE;
  IF FOUND THEN
    IF r.job_id <> p_job OR r.job_attempt <> p_attempt OR r.provider IS DISTINCT FROM p_provider
      OR r.model IS DISTINCT FROM p_model OR r.task_type <> p_task OR r.state <> 'reserved' THEN
      RAISE EXCEPTION 'model_budget_reservation_conflict';
    END IF;
    RETURN r.id;
  END IF;
  SELECT * INTO policy FROM ai_model_budget_policies WHERE provider = p_provider AND model = p_model AND task_type = p_task AND enabled FOR SHARE;
  IF NOT FOUND OR (SELECT count(*) FROM ai_budget_limits) <> 5 THEN RAISE EXCEPTION 'model_budget_not_configured'; END IF;
  SELECT CASE WHEN user_id IS NOT NULL THEN 'learner' ELSE 'guest' END INTO person_scope FROM learners WHERE id = j.learner_id;
  IF person_scope IS NULL THEN RAISE EXCEPTION 'model_budget_job_not_running'; END IF;
  IF j.budget ? 'maxCostFen' THEN
    IF jsonb_typeof(j.budget->'maxCostFen') IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'invalid_model_budget_request'; END IF;
    requested_cost := (j.budget->>'maxCostFen')::numeric / 100;
    IF requested_cost < 0 THEN RAISE EXCEPTION 'invalid_model_budget_request'; END IF;
  END IF;
  IF j.budget ? 'maxTokens' THEN
    IF jsonb_typeof(j.budget->'maxTokens') IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'invalid_model_budget_request'; END IF;
    requested_tokens := (j.budget->>'maxTokens')::numeric;
    IF requested_tokens < 0 OR requested_tokens <> trunc(requested_tokens) OR requested_tokens > 9007199254740991 THEN
      RAISE EXCEPTION 'invalid_model_budget_request';
    END IF;
  END IF;
  cap_tokens := policy.max_input_tokens::bigint + policy.max_output_tokens::bigint;
  cap := ceil(policy.max_input_tokens::numeric * greatest((policy.unit_rates->>'inputPerMillion')::numeric,
    (policy.unit_rates->>'cachedInputPerMillion')::numeric) + policy.max_output_tokens::numeric * (policy.unit_rates->>'outputPerMillion')::numeric) / 1000000;
  IF cap >= 100000000 THEN RAISE EXCEPTION 'invalid_model_budget_cap'; END IF;
  day_start := date_trunc('day', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  -- Lock every limit row in name order, then skip the other identity's person account.
  FOR l IN SELECT * FROM ai_budget_limits ORDER BY scope FOR SHARE LOOP
    IF l.scope IN ('learner', 'guest') AND l.scope <> person_scope THEN CONTINUE; END IF;
    k := CASE l.scope WHEN 'site' THEN 'site' WHEN 'learner' THEN j.learner_id::text WHEN 'guest' THEN j.learner_id::text WHEN 'function' THEN p_task ELSE j.id::text END;
    bucket := CASE WHEN l.scope = 'task' THEN '1970-01-01 00:00:00+00'::timestamptz ELSE day_start END;
    INSERT INTO ai_budget_accounts(scope, scope_key, bucket_start) VALUES (l.scope, k, bucket) ON CONFLICT DO NOTHING;
    SELECT * INTO a FROM ai_budget_accounts WHERE scope = l.scope AND scope_key = k AND bucket_start = bucket FOR UPDATE;
    IF a.reserved_cost + a.actual_cost + cap > l.limit_cost
      OR (l.scope = 'task' AND requested_cost IS NOT NULL AND a.reserved_cost + a.actual_cost + cap > requested_cost) THEN RETURN NULL; END IF;
    IF l.scope = 'task' AND requested_tokens IS NOT NULL AND a.reserved_tokens + a.actual_tokens + cap_tokens > requested_tokens THEN RETURN NULL; END IF;
  END LOOP;
  INSERT INTO ai_budget_reservations(id, workspace_id, job_id, job_attempt, learner_id, provider, model, task_type, max_input_tokens, max_output_tokens, unit_rates, reserved_cost)
    VALUES (p_id, j.workspace_id, j.id, p_attempt, j.learner_id, p_provider, p_model, p_task, policy.max_input_tokens, policy.max_output_tokens, policy.unit_rates, cap);
  FOR l IN SELECT * FROM ai_budget_limits ORDER BY scope LOOP
    IF l.scope IN ('learner', 'guest') AND l.scope <> person_scope THEN CONTINUE; END IF;
    k := CASE l.scope WHEN 'site' THEN 'site' WHEN 'learner' THEN j.learner_id::text WHEN 'guest' THEN j.learner_id::text WHEN 'function' THEN p_task ELSE j.id::text END;
    bucket := CASE WHEN l.scope = 'task' THEN '1970-01-01 00:00:00+00'::timestamptz ELSE day_start END;
    UPDATE ai_budget_accounts SET reserved_cost = reserved_cost + cap, reserved_tokens = reserved_tokens + cap_tokens, calls = calls + 1
      WHERE scope = l.scope AND scope_key = k AND bucket_start = bucket;
    INSERT INTO ai_budget_reservation_accounts(workspace_id, reservation_id, scope, scope_key, bucket_start) VALUES (j.workspace_id, p_id, l.scope, k, bucket);
  END LOOP;
  RETURN p_id;
END;
$$;
REVOKE ALL ON FUNCTION reserve_model_budget_v1(uuid, integer, uuid, text, text, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION console_budget_v1(p_scope text, p_cost numeric, p_version integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v integer; old_cost numeric;
BEGIN
  IF p_scope IS NULL OR p_scope NOT IN ('site', 'learner', 'guest', 'function', 'task') OR p_cost IS NULL OR p_cost < 0 OR p_cost > 100000 OR p_version IS NULL OR p_version < 0 THEN RAISE EXCEPTION 'invalid_budget'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('console-budget:' || p_scope, 0));
  SELECT limit_cost INTO old_cost FROM ai_budget_limits WHERE scope = p_scope FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'budget_not_found'; END IF;
  SELECT version INTO v FROM console_budget_versions WHERE scope = p_scope; v := coalesce(v, 0);
  IF v <> p_version THEN RAISE EXCEPTION 'budget_version_conflict'; END IF;
  UPDATE ai_budget_limits SET limit_cost = p_cost WHERE scope = p_scope;
  INSERT INTO console_budget_versions VALUES (p_scope, v + 1) ON CONFLICT (scope) DO UPDATE SET version = excluded.version;
  INSERT INTO console_audit(action, target, details) VALUES ('budget.update', p_scope, jsonb_build_object('before', old_cost, 'after', p_cost, 'version', v + 1));
  RETURN jsonb_build_object('scope', p_scope, 'limitCost', p_cost, 'version', v + 1);
END;
$$;
REVOKE ALL ON FUNCTION console_budget_v1(text, numeric, integer) FROM PUBLIC;

CREATE OR REPLACE FUNCTION reserve_document_parse_v1(p_job uuid, p_attempt integer, p_id uuid, p_provider text, p_product text, p_estimated_pages integer)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  j jobs%ROWTYPE;
  existing document_parse_usage%ROWTYPE;
  pricing document_parse_pricing%ROWTYPE;
  site_limit document_parse_limits%ROWTYPE;
  person_limit document_parse_limits%ROWTYPE;
  l document_parse_limits%ROWTYPE;
  person_scope text;
  day_start timestamptz;
  estimated_cost numeric(14,6);
  site_pages numeric;
  site_cost numeric;
  learner_pages numeric;
  learner_cost numeric;
BEGIN
  IF p_id IS NULL OR substring(p_id::text FROM 15 FOR 1) <> '7'
    OR p_attempt IS NULL OR p_attempt NOT BETWEEN 1 AND 10
    OR p_provider IS DISTINCT FROM 'textin' OR p_product IS DISTINCT FROM 'xparse'
    OR p_estimated_pages IS NULL OR p_estimated_pages NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'invalid_document_parse_request';
  END IF;
  SELECT * INTO j FROM jobs WHERE id = p_job AND type = 'document.parse' AND state = 'running' FOR UPDATE;
  IF NOT FOUND OR j.attempt <> p_attempt OR j.learner_id IS NULL OR j.timeout_at IS NULL OR j.timeout_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'document_parse_job_not_running';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id
    WHERE w.id = j.workspace_id AND w.deleted_at IS NULL AND m.learner_id = j.learner_id AND m.role IN ('owner', 'editor')
  ) THEN
    RAISE EXCEPTION 'document_parse_workspace_unavailable';
  END IF;
  SELECT * INTO existing FROM document_parse_usage WHERE job_id = p_job AND job_attempt = p_attempt FOR UPDATE;
  IF FOUND THEN
    IF existing.id <> p_id OR existing.provider IS DISTINCT FROM p_provider OR existing.product IS DISTINCT FROM p_product
      OR existing.estimated_pages <> p_estimated_pages OR existing.state <> 'reserved' THEN
      RAISE EXCEPTION 'document_parse_reservation_conflict';
    END IF;
    RETURN existing.id;
  END IF;
  SELECT * INTO existing FROM document_parse_usage WHERE id = p_id FOR UPDATE;
  IF FOUND THEN
    IF existing.job_id <> p_job OR existing.job_attempt <> p_attempt OR existing.state <> 'reserved' THEN
      RAISE EXCEPTION 'document_parse_reservation_conflict';
    END IF;
    RETURN existing.id;
  END IF;
  SELECT CASE WHEN user_id IS NOT NULL THEN 'learner' ELSE 'guest' END INTO person_scope FROM learners WHERE id = j.learner_id;
  IF person_scope IS NULL THEN RAISE EXCEPTION 'document_parse_job_not_running'; END IF;
  SELECT * INTO pricing FROM document_parse_pricing WHERE provider = p_provider AND product = p_product FOR SHARE;
  IF (SELECT count(*) FROM document_parse_limits) <> 3 THEN RAISE EXCEPTION 'document_parse_not_configured'; END IF;
  FOR l IN SELECT * FROM document_parse_limits ORDER BY scope FOR SHARE LOOP
    IF l.scope = 'site' THEN site_limit := l;
    ELSIF l.scope = person_scope THEN person_limit := l;
    END IF;
  END LOOP;
  IF pricing.provider IS NULL OR site_limit.scope IS NULL OR person_limit.scope IS NULL THEN
    RAISE EXCEPTION 'document_parse_not_configured';
  END IF;
  estimated_cost := p_estimated_pages::numeric * pricing.price_per_page;
  day_start := date_trunc('day', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  PERFORM pg_advisory_xact_lock(hashtextextended('document-parse:' || day_start::text, 0));
  SELECT coalesce(sum(CASE WHEN state = 'settled' THEN billed_pages ELSE estimated_pages END), 0),
         coalesce(sum(CASE WHEN state = 'settled' THEN cost ELSE estimated_pages::numeric * unit_price END), 0)
    INTO site_pages, site_cost
    FROM document_parse_usage
    WHERE created_at >= day_start AND created_at < day_start + interval '1 day'
      AND state IN ('reserved', 'settled', 'unknown');
  SELECT coalesce(sum(CASE WHEN state = 'settled' THEN billed_pages ELSE estimated_pages END), 0),
         coalesce(sum(CASE WHEN state = 'settled' THEN cost ELSE estimated_pages::numeric * unit_price END), 0)
    INTO learner_pages, learner_cost
    FROM document_parse_usage
    WHERE learner_id = j.learner_id
      AND created_at >= day_start AND created_at < day_start + interval '1 day'
      AND state IN ('reserved', 'settled', 'unknown');
  IF site_pages + p_estimated_pages > site_limit.max_pages_per_day
    OR site_cost + estimated_cost > site_limit.max_cost_per_day
    OR learner_pages + p_estimated_pages > person_limit.max_pages_per_day
    OR learner_cost + estimated_cost > person_limit.max_cost_per_day THEN
    RETURN NULL;
  END IF;
  INSERT INTO document_parse_usage (
    id, workspace_id, job_id, job_attempt, learner_id, document_version_id,
    provider, product, parse_mode, state, estimated_pages, unit_price, created_at
  ) VALUES (
    p_id, j.workspace_id, p_job, p_attempt, j.learner_id, j.resource_id,
    p_provider, p_product, 'auto', 'reserved', p_estimated_pages, pricing.price_per_page, clock_timestamp()
  );
  RETURN p_id;
END;
$$;
REVOKE ALL ON FUNCTION reserve_document_parse_v1(uuid, integer, uuid, text, text, integer) FROM PUBLIC;

CREATE OR REPLACE FUNCTION console_parse_budget_v1(p_scope text, p_pages integer, p_cost numeric, p_version integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v integer; old_pages integer; old_cost numeric;
BEGIN
  IF p_scope IS NULL OR p_scope NOT IN ('site', 'learner', 'guest')
    OR p_pages IS NULL OR p_pages < 0 OR p_pages > 1000000
    OR p_cost IS NULL OR p_cost < 0 OR p_cost > 100000
    OR p_version IS NULL OR p_version < 0 THEN
    RAISE EXCEPTION 'invalid_parse_budget';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('console-parse-budget:' || p_scope, 0));
  SELECT version, max_pages_per_day, max_cost_per_day INTO v, old_pages, old_cost
    FROM document_parse_limits WHERE scope = p_scope FOR UPDATE;
  IF NOT FOUND THEN
    IF p_version <> 0 THEN RAISE EXCEPTION 'parse_budget_version_conflict'; END IF;
    INSERT INTO document_parse_limits(scope, max_pages_per_day, max_cost_per_day, version)
    VALUES (p_scope, p_pages, p_cost, 1);
    INSERT INTO console_audit(action, target, details)
    VALUES ('parse_budget.update', p_scope, jsonb_build_object('before', NULL, 'afterPages', p_pages, 'afterCost', p_cost, 'version', 1));
    RETURN jsonb_build_object('scope', p_scope, 'maxPagesPerDay', p_pages, 'maxCostPerDay', p_cost, 'version', 1);
  END IF;
  IF v <> p_version THEN RAISE EXCEPTION 'parse_budget_version_conflict'; END IF;
  UPDATE document_parse_limits SET max_pages_per_day = p_pages, max_cost_per_day = p_cost, version = v + 1 WHERE scope = p_scope;
  INSERT INTO console_audit(action, target, details)
  VALUES ('parse_budget.update', p_scope, jsonb_build_object('beforePages', old_pages, 'beforeCost', old_cost, 'afterPages', p_pages, 'afterCost', p_cost, 'version', v + 1));
  RETURN jsonb_build_object('scope', p_scope, 'maxPagesPerDay', p_pages, 'maxCostPerDay', p_cost, 'version', v + 1);
END;
$$;
REVOKE ALL ON FUNCTION console_parse_budget_v1(text, integer, numeric, integer) FROM PUBLIC;
