-- TextIn page-billed parse ledger. No default price or limits: fail closed until configured.
CREATE TABLE document_parse_pricing (
  provider text NOT NULL CHECK (provider ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  product text NOT NULL CHECK (product ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  unit text NOT NULL DEFAULT 'page' CHECK (unit = 'page'),
  price_per_page numeric(14,6) NOT NULL CHECK (price_per_page >= 0 AND price_per_page <= 1000),
  currency text NOT NULL DEFAULT 'CNY' CHECK (currency = 'CNY'),
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  PRIMARY KEY (provider, product)
);
CREATE TABLE document_parse_limits (
  scope text PRIMARY KEY CHECK (scope IN ('site', 'learner')),
  max_pages_per_day integer NOT NULL CHECK (max_pages_per_day >= 0 AND max_pages_per_day <= 1000000),
  max_cost_per_day numeric(14,6) NOT NULL CHECK (max_cost_per_day >= 0 AND max_cost_per_day <= 100000),
  currency text NOT NULL DEFAULT 'CNY' CHECK (currency = 'CNY'),
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0)
);
CREATE TABLE document_parse_usage (
  id uuid PRIMARY KEY CHECK (substring(id::text FROM 15 FOR 1) = '7'),
  workspace_id uuid NOT NULL,
  job_id uuid NOT NULL,
  job_attempt integer NOT NULL CHECK (job_attempt BETWEEN 1 AND 10),
  learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE RESTRICT,
  document_version_id uuid NOT NULL,
  provider text NOT NULL,
  product text NOT NULL,
  parse_mode text NOT NULL DEFAULT 'auto' CHECK (parse_mode ~ '^[a-z][a-z0-9._-]{0,31}$'),
  state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved', 'settled', 'failed', 'unknown')),
  estimated_pages integer NOT NULL CHECK (estimated_pages BETWEEN 1 AND 1000),
  billed_pages integer CHECK (billed_pages >= 0 AND billed_pages <= 10000),
  unit_price numeric(14,6) NOT NULL CHECK (unit_price >= 0),
  cost numeric(14,6) CHECK (cost >= 0),
  request_id text CHECK (request_id IS NULL OR char_length(request_id) BETWEEN 1 AND 240),
  engine_version text CHECK (engine_version IS NULL OR char_length(engine_version) BETWEEN 1 AND 80),
  duration_ms integer CHECK (duration_ms IS NULL OR duration_ms >= 0),
  error_code text CHECK (error_code IS NULL OR error_code ~ '^[a-z][a-z0-9_.-]{0,119}$'),
  over_limit boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  UNIQUE (workspace_id, id),
  UNIQUE (job_id, job_attempt),
  FOREIGN KEY (workspace_id, job_id) REFERENCES jobs (workspace_id, id) ON DELETE RESTRICT,
  CHECK (
    (state = 'reserved' AND billed_pages IS NULL AND cost IS NULL AND finished_at IS NULL AND request_id IS NULL AND error_code IS NULL)
    OR (state = 'settled' AND billed_pages IS NOT NULL AND cost IS NOT NULL AND finished_at IS NOT NULL AND error_code IS NULL)
    OR (state IN ('failed', 'unknown') AND finished_at IS NOT NULL AND billed_pages IS NULL AND cost IS NULL)
  )
);
CREATE INDEX document_parse_usage_created_idx ON document_parse_usage (created_at, id);
CREATE INDEX document_parse_usage_learner_idx ON document_parse_usage (learner_id, created_at, id);
CREATE INDEX document_parse_usage_open_idx ON document_parse_usage (created_at, id) WHERE state IN ('reserved', 'unknown');

ALTER TABLE document_parse_pricing ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_parse_pricing FORCE ROW LEVEL SECURITY;
ALTER TABLE document_parse_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_parse_limits FORCE ROW LEVEL SECURITY;
ALTER TABLE document_parse_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_parse_usage FORCE ROW LEVEL SECURITY;
REVOKE ALL ON document_parse_pricing, document_parse_limits, document_parse_usage FROM PUBLIC;

CREATE FUNCTION reserve_document_parse_v1(p_job uuid, p_attempt integer, p_id uuid, p_provider text, p_product text, p_estimated_pages integer)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  j jobs%ROWTYPE;
  existing document_parse_usage%ROWTYPE;
  pricing document_parse_pricing%ROWTYPE;
  site_limit document_parse_limits%ROWTYPE;
  learner_limit document_parse_limits%ROWTYPE;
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
  SELECT * INTO pricing FROM document_parse_pricing WHERE provider = p_provider AND product = p_product FOR SHARE;
  SELECT * INTO site_limit FROM document_parse_limits WHERE scope = 'site' FOR SHARE;
  SELECT * INTO learner_limit FROM document_parse_limits WHERE scope = 'learner' FOR SHARE;
  IF pricing.provider IS NULL OR site_limit.scope IS NULL OR learner_limit.scope IS NULL THEN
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
    OR learner_pages + p_estimated_pages > learner_limit.max_pages_per_day
    OR learner_cost + estimated_cost > learner_limit.max_cost_per_day THEN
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

CREATE FUNCTION settle_document_parse_v1(p_job uuid, p_attempt integer, p_id uuid, p_state text, p_receipt jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  u document_parse_usage%ROWTYPE;
  v_pages integer;
  v_cost numeric(14,6);
  v_request_id text;
  v_engine_version text;
  v_duration_ms integer;
  v_parse_mode text;
  v_error_code text;
BEGIN
  IF p_id IS NULL OR p_attempt IS NULL OR p_attempt NOT BETWEEN 1 AND 10
    OR p_state IS NULL OR p_state NOT IN ('settled', 'failed', 'unknown') THEN
    RAISE EXCEPTION 'invalid_document_parse_settlement';
  END IF;
  SELECT * INTO u FROM document_parse_usage WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR u.job_id <> p_job OR u.job_attempt <> p_attempt THEN
    RAISE EXCEPTION 'document_parse_reservation_not_found';
  END IF;
  IF u.state = p_state THEN
    RETURN jsonb_build_object('cost', coalesce(u.cost, 0)::text, 'billed_pages', coalesce(u.billed_pages, 0));
  END IF;
  IF u.state NOT IN ('reserved', 'unknown') THEN
    RAISE EXCEPTION 'document_parse_settlement_conflict';
  END IF;
  IF p_state = 'settled' THEN
    IF p_receipt IS NULL OR jsonb_typeof(p_receipt) <> 'object' THEN
      RAISE EXCEPTION 'invalid_document_parse_settlement';
    END IF;
    v_pages := coalesce((p_receipt->>'pages')::integer, 0);
    IF v_pages IS NULL OR v_pages < 1 OR v_pages > 10000 THEN
      RAISE EXCEPTION 'invalid_document_parse_settlement';
    END IF;
    v_request_id := nullif(p_receipt->>'requestId', '');
    v_engine_version := nullif(p_receipt->>'engineVersion', '');
    v_duration_ms := coalesce((p_receipt->>'durationMs')::integer, 0);
    v_parse_mode := coalesce(nullif(p_receipt->>'parseMode', ''), u.parse_mode);
    IF v_duration_ms < 0 OR (v_request_id IS NOT NULL AND char_length(v_request_id) > 240)
      OR (v_engine_version IS NOT NULL AND char_length(v_engine_version) > 80) THEN
      RAISE EXCEPTION 'invalid_document_parse_settlement';
    END IF;
    v_cost := v_pages::numeric * u.unit_price;
    UPDATE document_parse_usage SET
      state = 'settled',
      billed_pages = v_pages,
      cost = v_cost,
      request_id = v_request_id,
      engine_version = v_engine_version,
      duration_ms = v_duration_ms,
      parse_mode = v_parse_mode,
      over_limit = v_pages > estimated_pages,
      finished_at = clock_timestamp(),
      error_code = NULL
    WHERE id = p_id
    RETURNING * INTO u;
    RETURN jsonb_build_object('cost', u.cost::text, 'billed_pages', u.billed_pages);
  END IF;
  v_error_code := coalesce(nullif(p_receipt->>'errorCode', ''), 'document_parse_failed');
  IF v_error_code !~ '^[a-z][a-z0-9_.-]{0,119}$' THEN
    RAISE EXCEPTION 'invalid_document_parse_settlement';
  END IF;
  UPDATE document_parse_usage SET
    state = p_state,
    billed_pages = NULL,
    cost = NULL,
    error_code = v_error_code,
    finished_at = clock_timestamp()
  WHERE id = p_id;
  RETURN jsonb_build_object('cost', '0', 'billed_pages', 0);
END;
$$;

REVOKE ALL ON FUNCTION reserve_document_parse_v1(uuid, integer, uuid, text, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION settle_document_parse_v1(uuid, integer, uuid, text, jsonb) FROM PUBLIC;

CREATE FUNCTION console_parse_budget_v1(p_scope text, p_pages integer, p_cost numeric, p_version integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v integer; old_pages integer; old_cost numeric;
BEGIN
  IF p_scope IS NULL OR p_scope NOT IN ('site', 'learner')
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

CREATE FUNCTION console_parse_pricing_v1(p_provider text, p_product text, p_price numeric, p_version integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v integer; old_price numeric;
BEGIN
  IF p_provider IS DISTINCT FROM 'textin' OR p_product IS DISTINCT FROM 'xparse'
    OR p_price IS NULL OR p_price < 0 OR p_price > 1000
    OR p_version IS NULL OR p_version < 0 THEN
    RAISE EXCEPTION 'invalid_parse_pricing';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('console-parse-pricing:' || p_provider || ':' || p_product, 0));
  SELECT version, price_per_page INTO v, old_price FROM document_parse_pricing WHERE provider = p_provider AND product = p_product FOR UPDATE;
  IF NOT FOUND THEN
    IF p_version <> 0 THEN RAISE EXCEPTION 'parse_pricing_version_conflict'; END IF;
    INSERT INTO document_parse_pricing(provider, product, price_per_page, version) VALUES (p_provider, p_product, p_price, 1);
    INSERT INTO console_audit(action, target, details)
    VALUES ('parse_pricing.update', p_provider || '/' || p_product, jsonb_build_object('before', NULL, 'after', p_price, 'version', 1));
    RETURN jsonb_build_object('provider', p_provider, 'product', p_product, 'pricePerPage', p_price, 'version', 1);
  END IF;
  IF v <> p_version THEN RAISE EXCEPTION 'parse_pricing_version_conflict'; END IF;
  UPDATE document_parse_pricing SET price_per_page = p_price, version = v + 1 WHERE provider = p_provider AND product = p_product;
  INSERT INTO console_audit(action, target, details)
  VALUES ('parse_pricing.update', p_provider || '/' || p_product, jsonb_build_object('before', old_price, 'after', p_price, 'version', v + 1));
  RETURN jsonb_build_object('provider', p_provider, 'product', p_product, 'pricePerPage', p_price, 'version', v + 1);
END;
$$;

REVOKE ALL ON FUNCTION console_parse_budget_v1(text, integer, numeric, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION console_parse_pricing_v1(text, text, numeric, integer) FROM PUBLIC;

CREATE OR REPLACE FUNCTION console_read_v1(p_kind text, p_days integer, p_page integer, p_state text, p_type text, p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE result jsonb; since timestamptz; today date := (now() AT TIME ZONE 'Asia/Shanghai')::date; off integer; assessment jsonb; self_correct bigint;
BEGIN
 IF p_days IS NULL OR p_days NOT IN (1, 7, 30, 90) OR p_page IS NULL OR p_page NOT BETWEEN 1 AND 5000 THEN RAISE EXCEPTION 'invalid_console_range'; END IF;
 since := (today - (p_days - 1))::timestamp AT TIME ZONE 'Asia/Shanghai'; off := (p_page - 1) * 20;
 IF p_kind IN ('overview', 'learning') THEN
  PERFORM admin_learning_retention_v1(today, today + 1, now());
  WITH RECURSIVE identities(id, canonical_id) AS (SELECT id, id FROM learners WHERE merged_into_id IS NULL UNION ALL SELECT l.id, i.canonical_id FROM learners l JOIN identities i ON l.merged_into_id = i.id), raw_events AS (SELECT a.learner_id, r.answered_at AS at FROM responses r JOIN attempts a ON a.id = r.attempt_id AND a.workspace_id = r.workspace_id UNION ALL SELECT learner_id, reviewed_at FROM review_logs), events AS (SELECT i.canonical_id AS learner_id, e.at FROM raw_events e JOIN identities i ON i.id = e.learner_id), firsts AS (SELECT learner_id, min(at) AS first_at FROM events WHERE at <= now() GROUP BY learner_id)
  SELECT jsonb_build_object('learners', (SELECT count(DISTINCT learner_id) FROM events WHERE at >= since AND at <= now()), 'newLearners', (SELECT count(*) FROM firsts WHERE first_at >= since), 'answers', (SELECT count(*) FROM responses WHERE answered_at >= since AND answered_at <= now()), 'reviews', (SELECT count(*) FROM review_logs WHERE reviewed_at >= since AND reviewed_at <= now()), 'objectiveCorrect', (SELECT count(*) FROM responses WHERE answered_at >= since AND answered_at <= now() AND correctness = 'correct'), 'selfAssessment', NULL, 'selfAssessmentState', 'not_connected', 'pendingFeedback', (SELECT count(*) FROM user_feedback f LEFT JOIN console_feedback c ON c.feedback_id = f.id WHERE coalesce(c.status, 'pending') <> 'resolved'), 'failedJobs', (SELECT count(*) FROM jobs WHERE requested_at >= since AND state IN ('failed', 'dead_lettered')), 'pendingJobs', (SELECT count(*) FROM jobs WHERE state IN ('queued', 'running', 'cancel_requested')), 'from', since, 'asOf', now()) INTO result;
  IF to_regclass('public.response_assessments') IS NOT NULL THEN
   EXECUTE 'SELECT jsonb_build_object(''total'',count(*),''positive'',count(*) FILTER(WHERE s.self_evaluation)),count(*) FILTER(WHERE r.correctness=''correct'') FROM public.response_assessments s JOIN public.responses r ON r.id=s.response_id WHERE r.answered_at>=$1 AND r.answered_at<=now()' INTO assessment, self_correct USING since;
   result := result || jsonb_build_object('selfAssessment', assessment, 'selfAssessmentState', 'ready', 'objectiveCorrect', (result->>'objectiveCorrect')::bigint - self_correct);
  END IF;
  RETURN result || jsonb_build_object('operations', admin_operations_v1(least(p_days, 30)), 'retention', admin_learning_retention_v1(today - (least(p_days, 30) - 1), today + 1, now()));
 ELSIF p_kind = 'tasks' THEN
  SELECT jsonb_build_object('items', coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb), 'page', p_page, 'pageSize', 20) INTO result FROM (
   SELECT j.id, j.type, j.state, j.resource_id AS "resourceId", j.requested_at AS "createdAt", j.updated_at AS "updatedAt", j.attempt, j.max_attempts AS "maxAttempts", j.error_code AS "errorCode", j.progress,
    CASE WHEN j.state IN ('succeeded', 'failed', 'dead_lettered', 'partially_succeeded', 'cancelled') THEN extract(epoch FROM j.updated_at - j.requested_at) ELSE NULL END AS "durationSeconds",
    (j.type = 'document.parse' AND j.state IN ('failed', 'dead_lettered')) AS "retryCandidate"
   FROM jobs j WHERE j.requested_at >= since AND (p_id IS NULL OR j.id = p_id) AND (p_state = '' OR j.state::text = p_state) AND (p_type = '' OR j.type::text = p_type) ORDER BY j.requested_at DESC, j.id DESC LIMIT 21 OFFSET off
  ) t; RETURN result;
 ELSIF p_kind = 'materials' THEN
  SELECT jsonb_build_object('items', coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb), 'page', p_page, 'pageSize', 20) INTO result FROM (
   SELECT d.id, d.filename, d.mime_type AS "mimeType", d.parse_status AS state, d.created_at AS "createdAt", v.id AS "versionId", v.page_count AS "pageCount", v.error_code AS "errorCode", v.parser,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('id', j.id, 'type', j.type, 'state', j.state, 'errorCode', j.error_code) ORDER BY j.requested_at), '[]'::jsonb) FROM jobs j WHERE j.resource_id = v.id) AS tasks
   FROM documents d LEFT JOIN document_versions v ON v.id = d.current_version_id WHERE d.deleted_at IS NULL AND d.created_at >= since AND (p_id IS NULL OR d.id = p_id) AND (p_state = '' OR d.parse_status::text = p_state) AND (p_type = '' OR d.mime_type = p_type) ORDER BY d.created_at DESC, d.id DESC LIMIT 21 OFFSET off
  ) t; RETURN result;
 ELSIF p_kind = 'feedback' THEN
  SELECT jsonb_build_object('items', coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb), 'page', p_page, 'pageSize', 20) INTO result FROM (
   SELECT f.id, f.category, f.message, f.contact, f.created_at AS "createdAt", coalesce(c.status, 'pending') AS status, coalesce(c.note, '') AS note, coalesce(c.issue, '') AS issue, coalesce(c.version, 0) AS version
   FROM user_feedback f LEFT JOIN console_feedback c ON c.feedback_id = f.id WHERE (p_state = '' OR coalesce(c.status, 'pending') = p_state) ORDER BY f.created_at DESC, f.id DESC LIMIT 21 OFFSET off
  ) t; RETURN result;
 ELSIF p_kind = 'costs' THEN
  SELECT jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(to_jsonb(t)) FROM (
      SELECT provider, model, task_type AS feature, count(*) AS calls, count(*) FILTER (WHERE state = 'settled') AS settled, count(*) FILTER (WHERE state = 'unknown') AS unknown,
      sum(actual_cost) FILTER (WHERE state = 'settled') AS cost, sum(reserved_cost) FILTER (WHERE state IN ('reserved', 'unknown')) AS reserved,
      avg(extract(epoch FROM finished_at - created_at)) FILTER (WHERE finished_at IS NOT NULL) AS "durationSeconds"
      FROM ai_budget_reservations WHERE created_at >= since GROUP BY provider, model, task_type ORDER BY sum(actual_cost) DESC NULLS LAST
    ) t), '[]'::jsonb),
    'parsing', (SELECT jsonb_build_object(
      'calls', count(*),
      'pages', coalesce(sum(billed_pages) FILTER (WHERE state = 'settled'), 0),
      'cost', coalesce(sum(cost) FILTER (WHERE state = 'settled'), 0),
      'avgDurationSeconds', avg(duration_ms / 1000.0) FILTER (WHERE duration_ms IS NOT NULL),
      'failed', count(*) FILTER (WHERE state = 'failed'),
      'unknown', count(*) FILTER (WHERE state = 'unknown'),
      'byDay', coalesce((
        SELECT jsonb_agg(to_jsonb(d) ORDER BY d.day) FROM (
          SELECT (created_at AT TIME ZONE 'UTC')::date AS day,
            count(*) AS calls,
            coalesce(sum(billed_pages) FILTER (WHERE state = 'settled'), 0) AS pages,
            coalesce(sum(cost) FILTER (WHERE state = 'settled'), 0) AS cost,
            count(*) FILTER (WHERE state = 'failed') AS failed,
            count(*) FILTER (WHERE state = 'unknown') AS unknown
          FROM document_parse_usage WHERE created_at >= since AND created_at <= now()
          GROUP BY 1
        ) d
      ), '[]'::jsonb)
    ) FROM document_parse_usage WHERE created_at >= since AND created_at <= now()),
    'basis', 'recorded_reservations',
    'coverage', 'PostgreSQL预算账本；文档解析按页计费；旧题库费用单独展示'
  ) INTO result;
  RETURN result;
 ELSIF p_kind = 'audit' THEN
  SELECT jsonb_build_object('items', coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb), 'page', p_page, 'pageSize', 20) INTO result FROM (SELECT id, action, target, details, created_at AS "createdAt" FROM console_audit ORDER BY id DESC LIMIT 21 OFFSET off) t; RETURN result;
 ELSIF p_kind = 'settings' THEN
  SELECT jsonb_build_object('version', version, 'analyticsEnabled', analytics_enabled, 'retentionDays', 90) INTO result FROM console_settings; RETURN result;
 ELSIF p_kind = 'budgets' THEN
  SELECT jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(jsonb_build_object('scope', l.scope, 'limitCost', l.limit_cost, 'currency', l.currency, 'version', coalesce(v.version, 0))) FROM ai_budget_limits l LEFT JOIN console_budget_versions v ON v.scope = l.scope), '[]'::jsonb),
    'parseLimits', coalesce((SELECT jsonb_agg(jsonb_build_object('scope', scope, 'maxPagesPerDay', max_pages_per_day, 'maxCostPerDay', max_cost_per_day, 'currency', currency, 'version', version) ORDER BY scope) FROM document_parse_limits), '[]'::jsonb),
    'parsePricing', coalesce((SELECT jsonb_agg(jsonb_build_object('provider', provider, 'product', product, 'unit', unit, 'pricePerPage', price_per_page, 'currency', currency, 'version', version) ORDER BY provider, product) FROM document_parse_pricing), '[]'::jsonb)
  ) INTO result;
  RETURN result;
 END IF;
 RAISE EXCEPTION 'invalid_console_kind';
END;
$$;
REVOKE ALL ON FUNCTION console_read_v1(text, integer, integer, text, text, uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION console_retry_v1(p_job uuid, p_key uuid, p_new uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE j jobs%ROWTYPE; asset uuid; result jsonb; previous console_retries%ROWTYPE; old_identity text;
BEGIN
 SELECT * INTO j FROM jobs WHERE id = p_job FOR UPDATE; IF NOT FOUND THEN RAISE EXCEPTION 'job_not_found'; END IF;
 SELECT * INTO previous FROM console_retries WHERE original_job_id = p_job;
 IF FOUND THEN SELECT to_jsonb(x) INTO result FROM jobs x WHERE x.id = previous.new_job_id; RETURN result; END IF;
 IF j.type <> 'document.parse' OR j.state NOT IN ('failed', 'dead_lettered') THEN RAISE EXCEPTION 'retry_blocked'; END IF;
 IF EXISTS (SELECT 1 FROM ai_budget_reservations WHERE job_id = p_job AND state IN ('reserved', 'unknown')) THEN RAISE EXCEPTION 'retry_blocked'; END IF;
 IF EXISTS (SELECT 1 FROM document_parse_usage WHERE job_id = p_job AND state IN ('reserved', 'unknown')) THEN RAISE EXCEPTION 'retry_blocked'; END IF;
 IF NOT EXISTS (SELECT 1 FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id WHERE w.id = j.workspace_id AND w.deleted_at IS NULL AND m.learner_id = j.learner_id AND m.role IN ('owner', 'editor')) THEN RAISE EXCEPTION 'retry_blocked'; END IF;
 SELECT sa.id INTO asset FROM source_assets sa JOIN document_versions v ON v.id = sa.document_version_id WHERE v.id = j.resource_id AND sa.kind = 'original' AND sa.upload_state = 'uploaded' AND sa.scan_status = 'clean' AND sa.sha256 = sa.scanned_sha256 LIMIT 1;
 IF asset IS NULL THEN RAISE EXCEPTION 'retry_blocked'; END IF;
 old_identity := current_setting('app.learner_id', true); PERFORM set_config('app.learner_id', j.learner_id::text, true);
 result := reparse_uploaded_document_v1(asset, 'admin:' || p_key::text, p_new, p_new);
 PERFORM set_config('app.learner_id', coalesce(old_identity, ''), true);
 INSERT INTO console_retries(original_job_id, request_key, new_job_id) VALUES (p_job, p_key, (result->>'id')::uuid);
 INSERT INTO console_audit(action, target, details) VALUES ('task.retry', p_job::text, jsonb_build_object('newJobId', result->>'id'));
 RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION console_retry_v1(uuid, uuid, uuid) FROM PUBLIC;

DROP FUNCTION IF EXISTS document_visual_authorized_v1(uuid);

DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname, 'start_document_parse_v1(uuid,timestamptz)', 'EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION reserve_document_parse_v1(uuid,integer,uuid,text,text,integer),settle_document_parse_v1(uuid,integer,uuid,text,jsonb) TO %I', r.rolname);
 END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname, 'console_budget_v1(text,numeric,integer)', 'EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION console_parse_budget_v1(text,integer,numeric,integer),console_parse_pricing_v1(text,text,numeric,integer) TO %I', r.rolname);
 END LOOP;
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sushua_console_write') THEN
  GRANT EXECUTE ON FUNCTION console_parse_budget_v1(text, integer, numeric, integer), console_parse_pricing_v1(text, text, numeric, integer) TO sushua_console_write;
 END IF;
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sushua_console_read') THEN
  GRANT EXECUTE ON FUNCTION console_read_v1(text, integer, integer, text, text, uuid) TO sushua_console_read;
 END IF;
END $$;
