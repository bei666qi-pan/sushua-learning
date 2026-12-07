-- Unified budget policy. Defaults preserve enforcement until an operator switches it.
CREATE TABLE budget_policy (
 id boolean PRIMARY KEY DEFAULT true CHECK(id),
 mode text NOT NULL DEFAULT 'enforce' CHECK(mode IN ('enforce','observe')),
 version integer NOT NULL DEFAULT 0 CHECK(version>=0)
);
INSERT INTO budget_policy(id) VALUES(true);
CREATE TABLE budget_threshold_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 source text NOT NULL,
 scope_key text NOT NULL,
 reservation_key text NOT NULL,
 observed numeric NOT NULL,
 threshold numeric NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(source,scope_key,reservation_key)
);
CREATE INDEX budget_threshold_events_time ON budget_threshold_events(created_at);
REVOKE ALL ON budget_policy,budget_threshold_events FROM PUBLIC;
CREATE FUNCTION read_budget_mode_v1() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT jsonb_build_object('mode',mode,'version',version) FROM budget_policy WHERE id;
$$;
-- Only non-sensitive operating mode is public; writes and event data are restricted.
CREATE FUNCTION console_budget_mode_v1(p_mode text,p_version integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE old budget_policy%ROWTYPE;
BEGIN
 IF p_mode IS NULL OR p_mode NOT IN ('enforce','observe') OR p_version IS NULL OR p_version<0 THEN RAISE EXCEPTION 'invalid_budget_mode'; END IF;
 SELECT * INTO old FROM budget_policy WHERE id FOR UPDATE;
 IF old.version<>p_version THEN RAISE EXCEPTION 'budget_version_conflict'; END IF;
 UPDATE budget_policy SET mode=p_mode,version=version+1 WHERE id;
 INSERT INTO console_audit(action,target,details) VALUES('budget.mode','site',jsonb_build_object('before',old.mode,'after',p_mode,'version',old.version+1));
 RETURN read_budget_mode_v1();
END $$;
REVOKE ALL ON FUNCTION console_budget_mode_v1(text,integer) FROM PUBLIC;
CREATE FUNCTION budget_threshold_exceeded_v1(p_source text,p_scope text,p_reservation text,p_observed numeric,p_limit numeric)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE policy_mode text;
BEGIN
 SELECT mode INTO policy_mode FROM budget_policy WHERE id FOR SHARE;
 IF policy_mode IS NULL THEN RAISE EXCEPTION 'model_budget_not_configured'; END IF;
 IF p_observed<=p_limit THEN RETURN false; END IF;
 IF policy_mode='enforce' THEN RETURN true; END IF;
 INSERT INTO budget_threshold_events(source,scope_key,reservation_key,observed,threshold)
 VALUES(p_source,p_scope,p_reservation,p_observed,p_limit) ON CONFLICT DO NOTHING;
 RETURN false;
END $$;
REVOKE ALL ON FUNCTION budget_threshold_exceeded_v1(text,text,text,numeric,numeric) FROM PUBLIC;
CREATE FUNCTION console_budget_events_v1() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT jsonb_build_object('mode',read_budget_mode_v1(),'exceededLast24Hours',(SELECT count(*) FROM budget_threshold_events WHERE created_at>=now()-interval '24 hours'));
$$;
REVOKE ALL ON FUNCTION console_budget_events_v1() FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_budget_v1(text,numeric,integer)','EXECUTE') LOOP
 EXECUTE format('GRANT EXECUTE ON FUNCTION console_budget_mode_v1(text,integer) TO %I',r.rolname); END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_read_v1(text,integer,integer,text,text,uuid)','EXECUTE') LOOP
 EXECUTE format('GRANT EXECUTE ON FUNCTION console_budget_events_v1() TO %I',r.rolname); END LOOP;
END $$;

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
  SELECT * INTO j FROM jobs WHERE id = p_job AND type IN ('question.generate', 'flashcards.generate', 'learning.assist', 'question.answer', 'question.validate') AND state = 'running' FOR UPDATE;
  IF NOT FOUND OR j.attempt <> p_attempt OR j.learner_id IS NULL OR j.timeout_at IS NULL OR j.timeout_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'model_budget_job_not_running';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id
    WHERE w.id = j.workspace_id AND w.deleted_at IS NULL AND m.learner_id = j.learner_id AND m.role IN ('owner', 'editor')) THEN
    RAISE EXCEPTION 'model_budget_workspace_unavailable';
  END IF;
  IF NOT model_job_consent_v1(p_job) THEN RAISE EXCEPTION 'external_ai_consent_required'; END IF;
  IF NOT ((j.type = 'question.answer' AND p_task = 'question.validate') OR (j.type = 'question.validate' AND p_task = 'question.validate') OR (j.type = 'question.generate' AND p_task IN ('question.generate', 'question.validate')) OR (j.type = 'flashcards.generate' AND p_task = 'flashcards.generate') OR (j.type = 'learning.assist' AND p_task IN ('explanation.generate', 'question.validate'))) THEN RAISE EXCEPTION 'invalid_model_budget_task'; END IF;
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
  FOR l IN SELECT * FROM ai_budget_limits ORDER BY scope FOR SHARE LOOP
    IF l.scope IN ('learner', 'guest') AND l.scope <> person_scope THEN CONTINUE; END IF;
    k := CASE l.scope WHEN 'site' THEN 'site' WHEN 'learner' THEN j.learner_id::text WHEN 'guest' THEN j.learner_id::text WHEN 'function' THEN p_task ELSE j.id::text END;
    bucket := CASE WHEN l.scope = 'task' THEN '1970-01-01 00:00:00+00'::timestamptz ELSE day_start END;
    INSERT INTO ai_budget_accounts(scope, scope_key, bucket_start) VALUES (l.scope, k, bucket) ON CONFLICT DO NOTHING;
    SELECT * INTO a FROM ai_budget_accounts WHERE scope = l.scope AND scope_key = k AND bucket_start = bucket FOR UPDATE;
    IF budget_threshold_exceeded_v1('model.'||l.scope,k,p_id::text,a.reserved_cost+a.actual_cost+cap,l.limit_cost)
      OR (l.scope = 'task' AND requested_cost IS NOT NULL AND budget_threshold_exceeded_v1('model.task.cost',k,p_id::text,a.reserved_cost+a.actual_cost+cap,requested_cost)) THEN RETURN NULL; END IF;
    IF l.scope = 'task' AND requested_tokens IS NOT NULL AND budget_threshold_exceeded_v1('model.task.tokens',k,p_id::text,a.reserved_tokens+a.actual_tokens+cap_tokens,requested_tokens) THEN RETURN NULL; END IF;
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
    OR p_provider IS DISTINCT FROM 'baidu-ocr' OR p_product IS DISTINCT FROM 'general-basic'
    OR p_estimated_pages IS NULL OR p_estimated_pages NOT BETWEEN 1 AND 80 THEN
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
  IF budget_threshold_exceeded_v1('parse.site.pages','site',p_id::text,site_pages + p_estimated_pages,site_limit.max_pages_per_day)
    OR budget_threshold_exceeded_v1('parse.site.cost','site',p_id::text,site_cost + estimated_cost,site_limit.max_cost_per_day)
    OR budget_threshold_exceeded_v1('parse.person.pages',j.learner_id::text,p_id::text,learner_pages + p_estimated_pages,person_limit.max_pages_per_day)
    OR budget_threshold_exceeded_v1('parse.person.cost',j.learner_id::text,p_id::text,learner_cost + estimated_cost,person_limit.max_cost_per_day) THEN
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
CREATE OR REPLACE FUNCTION reserve_model_budget_v2(p_job uuid,p_attempt integer,p_id uuid,p_provider text,p_model text,p_task text,p_input_hash text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE p learning_preparations%ROWTYPE; reserved uuid; tokens bigint; cost numeric; attempts integer;
BEGIN
 PERFORM 1 FROM jobs WHERE id=p_job FOR UPDATE;
 SELECT lp.* INTO p FROM learning_batch_jobs h JOIN learning_preparations lp ON lp.id=h.preparation_id WHERE h.job_id=p_job FOR UPDATE OF lp;
 reserved:=reserve_model_budget_before_preparation_v2(p_job,p_attempt,p_id,p_provider,p_model,p_task,p_input_hash);
 IF reserved IS NULL OR p.plan_snapshot IS NULL THEN RETURN reserved; END IF;
 SELECT coalesce(sum(CASE WHEN r.state='settled' THEN (r.receipt->'usage'->>'inputTokens')::bigint+(r.receipt->'usage'->>'outputTokens')::bigint ELSE r.max_input_tokens::bigint+r.max_output_tokens END),0),coalesce(sum(coalesce(r.actual_cost,r.reserved_cost)),0)
 INTO tokens,cost FROM ai_budget_reservations r JOIN learning_batch_jobs h ON h.job_id=r.job_id WHERE h.preparation_id=p.id AND r.state<>'released';
 SELECT coalesce(sum(requested_count),0) INTO attempts FROM (
  SELECT DISTINCT q.job_id,q.requested_count
  FROM question_generation_requests q
  JOIN learning_batch_jobs h ON h.job_id=q.job_id
  WHERE h.preparation_id=p.id
    AND EXISTS(SELECT 1 FROM ai_budget_reservations r WHERE r.job_id=q.job_id AND r.task_type='question.generate' AND r.state<>'released')
 ) frozen_requests;
 IF budget_threshold_exceeded_v1('preparation.tokens',p.id::text,p_id::text,tokens,(p.plan_snapshot->>'maxTokens')::bigint) OR budget_threshold_exceeded_v1('preparation.cost',p.id::text,p_id::text,cost,(p.plan_snapshot->>'maxCostFen')::numeric/100) OR attempts>(p.plan_snapshot->>'maxAttempts')::integer THEN RAISE EXCEPTION 'preparation_budget_exceeded' USING ERRCODE='P2001'; END IF;
 RETURN reserved;
EXCEPTION WHEN SQLSTATE 'P2001' THEN RETURN NULL;
END $$;
