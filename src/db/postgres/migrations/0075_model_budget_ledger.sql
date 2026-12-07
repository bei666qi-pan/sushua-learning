-- Separate from the legacy workspace-bound budget_buckets. These global
-- accounts are service-only; public Workspace membership grants no visibility.
-- No default limits/rates: an operator must configure them before paid calls.
CREATE FUNCTION valid_model_budget_rates_v1(p jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $$
  SELECT coalesce(jsonb_typeof(p)='object'
    AND p ?& ARRAY['schemaVersion','basis','version','inputPerMillion','cachedInputPerMillion','outputPerMillion','rounding']
    AND p - ARRAY['schemaVersion','basis','version','inputPerMillion','cachedInputPerMillion','outputPerMillion','rounding']='{}'::jsonb
    AND p->'schemaVersion'='1'::jsonb AND p->>'basis'='rate_calculated' AND p->>'rounding'='ceil_6'
    AND jsonb_typeof(p->'version')='string' AND p->>'version' ~ '^[a-zA-Z0-9_.-]{1,120}$'
    AND jsonb_typeof(p->'inputPerMillion')='string' AND p->>'inputPerMillion' ~ '^(0|[1-9][0-9]{0,7})(\.[0-9]{1,6})?$'
    AND jsonb_typeof(p->'cachedInputPerMillion')='string' AND p->>'cachedInputPerMillion' ~ '^(0|[1-9][0-9]{0,7})(\.[0-9]{1,6})?$'
    AND jsonb_typeof(p->'outputPerMillion')='string' AND p->>'outputPerMillion' ~ '^(0|[1-9][0-9]{0,7})(\.[0-9]{1,6})?$',false);
$$;

CREATE TABLE ai_budget_limits (
  scope text PRIMARY KEY CHECK(scope IN ('site','learner','function','task')),
  limit_cost numeric(14,6) NOT NULL CHECK(limit_cost>=0),
  currency text NOT NULL DEFAULT 'CNY' CHECK(currency='CNY')
);
CREATE TABLE ai_model_budget_policies (
  provider text NOT NULL CHECK(provider ~ '^[a-zA-Z0-9_.-]{1,120}$'),
  model text NOT NULL CHECK(model ~ '^[a-zA-Z0-9_.:/-]{1,240}$'),
  task_type text NOT NULL CHECK(task_type IN ('question.generate','question.validate')),
  enabled boolean NOT NULL DEFAULT true,
  max_input_tokens integer NOT NULL CHECK(max_input_tokens BETWEEN 1 AND 2147483647),
  max_output_tokens integer NOT NULL CHECK(max_output_tokens BETWEEN 1 AND 2147483647),
  unit_rates jsonb NOT NULL CHECK(valid_model_budget_rates_v1(unit_rates)),
  PRIMARY KEY(provider,model,task_type)
);
CREATE TABLE ai_budget_accounts (
  scope text NOT NULL CHECK(scope IN ('site','learner','function','task')),
  scope_key text NOT NULL CHECK(length(scope_key) BETWEEN 1 AND 240),
  bucket_start timestamptz NOT NULL,
  reserved_cost numeric(14,6) NOT NULL DEFAULT 0 CHECK(reserved_cost>=0),
  actual_cost numeric(14,6) NOT NULL DEFAULT 0 CHECK(actual_cost>=0),
  reserved_tokens bigint NOT NULL DEFAULT 0 CHECK(reserved_tokens>=0),
  actual_tokens bigint NOT NULL DEFAULT 0 CHECK(actual_tokens>=0),
  calls integer NOT NULL DEFAULT 0 CHECK(calls>=0),
  PRIMARY KEY(scope,scope_key,bucket_start)
);
CREATE TABLE ai_budget_reservations (
  id uuid PRIMARY KEY CHECK(substring(id::text FROM 15 FOR 1)='7'),
  workspace_id uuid NOT NULL,
  job_id uuid NOT NULL,
  job_attempt integer NOT NULL CHECK(job_attempt BETWEEN 1 AND 10),
  learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE RESTRICT,
  provider text NOT NULL,
  model text NOT NULL,
  task_type text NOT NULL,
  max_input_tokens integer NOT NULL,
  max_output_tokens integer NOT NULL,
  unit_rates jsonb NOT NULL CHECK(valid_model_budget_rates_v1(unit_rates)),
  reserved_cost numeric(14,6) NOT NULL CHECK(reserved_cost>=0),
  actual_cost numeric(14,6) CHECK(actual_cost>=0),
  state text NOT NULL DEFAULT 'reserved' CHECK(state IN ('reserved','unknown','settled','released')),
  receipt jsonb,
  provider_request_id text,
  over_limit boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  UNIQUE(workspace_id,id),
  FOREIGN KEY(workspace_id,job_id) REFERENCES jobs(workspace_id,id) ON DELETE RESTRICT,
  CHECK((state='settled' AND actual_cost IS NOT NULL AND receipt IS NOT NULL AND finished_at IS NOT NULL)
    OR (state<>'settled' AND actual_cost IS NULL AND receipt IS NULL))
);
CREATE INDEX ai_budget_reservations_job_idx ON ai_budget_reservations(workspace_id,job_id,job_attempt);
CREATE INDEX ai_budget_reservations_learner_idx ON ai_budget_reservations(learner_id,created_at,id);
CREATE INDEX ai_budget_reservations_unknown_idx ON ai_budget_reservations(created_at,id) WHERE state IN ('reserved','unknown');
CREATE UNIQUE INDEX ai_budget_reservations_provider_request_unique ON ai_budget_reservations(provider,provider_request_id) WHERE provider_request_id IS NOT NULL;
CREATE TABLE ai_budget_reservation_accounts (
  workspace_id uuid NOT NULL,
  reservation_id uuid NOT NULL,
  scope text NOT NULL,
  scope_key text NOT NULL,
  bucket_start timestamptz NOT NULL,
  PRIMARY KEY(reservation_id,scope),
  FOREIGN KEY(workspace_id,reservation_id) REFERENCES ai_budget_reservations(workspace_id,id) ON DELETE CASCADE,
  FOREIGN KEY(scope,scope_key,bucket_start) REFERENCES ai_budget_accounts(scope,scope_key,bucket_start) ON DELETE RESTRICT
);
CREATE INDEX ai_budget_reservation_accounts_parent_idx ON ai_budget_reservation_accounts(workspace_id,reservation_id);
CREATE INDEX ai_budget_reservation_accounts_account_idx ON ai_budget_reservation_accounts(scope,scope_key,bucket_start);

ALTER TABLE ai_budget_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_budget_limits FORCE ROW LEVEL SECURITY;
ALTER TABLE ai_model_budget_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_model_budget_policies FORCE ROW LEVEL SECURITY;
ALTER TABLE ai_budget_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_budget_accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE ai_budget_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_budget_reservations FORCE ROW LEVEL SECURITY;
ALTER TABLE ai_budget_reservation_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_budget_reservation_accounts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON ai_budget_limits,ai_model_budget_policies,ai_budget_accounts,ai_budget_reservations,ai_budget_reservation_accounts FROM PUBLIC;

CREATE FUNCTION reserve_model_budget_v1(p_job uuid,p_attempt integer,p_id uuid,p_provider text,p_model text,p_task text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j jobs%ROWTYPE; r ai_budget_reservations%ROWTYPE; policy ai_model_budget_policies%ROWTYPE;
  cap numeric; requested_cost numeric; requested_tokens numeric; cap_tokens bigint;
  day_start timestamptz; l record; k text; bucket timestamptz; a ai_budget_accounts%ROWTYPE;
BEGIN
  IF p_id IS NULL OR substring(p_id::text FROM 15 FOR 1)<>'7' OR p_attempt IS NULL OR p_attempt NOT BETWEEN 1 AND 10
    OR p_task IS NULL OR p_task NOT IN ('question.generate','question.validate') THEN
    RAISE EXCEPTION 'invalid_model_budget_request';
  END IF;
  SELECT * INTO j FROM jobs WHERE id=p_job AND type='question.generate' AND state='running' FOR UPDATE;
  IF NOT FOUND OR j.attempt<>p_attempt OR j.learner_id IS NULL OR j.timeout_at IS NULL OR j.timeout_at<=clock_timestamp() THEN
    RAISE EXCEPTION 'model_budget_job_not_running';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM workspaces w JOIN workspace_members m ON m.workspace_id=w.id
    WHERE w.id=j.workspace_id AND w.deleted_at IS NULL AND m.learner_id=j.learner_id AND m.role IN ('owner','editor')) THEN
    RAISE EXCEPTION 'model_budget_workspace_unavailable';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM question_generation_requests WHERE job_id=j.id AND workspace_id=j.workspace_id
    AND ai_consent='{"generation":true,"independentValidation":true}'::jsonb AND ai_consented_at IS NOT NULL) THEN
    RAISE EXCEPTION 'external_ai_consent_required';
  END IF;
  SELECT * INTO r FROM ai_budget_reservations WHERE id=p_id FOR UPDATE;
  IF FOUND THEN
    IF r.job_id<>p_job OR r.job_attempt<>p_attempt OR r.provider IS DISTINCT FROM p_provider
      OR r.model IS DISTINCT FROM p_model OR r.task_type<>p_task OR r.state<>'reserved' THEN
      RAISE EXCEPTION 'model_budget_reservation_conflict';
    END IF;
    RETURN r.id;
  END IF;
  SELECT * INTO policy FROM ai_model_budget_policies WHERE provider=p_provider AND model=p_model AND task_type=p_task AND enabled FOR SHARE;
  IF NOT FOUND OR (SELECT count(*) FROM ai_budget_limits)<>4 THEN RAISE EXCEPTION 'model_budget_not_configured'; END IF;
  IF j.budget ? 'maxCostFen' THEN
    IF jsonb_typeof(j.budget->'maxCostFen') IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'invalid_model_budget_request'; END IF;
    requested_cost:=(j.budget->>'maxCostFen')::numeric/100;
    IF requested_cost<0 THEN RAISE EXCEPTION 'invalid_model_budget_request'; END IF;
  END IF;
  IF j.budget ? 'maxTokens' THEN
    IF jsonb_typeof(j.budget->'maxTokens') IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'invalid_model_budget_request'; END IF;
    requested_tokens:=(j.budget->>'maxTokens')::numeric;
    IF requested_tokens<0 OR requested_tokens<>trunc(requested_tokens) OR requested_tokens>9007199254740991 THEN
      RAISE EXCEPTION 'invalid_model_budget_request';
    END IF;
  END IF;
  cap_tokens:=policy.max_input_tokens::bigint+policy.max_output_tokens::bigint;
  -- Worst-case token charge, rounded once upward to 6 decimals; cache may cost
  -- more than uncached input for a provider, so never assume a discount.
  cap:=ceil(policy.max_input_tokens::numeric*greatest((policy.unit_rates->>'inputPerMillion')::numeric,
    (policy.unit_rates->>'cachedInputPerMillion')::numeric)+policy.max_output_tokens::numeric*(policy.unit_rates->>'outputPerMillion')::numeric)/1000000;
  IF cap>=100000000 THEN RAISE EXCEPTION 'invalid_model_budget_cap'; END IF;
  day_start:=date_trunc('day',clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  -- Fixed scope order for every reservation and settlement avoids lock cycles.
  -- Limits are operator-owned, never accepted from the Job's untrusted JSON.
  FOR l IN SELECT * FROM ai_budget_limits ORDER BY scope FOR SHARE LOOP
    k:=CASE l.scope WHEN 'site' THEN 'site' WHEN 'learner' THEN j.learner_id::text WHEN 'function' THEN p_task ELSE j.id::text END;
    bucket:=CASE WHEN l.scope='task' THEN '1970-01-01 00:00:00+00'::timestamptz ELSE day_start END;
    INSERT INTO ai_budget_accounts(scope,scope_key,bucket_start) VALUES(l.scope,k,bucket) ON CONFLICT DO NOTHING;
    SELECT * INTO a FROM ai_budget_accounts WHERE scope=l.scope AND scope_key=k AND bucket_start=bucket FOR UPDATE;
    IF a.reserved_cost+a.actual_cost+cap>l.limit_cost
      OR (l.scope='task' AND requested_cost IS NOT NULL AND a.reserved_cost+a.actual_cost+cap>requested_cost) THEN RETURN NULL; END IF;
    IF l.scope='task' AND requested_tokens IS NOT NULL AND a.reserved_tokens+a.actual_tokens+cap_tokens>requested_tokens THEN RETURN NULL; END IF;
  END LOOP;
  INSERT INTO ai_budget_reservations(id,workspace_id,job_id,job_attempt,learner_id,provider,model,task_type,max_input_tokens,max_output_tokens,unit_rates,reserved_cost)
    VALUES(p_id,j.workspace_id,j.id,p_attempt,j.learner_id,p_provider,p_model,p_task,policy.max_input_tokens,policy.max_output_tokens,policy.unit_rates,cap);
  FOR l IN SELECT * FROM ai_budget_limits ORDER BY scope LOOP
    k:=CASE l.scope WHEN 'site' THEN 'site' WHEN 'learner' THEN j.learner_id::text WHEN 'function' THEN p_task ELSE j.id::text END;
    bucket:=CASE WHEN l.scope='task' THEN '1970-01-01 00:00:00+00'::timestamptz ELSE day_start END;
    UPDATE ai_budget_accounts SET reserved_cost=reserved_cost+cap,reserved_tokens=reserved_tokens+cap_tokens,calls=calls+1
      WHERE scope=l.scope AND scope_key=k AND bucket_start=bucket;
    INSERT INTO ai_budget_reservation_accounts(workspace_id,reservation_id,scope,scope_key,bucket_start) VALUES(j.workspace_id,p_id,l.scope,k,bucket);
  END LOOP;
  RETURN p_id;
END;
$$;

CREATE FUNCTION finish_model_budget_v1(p_job uuid,p_attempt integer,p_id uuid,p_state text,p_receipt jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r ai_budget_reservations%ROWTYPE; usage jsonb; cost numeric; n_input bigint; n_cached bigint; n_output bigint; a record;
BEGIN
  IF p_state IS NULL OR p_state NOT IN ('unknown','released','settled') THEN RAISE EXCEPTION 'invalid_model_budget_state'; END IF;
  SELECT * INTO r FROM ai_budget_reservations WHERE id=p_id AND job_id=p_job AND job_attempt=p_attempt FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'model_budget_reservation_not_found'; END IF;
  -- Late receipts remain accountable after cancellation, lease loss or a retry.
  -- They only settle the original reservation; this never authorizes new work.
  IF p_state='settled' THEN
    usage:=p_receipt->'usage';
    IF coalesce(jsonb_typeof(p_receipt)='object' AND octet_length(p_receipt::text)<=4096
      AND p_receipt ?& ARRAY['provider','model','taskType','usage']
      AND p_receipt - ARRAY['provider','model','taskType','usage','requestId']='{}'::jsonb
      AND p_receipt->>'provider'=r.provider AND p_receipt->>'model'=r.model AND p_receipt->>'taskType'=r.task_type
      AND (NOT p_receipt ? 'requestId' OR (jsonb_typeof(p_receipt->'requestId')='string' AND p_receipt->>'requestId' ~ '^[a-zA-Z0-9_.:/-]{1,240}$'))
      AND jsonb_typeof(usage)='object' AND usage ?& ARRAY['inputTokens','cachedTokens','outputTokens','cost','currency','unitRates']
      AND usage - ARRAY['inputTokens','cachedTokens','outputTokens','cost','currency','unitRates']='{}'::jsonb
      AND usage->>'currency'='CNY' AND usage->'unitRates'=r.unit_rates
      AND jsonb_typeof(usage->'inputTokens')='number' AND usage->>'inputTokens' ~ '^(0|[1-9][0-9]{0,9})$'
      AND jsonb_typeof(usage->'cachedTokens')='number' AND usage->>'cachedTokens' ~ '^(0|[1-9][0-9]{0,9})$'
      AND jsonb_typeof(usage->'outputTokens')='number' AND usage->>'outputTokens' ~ '^(0|[1-9][0-9]{0,9})$'
      AND jsonb_typeof(usage->'cost')='string' AND usage->>'cost' ~ '^(0|[1-9][0-9]{0,7})\.[0-9]{6}$',false) IS NOT TRUE THEN
      RAISE EXCEPTION 'invalid_model_budget_receipt';
    END IF;
    n_input:=(usage->>'inputTokens')::bigint;n_cached:=(usage->>'cachedTokens')::bigint;n_output:=(usage->>'outputTokens')::bigint;
    IF n_input>2147483647 OR n_cached>n_input OR n_output>2147483647 THEN RAISE EXCEPTION 'invalid_model_budget_receipt'; END IF;
    cost:=ceil((n_input-n_cached)::numeric*(r.unit_rates->>'inputPerMillion')::numeric+n_cached::numeric*(r.unit_rates->>'cachedInputPerMillion')::numeric
      +n_output::numeric*(r.unit_rates->>'outputPerMillion')::numeric)/1000000;
    IF cost<>(usage->>'cost')::numeric THEN RAISE EXCEPTION 'invalid_model_budget_receipt'; END IF;
    IF r.state='settled' THEN
      IF r.receipt IS DISTINCT FROM p_receipt THEN RAISE EXCEPTION 'model_budget_receipt_conflict'; END IF;
      RETURN;
    END IF;
    IF r.state='released' THEN RAISE EXCEPTION 'model_budget_state_conflict'; END IF;
  ELSE
    IF p_receipt IS NOT NULL THEN RAISE EXCEPTION 'invalid_model_budget_receipt'; END IF;
    IF r.state=p_state THEN RETURN; END IF;
    IF r.state<>'reserved' THEN RAISE EXCEPTION 'model_budget_state_conflict'; END IF;
    IF p_state='unknown' THEN UPDATE ai_budget_reservations SET state='unknown' WHERE id=r.id; RETURN; END IF;
  END IF;
  FOR a IN SELECT * FROM ai_budget_reservation_accounts WHERE reservation_id=r.id ORDER BY scope LOOP
    PERFORM 1 FROM ai_budget_accounts WHERE scope=a.scope AND scope_key=a.scope_key AND bucket_start=a.bucket_start FOR UPDATE;
    UPDATE ai_budget_accounts SET reserved_cost=reserved_cost-r.reserved_cost,actual_cost=actual_cost+coalesce(cost,0),
      reserved_tokens=reserved_tokens-r.max_input_tokens::bigint-r.max_output_tokens::bigint,
      actual_tokens=actual_tokens+coalesce(n_input+n_output,0),
      calls=calls-CASE WHEN p_state='released' THEN 1 ELSE 0 END
      WHERE scope=a.scope AND scope_key=a.scope_key AND bucket_start=a.bucket_start;
  END LOOP;
  UPDATE ai_budget_reservations SET state=p_state,actual_cost=cost,receipt=p_receipt,
    provider_request_id=p_receipt->>'requestId',
    over_limit=coalesce(cost>r.reserved_cost OR n_input>r.max_input_tokens OR n_output>r.max_output_tokens,false),
    finished_at=clock_timestamp() WHERE id=r.id;
END;
$$;
REVOKE ALL ON FUNCTION valid_model_budget_rates_v1(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION reserve_model_budget_v1(uuid,integer,uuid,text,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION finish_model_budget_v1(uuid,integer,uuid,text,jsonb) FROM PUBLIC;
