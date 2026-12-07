-- Optional user-triggered answer quality review. Job type question.validate
-- already exists (0057); this binds it to a consent row, budget, and rubric-only write.

CREATE TABLE answer_quality_requests (
  job_id uuid PRIMARY KEY REFERENCES jobs(id),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  document_version_id uuid NOT NULL,
  question_version_ids uuid[] NOT NULL CHECK (cardinality(question_version_ids) BETWEEN 1 AND 120),
  consented_at timestamptz NOT NULL,
  results jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT answer_quality_requests_document_fk FOREIGN KEY (workspace_id, document_version_id)
    REFERENCES document_versions(workspace_id, id)
);
CREATE INDEX answer_quality_requests_document_idx ON answer_quality_requests (workspace_id, document_version_id, created_at DESC);
ALTER TABLE answer_quality_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE answer_quality_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY answer_quality_member ON answer_quality_requests FOR ALL USING (
  EXISTS (SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
    WHERE m.workspace_id = answer_quality_requests.workspace_id AND m.learner_id = app_current_learner_id()
      AND m.role IN ('owner', 'editor') AND w.deleted_at IS NULL)
);

CREATE OR REPLACE FUNCTION model_job_consent_v1(p_job uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM jobs j WHERE j.id=p_job AND (
  (j.type='question.generate' AND EXISTS(SELECT 1 FROM question_generation_requests r WHERE r.job_id=j.id AND r.workspace_id=j.workspace_id AND r.ai_consent='{"generation":true,"independentValidation":true}'::jsonb AND r.ai_consented_at IS NOT NULL))
  OR (EXISTS(SELECT 1 FROM learner_feature_consents c WHERE c.learner_id=j.learner_id AND c.feature='site_ai' AND c.revoked_at IS NULL) AND (
   (j.type='flashcards.generate' AND EXISTS(SELECT 1 FROM flashcard_generation_requests r WHERE r.job_id=j.id AND r.workspace_id=j.workspace_id AND r.deck_id=j.resource_id AND r.consented_at IS NOT NULL))
   OR (j.type='question.answer' AND EXISTS(SELECT 1 FROM original_answer_requests a WHERE a.job_id=j.id AND a.workspace_id=j.workspace_id))
   OR (j.type='question.validate' AND EXISTS(SELECT 1 FROM answer_quality_requests a WHERE a.job_id=j.id AND a.workspace_id=j.workspace_id AND a.consented_at IS NOT NULL))
   OR (j.type='learning.assist' AND EXISTS(SELECT 1 FROM learning_assists l WHERE l.job_id=j.id AND l.workspace_id=j.workspace_id AND l.learner_id=j.learner_id AND l.question_version_id=j.resource_id))
  ))
 ));
$$;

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

CREATE OR REPLACE FUNCTION load_model_budget_policy_v1(p_job uuid, p_attempt integer, p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r ai_budget_reservations%ROWTYPE;
BEGIN
  SELECT b.* INTO r FROM ai_budget_reservations b JOIN jobs j ON j.id = b.job_id AND j.workspace_id = b.workspace_id
    WHERE b.id = p_id AND b.job_id = p_job AND b.job_attempt = p_attempt AND b.state = 'reserved'
    AND j.type IN ('question.generate', 'flashcards.generate', 'learning.assist', 'question.answer', 'question.validate') AND j.learner_id = b.learner_id
    AND j.state = 'running' AND j.attempt = p_attempt AND j.timeout_at > clock_timestamp();
  IF NOT FOUND THEN RAISE EXCEPTION 'model_budget_reservation_unavailable'; END IF;
  IF NOT EXISTS (SELECT 1 FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id
    WHERE w.id = r.workspace_id AND w.deleted_at IS NULL AND m.learner_id = r.learner_id AND m.role IN ('owner', 'editor')) THEN
    RAISE EXCEPTION 'model_budget_workspace_unavailable';
  END IF;
  IF NOT model_job_consent_v1(p_job) THEN RAISE EXCEPTION 'external_ai_consent_required'; END IF;
  RETURN jsonb_build_object('schemaVersion', 1, 'reservationId', r.id, 'provider', r.provider, 'model', r.model,
    'taskType', r.task_type, 'maxInputTokens', r.max_input_tokens, 'maxOutputTokens', r.max_output_tokens,
    'currency', 'CNY', 'unitRates', r.unit_rates);
END;
$$;
REVOKE ALL ON FUNCTION load_model_budget_policy_v1(uuid, integer, uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION load_settled_model_invocation_v1(p_job uuid, p_attempt integer, p_id uuid, p_input_hash text, p_task text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r ai_budget_reservations%ROWTYPE;
BEGIN
  SELECT b.* INTO r FROM ai_budget_reservations b
    JOIN jobs j ON j.id = b.job_id AND j.workspace_id = b.workspace_id
    JOIN workspaces w ON w.id = b.workspace_id
    JOIN workspace_members m ON m.workspace_id = w.id AND m.learner_id = b.learner_id
  WHERE b.id = p_id AND b.job_id = p_job AND b.job_attempt = p_attempt
    AND b.input_hash = p_input_hash AND b.task_type = p_task
    AND b.state = 'settled' AND b.receipt IS NOT NULL
    AND j.type IN ('question.generate', 'flashcards.generate', 'learning.assist', 'question.answer', 'question.validate') AND j.state = 'running' AND j.attempt = p_attempt
    AND j.learner_id = b.learner_id AND j.timeout_at > clock_timestamp()
    AND w.deleted_at IS NULL AND m.role IN ('owner', 'editor')
    AND model_job_consent_v1(p_job);
  IF NOT FOUND THEN RAISE EXCEPTION 'model_invocation_unavailable'; END IF;
  RETURN jsonb_build_object('schemaVersion', 1, 'reservationId', r.id, 'inputHash', r.input_hash,
    'provider', r.provider, 'model', r.model, 'taskType', r.task_type, 'usage', r.receipt->'usage')
    || CASE WHEN r.provider_request_id IS NULL THEN '{}'::jsonb
      ELSE jsonb_build_object('requestId', r.provider_request_id) END;
END;
$$;
REVOKE ALL ON FUNCTION load_settled_model_invocation_v1(uuid, integer, uuid, text, text) FROM PUBLIC;

CREATE FUNCTION lock_answer_quality_job_v1(p_job uuid, p_attempt integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE j jobs%ROWTYPE;
BEGIN
  SELECT * INTO j FROM jobs WHERE id = p_job AND workspace_id = app_current_workspace_id() AND learner_id = app_current_learner_id()
    AND type::text = 'question.validate' AND state = 'running' AND attempt = p_attempt AND timeout_at > now() FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM answer_quality_requests a WHERE a.job_id = p_job AND a.workspace_id = j.workspace_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  RETURN EXISTS (SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
    WHERE m.workspace_id = j.workspace_id AND m.learner_id = j.learner_id AND m.role IN ('owner', 'editor') AND w.deleted_at IS NULL);
END $$;
REVOKE ALL ON FUNCTION lock_answer_quality_job_v1(uuid, integer) FROM PUBLIC;

-- Rubric-only mark. Stem, options, answer, explanation must stay untouched.
CREATE FUNCTION record_answer_quality_v1(p_version uuid, p_status text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v question_versions%ROWTYPE;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('agreed', 'disagreed', 'manual_review_required') THEN
    RAISE EXCEPTION 'invalid_answer_quality_status';
  END IF;
  SELECT * INTO v FROM question_versions WHERE id = p_version AND workspace_id = app_current_workspace_id() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'answer_quality_target_invalid'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM questions q
    JOIN answer_quality_requests a ON v.id = ANY (a.question_version_ids) AND a.workspace_id = q.workspace_id
    JOIN jobs j ON j.id = a.job_id AND j.workspace_id = a.workspace_id
    WHERE q.current_version_id = v.id AND q.workspace_id = v.workspace_id AND q.origin IN ('ai', 'variant') AND q.status = 'ready'
      AND j.type = 'question.validate' AND j.state = 'running' AND j.learner_id = app_current_learner_id()
  ) THEN RAISE EXCEPTION 'answer_quality_target_invalid'; END IF;
  UPDATE question_versions SET rubric = coalesce(rubric, '{}'::jsonb) || jsonb_build_object('answerValidation', p_status)
    WHERE id = v.id AND workspace_id = v.workspace_id AND stem = v.stem AND options = v.options AND answer = v.answer;
  IF NOT FOUND THEN RAISE EXCEPTION 'answer_quality_target_invalid'; END IF;
END $$;
REVOKE ALL ON FUNCTION record_answer_quality_v1(uuid, text) FROM PUBLIC;

DO $$ DECLARE r record; api boolean; worker boolean; BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper LOOP
    api := EXISTS (SELECT 1 FROM pg_proc p WHERE proname = 'schedule_question_generation_v2' AND has_function_privilege(r.rolname, p.oid, 'EXECUTE'));
    worker := has_function_privilege(r.rolname, 'claim_learning_preparations_v1(integer)', 'EXECUTE');
    IF api OR worker THEN
      EXECUTE format('GRANT SELECT,INSERT,UPDATE ON answer_quality_requests TO %I', r.rolname);
      EXECUTE format('GRANT EXECUTE ON FUNCTION lock_answer_quality_job_v1(uuid,integer), record_answer_quality_v1(uuid,text) TO %I', r.rolname);
    END IF;
  END LOOP;
END $$;
