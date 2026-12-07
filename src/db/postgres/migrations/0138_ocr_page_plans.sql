-- One immutable selected page set per document version; each invocation is billed separately.
ALTER TABLE document_versions ADD COLUMN parse_coverage jsonb;
CREATE TABLE document_ocr_plans(document_version_id uuid PRIMARY KEY REFERENCES document_versions(id), workspace_id uuid NOT NULL REFERENCES workspaces(id),pages integer[] NOT NULL CHECK(cardinality(pages)<=80),created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE document_ocr_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_ocr_plans FORCE ROW LEVEL SECURITY;
CREATE FUNCTION claim_document_ocr_pages_v2(p_job uuid,p_attempt integer,p_pages integer[]) RETURNS integer[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j jobs%ROWTYPE; selected integer[];
BEGIN
 SELECT * INTO j FROM jobs WHERE id=p_job AND type='document.parse' AND state='running' AND attempt=p_attempt AND timeout_at>now() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'document_parse_job_not_running'; END IF;
 IF cardinality(p_pages)>80 OR EXISTS(SELECT 1 FROM unnest(p_pages) n WHERE n<1) OR cardinality(p_pages)<>(SELECT count(DISTINCT n) FROM unnest(p_pages)n) THEN RAISE EXCEPTION 'invalid_ocr_page_plan'; END IF;
 INSERT INTO document_ocr_plans(document_version_id,workspace_id,pages) VALUES(j.resource_id,j.workspace_id,p_pages) ON CONFLICT DO NOTHING;
 SELECT pages INTO selected FROM document_ocr_plans WHERE document_version_id=j.resource_id;
 RETURN selected;
END $$;
CREATE FUNCTION save_document_coverage_v2(p_job uuid,p_attempt integer,p_coverage jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$ BEGIN
 PERFORM 1 FROM jobs WHERE id=p_job AND type='document.parse' AND state='running' AND attempt=p_attempt AND timeout_at>now() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'document_parse_job_not_running'; END IF;
 UPDATE document_versions SET parse_coverage=p_coverage WHERE id=(SELECT resource_id FROM jobs WHERE id=p_job);
END $$;
REVOKE ALL ON FUNCTION claim_document_ocr_pages_v2(uuid,integer,integer[]),save_document_coverage_v2(uuid,integer,jsonb) FROM PUBLIC;
-- Older ledger allowed only one OCR request per job attempt. Isolated-page calls require multiple reservations.
DO $$ DECLARE c record; BEGIN FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='document_parse_usage'::regclass AND contype='u' AND pg_get_constraintdef(oid) LIKE '%job_id, job_attempt%' LOOP EXECUTE format('ALTER TABLE document_parse_usage DROP CONSTRAINT %I',c.conname); END LOOP; END $$;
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
DO $$ DECLARE r record; BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'reserve_document_parse_v1(uuid,integer,uuid,text,text,integer)','EXECUTE') LOOP
 EXECUTE format('GRANT EXECUTE ON FUNCTION claim_document_ocr_pages_v2(uuid,integer,integer[]),save_document_coverage_v2(uuid,integer,jsonb) TO %I',r.rolname);
END LOOP; END $$;
