-- 文档解析账本切换到百度通用 OCR（standard general_basic）。
-- 保留 document_parse_pricing / document_parse_usage / document_parse_limits 表，
-- 仅把函数内硬编码的 provider/product 校验从 textin/xparse 换成 baidu-ocr/general-basic，
-- 并迁移计费行（历史 usage 行自带单价快照，不受影响）。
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

CREATE OR REPLACE FUNCTION console_parse_pricing_v1(p_provider text, p_product text, p_price numeric, p_version integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v integer; old_price numeric;
BEGIN
  IF p_provider IS DISTINCT FROM 'baidu-ocr' OR p_product IS DISTINCT FROM 'general-basic'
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
REVOKE ALL ON FUNCTION console_parse_pricing_v1(text, text, numeric, integer) FROM PUBLIC;

-- 计费行迁移：本地按未定价口径（0 单价）放行，线上由 console 调整。
INSERT INTO console_audit(action, target, details)
SELECT 'parse_pricing.migrate', 'textin/xparse->baidu-ocr/general-basic',
       jsonb_build_object('beforePrice', min(price_per_page), 'afterPrice', 0)
FROM document_parse_pricing WHERE provider = 'textin' AND product = 'xparse';

INSERT INTO document_parse_pricing(provider, product, price_per_page, version)
VALUES ('baidu-ocr', 'general-basic', 0, 0)
ON CONFLICT (provider, product) DO NOTHING;

DELETE FROM document_parse_pricing WHERE provider = 'textin' AND product = 'xparse';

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
