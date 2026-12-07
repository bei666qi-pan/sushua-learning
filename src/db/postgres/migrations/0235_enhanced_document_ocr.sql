-- Per-page paid enhancement. Frozen originals and published source blocks are never rewritten.
CREATE TABLE document_ocr_policy (
 id boolean PRIMARY KEY DEFAULT true CHECK(id), enabled boolean NOT NULL DEFAULT true,
 auto_enabled boolean NOT NULL DEFAULT true, max_document_pages integer NOT NULL DEFAULT 20 CHECK(max_document_pages BETWEEN 1 AND 80),
 max_document_cost numeric(14,6) NOT NULL DEFAULT 1 CHECK(max_document_cost BETWEEN 0 AND 1000),
 max_daily_cost numeric(14,6) NOT NULL DEFAULT 10 CHECK(max_daily_cost BETWEEN 0 AND 100000),
 min_chars integer NOT NULL DEFAULT 8 CHECK(min_chars BETWEEN 0 AND 100),
 low_confidence numeric NOT NULL DEFAULT .75 CHECK(low_confidence BETWEEN 0 AND 1),
 low_confidence_ratio numeric NOT NULL DEFAULT .5 CHECK(low_confidence_ratio BETWEEN .01 AND 1),
 version integer NOT NULL DEFAULT 0 CHECK(version>=0)
);
INSERT INTO document_ocr_policy(id) VALUES(true);
INSERT INTO document_parse_pricing(provider,product,price_per_page,version) VALUES('baidu-ocr','paddleocr-vl',.05,0) ON CONFLICT DO NOTHING;
CREATE TABLE document_ocr_enhancements (
 document_version_id uuid NOT NULL REFERENCES document_versions(id), page_number integer NOT NULL CHECK(page_number BETWEEN 1 AND 10000),
 workspace_id uuid NOT NULL REFERENCES workspaces(id), job_id uuid NOT NULL REFERENCES jobs(id), job_attempt integer NOT NULL,
 reservation_id uuid REFERENCES document_parse_usage(id), source_sha256 text NOT NULL CHECK(source_sha256 ~ '^[0-9a-f]{64}$'),
 state text NOT NULL CHECK(state IN('submitting','submitted','settled','failed','unknown','blocked')),
 provider_task_id text, result jsonb, error_code text, reason text NOT NULL,
 policy_snapshot jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(document_version_id,page_number)
);
CREATE TABLE document_ocr_review_jobs (
 job_id uuid PRIMARY KEY REFERENCES jobs(id), document_version_id uuid NOT NULL REFERENCES document_versions(id),
 page_number integer NOT NULL CHECK(page_number BETWEEN 1 AND 10000), UNIQUE(document_version_id,page_number)
);
REVOKE ALL ON document_ocr_policy,document_ocr_enhancements,document_ocr_review_jobs FROM PUBLIC;
CREATE TABLE document_ocr_basic_results (
 document_version_id uuid NOT NULL REFERENCES document_versions(id), page_number integer NOT NULL,
 source_sha256 text NOT NULL, result jsonb NOT NULL, risk text, enhancement_error text,
 PRIMARY KEY(document_version_id,page_number)
);
REVOKE ALL ON document_ocr_basic_results FROM PUBLIC;
CREATE FUNCTION read_document_ocr_policy_v1() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT jsonb_build_object('enabled',enabled,'autoEnabled',auto_enabled,'maxDocumentPages',max_document_pages,'maxDocumentCost',max_document_cost,'maxDailyCost',max_daily_cost,'minChars',min_chars,'lowConfidence',low_confidence,'lowConfidenceRatio',low_confidence_ratio,'version',p.version,'pricePerPage',r.price_per_page,'priceVersion',r.version)
 FROM document_ocr_policy p JOIN document_parse_pricing r ON r.provider='baidu-ocr' AND r.product='paddleocr-vl' WHERE id;
$$;
CREATE FUNCTION console_document_ocr_read_v1() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$ SELECT read_document_ocr_policy_v1(); $$;
CREATE FUNCTION console_document_ocr_save_v1(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE old jsonb;BEGIN
 IF p IS NULL OR jsonb_typeof(p)<>'object' OR (SELECT count(*) FROM jsonb_object_keys(p))<>11
 OR jsonb_typeof(p->'enabled')<>'boolean' OR jsonb_typeof(p->'autoEnabled')<>'boolean'
 OR (p->>'maxDocumentPages')::numeric NOT BETWEEN 1 AND 80 OR (p->>'maxDocumentPages')::numeric<>trunc((p->>'maxDocumentPages')::numeric)
 OR (p->>'maxDocumentCost')::numeric NOT BETWEEN 0 AND 1000 OR (p->>'maxDailyCost')::numeric NOT BETWEEN 0 AND 100000
 OR (p->>'minChars')::numeric NOT BETWEEN 0 AND 100 OR (p->>'minChars')::numeric<>trunc((p->>'minChars')::numeric)
 OR (p->>'lowConfidence')::numeric NOT BETWEEN 0 AND 1 OR (p->>'lowConfidenceRatio')::numeric NOT BETWEEN .01 AND 1
 OR (p->>'pricePerPage')::numeric NOT BETWEEN .000001 AND 1000 THEN RAISE EXCEPTION 'invalid_document_ocr_policy';END IF;
 PERFORM 1 FROM document_ocr_policy WHERE id FOR UPDATE;
 PERFORM 1 FROM document_parse_pricing WHERE provider='baidu-ocr' AND product='paddleocr-vl' FOR UPDATE;
 old:=read_document_ocr_policy_v1();
 IF old->>'version' IS DISTINCT FROM p->>'version' OR old->>'priceVersion' IS DISTINCT FROM p->>'priceVersion' THEN RAISE EXCEPTION 'document_ocr_policy_conflict';END IF;
 UPDATE document_ocr_policy SET enabled=(p->>'enabled')::boolean,auto_enabled=(p->>'autoEnabled')::boolean,max_document_pages=(p->>'maxDocumentPages')::integer,max_document_cost=(p->>'maxDocumentCost')::numeric,max_daily_cost=(p->>'maxDailyCost')::numeric,min_chars=(p->>'minChars')::integer,low_confidence=(p->>'lowConfidence')::numeric,low_confidence_ratio=(p->>'lowConfidenceRatio')::numeric,version=version+1 WHERE id;
 UPDATE document_parse_pricing SET price_per_page=(p->>'pricePerPage')::numeric,version=version+1 WHERE provider='baidu-ocr' AND product='paddleocr-vl';
 INSERT INTO console_audit(action,target,details) VALUES('document.ocr.policy','site',jsonb_build_object('before',old,'after',read_document_ocr_policy_v1()));
 RETURN read_document_ocr_policy_v1();
END $$;
-- Reuse existing scoped accounting and energy checks, adding the second product only.
DO $$ DECLARE d text;BEGIN
 d:=pg_get_functiondef('reserve_document_parse_before_energy_v1(uuid,integer,uuid,text,text,integer)'::regprocedure);
 IF position('p_product IS DISTINCT FROM ''general-basic''' IN d)=0 THEN RAISE EXCEPTION 'unexpected_parse_ledger_definition';END IF;
 d:=replace(d,'p_product IS DISTINCT FROM ''general-basic''','(p_product IS NULL OR p_product NOT IN (''general-basic'',''paddleocr-vl''))');EXECUTE d;
END $$;
CREATE FUNCTION claim_document_ocr_enhancement_v1(p_job uuid,p_attempt integer,p_page integer,p_hash text,p_reason text,p_reservation uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j jobs%ROWTYPE;e document_ocr_enhancements%ROWTYPE;policy jsonb;price numeric;reserved uuid;used_pages integer;used_cost numeric;daily_cost numeric;selected integer[];BEGIN
 SELECT * INTO j FROM jobs WHERE id=p_job AND type='document.parse' AND state='running' AND attempt=p_attempt AND timeout_at>now() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'document_parse_job_not_running';END IF;
 PERFORM assert_learner_access_v1(j.learner_id);
 IF p_page IS NULL OR p_page NOT BETWEEN 1 AND 10000 OR p_hash IS NULL OR p_hash!~'^[0-9a-f]{64}$' OR p_reason IS NULL OR p_reason!~'^[a-z_]{1,60}$' THEN RAISE EXCEPTION 'invalid_ocr_enhancement';END IF;
 PERFORM 1 FROM document_versions WHERE id=j.resource_id AND workspace_id=j.workspace_id FOR UPDATE;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM workspace_members WHERE workspace_id=j.workspace_id AND learner_id=j.learner_id AND role IN('owner','editor')) THEN RAISE EXCEPTION 'ocr_enhancement_not_found';END IF;
 SELECT * INTO e FROM document_ocr_enhancements WHERE document_version_id=j.resource_id AND page_number=p_page FOR UPDATE;
 IF FOUND AND e.state<>'blocked' THEN
  IF e.source_sha256<>p_hash THEN RAISE EXCEPTION 'ocr_enhancement_source_conflict';END IF;
  RETURN to_jsonb(e)||jsonb_build_object('canSubmit',false);
 END IF;
 -- Serialize the additional hard budget independently of site-wide observe/unlimited mode.
 PERFORM 1 FROM document_ocr_policy WHERE id FOR UPDATE;policy:=read_document_ocr_policy_v1();
 IF NOT (policy->>'enabled')::boolean OR (p_reason NOT IN('manual','upload_preference') AND NOT (policy->>'autoEnabled')::boolean) THEN
  RETURN jsonb_build_object('state','blocked','error_code','enhanced_ocr_disabled');END IF;
 price:=(policy->>'pricePerPage')::numeric;
 SELECT count(*),coalesce(sum(CASE WHEN state='settled' THEN cost ELSE estimated_pages*unit_price END),0) INTO used_pages,used_cost FROM document_parse_usage WHERE document_version_id=j.resource_id AND product='paddleocr-vl' AND state IN('reserved','settled','unknown');
 SELECT coalesce(sum(CASE WHEN state='settled' THEN cost ELSE estimated_pages*unit_price END),0) INTO daily_cost FROM document_parse_usage WHERE product='paddleocr-vl' AND state IN('reserved','settled','unknown') AND created_at>=date_trunc('day',now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai';
 IF used_pages+1>(policy->>'maxDocumentPages')::integer OR used_cost+price>(policy->>'maxDocumentCost')::numeric OR daily_cost+price>(policy->>'maxDailyCost')::numeric THEN
  RETURN jsonb_build_object('state','blocked','error_code','enhanced_ocr_budget_exceeded');END IF;
 INSERT INTO document_ocr_plans(document_version_id,workspace_id,pages) VALUES(j.resource_id,j.workspace_id,ARRAY[p_page]) ON CONFLICT DO NOTHING;
 SELECT pages INTO selected FROM document_ocr_plans WHERE document_version_id=j.resource_id FOR UPDATE;
 IF NOT(p_page=ANY(selected)) THEN
  IF cardinality(selected)>=80 THEN RETURN jsonb_build_object('state','blocked','error_code','enhanced_ocr_page_limit');END IF;
  UPDATE document_ocr_plans SET pages=array_append(selected,p_page) WHERE document_version_id=j.resource_id;
 END IF;
 reserved:=reserve_document_parse_v1(p_job,p_attempt,p_reservation,'baidu-ocr','paddleocr-vl',1);
 IF reserved IS NULL THEN RETURN jsonb_build_object('state','blocked','error_code','parse_budget_exceeded');END IF;
 INSERT INTO document_ocr_enhancements(document_version_id,page_number,workspace_id,job_id,job_attempt,reservation_id,source_sha256,state,reason,policy_snapshot)
 VALUES(j.resource_id,p_page,j.workspace_id,p_job,p_attempt,reserved,p_hash,'submitting',p_reason,policy)
 ON CONFLICT(document_version_id,page_number) DO UPDATE SET job_id=excluded.job_id,job_attempt=excluded.job_attempt,reservation_id=excluded.reservation_id,source_sha256=excluded.source_sha256,state='submitting',reason=excluded.reason,policy_snapshot=excluded.policy_snapshot,error_code=NULL,updated_at=now()
 RETURNING * INTO e;
 RETURN to_jsonb(e)||jsonb_build_object('canSubmit',true);
END $$;
CREATE FUNCTION finish_document_ocr_enhancement_v1(p_job uuid,p_attempt integer,p_page integer,p_state text,p_task text,p_result jsonb,p_error text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE e document_ocr_enhancements%ROWTYPE;j jobs%ROWTYPE;BEGIN
 SELECT * INTO j FROM jobs WHERE id=p_job AND type='document.parse' AND state IN('running','cancel_requested') AND attempt=p_attempt AND timeout_at>now() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'document_parse_job_not_running';END IF;
 SELECT * INTO e FROM document_ocr_enhancements WHERE document_version_id=j.resource_id AND page_number=p_page FOR UPDATE;
 IF NOT FOUND OR p_state NOT IN('submitted','settled','failed','unknown') OR (p_task IS NOT NULL AND length(p_task) NOT BETWEEN 1 AND 240) OR (p_error IS NOT NULL AND p_error!~'^[a-z][a-z0-9_.-]{0,119}$') THEN RAISE EXCEPTION 'invalid_ocr_enhancement_state';END IF;
 IF e.state='settled' THEN IF p_state='settled' AND e.result=p_result THEN RETURN;END IF;RAISE EXCEPTION 'ocr_enhancement_state_conflict';END IF;
 IF e.state='failed' OR (e.provider_task_id IS NOT NULL AND e.provider_task_id IS DISTINCT FROM p_task) OR (p_state IN('submitted','settled') AND p_task IS NULL) THEN RAISE EXCEPTION 'ocr_enhancement_state_conflict';END IF;
 IF p_state='settled' THEN
  IF p_result IS NULL OR jsonb_typeof(p_result)<>'object' OR p_result->>'irObjectKey' NOT LIKE 'tenant/'||e.workspace_id||'/%/'||e.document_version_id||'/ir/%' OR length(p_result::text)>16384 THEN RAISE EXCEPTION 'invalid_ocr_enhancement_result';END IF;
  PERFORM settle_document_parse_v1(e.job_id,e.job_attempt,e.reservation_id,'settled',jsonb_build_object('pages',1,'requestId',p_task,'engineVersion','paddleocr-vl-v1','durationMs',0,'parseMode','auto'));
 ELSIF p_state IN('failed','unknown') THEN
  PERFORM settle_document_parse_v1(e.job_id,e.job_attempt,e.reservation_id,p_state,jsonb_build_object('errorCode',coalesce(p_error,'ocr_unavailable')));
 END IF;
 UPDATE document_ocr_enhancements SET state=p_state,provider_task_id=coalesce(provider_task_id,p_task),result=coalesce(p_result,result),error_code=p_error,updated_at=now() WHERE document_version_id=e.document_version_id AND page_number=p_page;
END $$;
CREATE FUNCTION request_document_ocr_review_v1(p_version uuid,p_page integer,p_job uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE dv document_versions%ROWTYPE;sa source_assets%ROWTYPE;j jobs%ROWTYPE;e document_ocr_enhancements%ROWTYPE;BEGIN
 PERFORM assert_learner_access_v1(app_current_learner_id());
 SELECT v.* INTO dv FROM document_versions v JOIN documents d ON d.id=v.document_id AND d.deleted_at IS NULL
 JOIN workspace_members m ON m.workspace_id=v.workspace_id AND m.learner_id=app_current_learner_id() AND m.role IN('owner','editor') WHERE v.id=p_version FOR UPDATE OF v;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM pages WHERE document_version_id=p_version AND page_number=p_page) THEN RAISE EXCEPTION 'ocr_review_not_found';END IF;
 SELECT * INTO sa FROM source_assets WHERE document_version_id=p_version AND kind='original' AND upload_state='uploaded' AND scan_status='clean' AND scanned_sha256=sha256 ORDER BY created_at LIMIT 1;
 IF NOT FOUND OR sa.original_retention_state<>'retained' THEN RAISE EXCEPTION 'ocr_review_source_expired';END IF;
 IF sa.mime_type NOT IN('application/pdf','image/png','image/jpeg','image/webp','image/bmp','image/tiff') THEN RAISE EXCEPTION 'ocr_review_format_unsupported';END IF;
 SELECT jobs.* INTO j FROM document_ocr_review_jobs r JOIN jobs ON jobs.id=r.job_id WHERE r.document_version_id=p_version AND r.page_number=p_page;
 IF FOUND AND j.state IN('queued','running','cancel_requested','succeeded') THEN RETURN to_jsonb(j);END IF;
 SELECT * INTO e FROM document_ocr_enhancements WHERE document_version_id=p_version AND page_number=p_page;
 IF e.state='settled' THEN SELECT * INTO j FROM jobs WHERE id=e.job_id;RETURN to_jsonb(j);END IF;
 IF e.state IN('submitting','unknown') AND e.provider_task_id IS NULL THEN RAISE EXCEPTION 'enhanced_ocr_submission_unknown';END IF;
 IF NOT (read_document_ocr_policy_v1()->>'enabled')::boolean THEN RAISE EXCEPTION 'enhanced_ocr_disabled';END IF;
 INSERT INTO jobs(id,resource_id,type,workspace_id,idempotency_key,request_hash,schema_version,trace_id,learner_id,priority,budget,state,progress,attempt,max_attempts,run_after,requested_at,updated_at)
 VALUES(p_job,p_version,'document.parse',dv.workspace_id,'ocr-review:'||p_version||':'||p_page||':'||p_job,md5(p_version::text)||md5(p_page::text),1,p_job,app_current_learner_id(),0,'{}','queued',jsonb_build_object('phase','queued','percent',0,'updatedAt',now()),0,5,now(),now(),now()) RETURNING * INTO j;
 INSERT INTO document_ocr_review_jobs VALUES(p_job,p_version,p_page) ON CONFLICT(document_version_id,page_number) DO UPDATE SET job_id=excluded.job_id;
 RETURN to_jsonb(j);
END $$;
CREATE FUNCTION start_document_ocr_review_v1(p_job uuid,p_attempt integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r document_ocr_review_jobs%ROWTYPE;v jsonb;BEGIN
 SELECT * INTO r FROM document_ocr_review_jobs WHERE job_id=p_job;
 IF NOT FOUND THEN RETURN NULL;END IF;
 PERFORM assert_job_attempt_v1(p_job,p_attempt,'document.parse');
 SELECT jsonb_build_object('job_id',j.id,'workspace_id',dv.workspace_id,'document_id',dv.document_id,'document_version_id',dv.id,'source_asset_id',sa.id,'source_object_key',sa.object_key,'source_sha256',sa.sha256,'size_bytes',sa.size_bytes,'mime_type',sa.mime_type,'parse_config',dv.parse_config||jsonb_build_object('ocrPageNumber',r.page_number),'ir_schema_version',dv.ir_schema_version,'parse_status','parsing') INTO v
 FROM jobs j JOIN document_versions dv ON dv.id=j.resource_id JOIN documents d ON d.id=dv.document_id AND d.deleted_at IS NULL
 JOIN workspace_members m ON m.workspace_id=dv.workspace_id AND m.learner_id=j.learner_id AND m.role IN('owner','editor')
 JOIN source_assets sa ON sa.document_version_id=dv.id AND sa.kind='original' AND sa.scan_status='clean' AND sa.upload_state='uploaded' AND sa.original_retention_state='retained'
 WHERE j.id=p_job ORDER BY sa.created_at LIMIT 1;
 IF v IS NULL THEN RAISE EXCEPTION 'ocr_review_not_found';END IF;RETURN v;
END $$;
CREATE FUNCTION read_document_ocr_review_v1(p_version uuid,p_page integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE w uuid;can_write boolean;supported boolean;e document_ocr_enhancements%ROWTYPE;j jobs%ROWTYPE;risk text;BEGIN
 SELECT v.workspace_id, m.role IN('owner','editor'),EXISTS(SELECT 1 FROM source_assets sa WHERE sa.document_version_id=v.id AND sa.kind='original' AND sa.scan_status='clean' AND sa.original_retention_state='retained' AND sa.mime_type IN('application/pdf','image/png','image/jpeg','image/webp','image/bmp','image/tiff')) INTO w,can_write,supported
 FROM document_versions v JOIN documents d ON d.id=v.document_id AND d.deleted_at IS NULL JOIN workspace_members m ON m.workspace_id=v.workspace_id AND m.learner_id=app_current_learner_id()
 WHERE v.id=p_version AND EXISTS(SELECT 1 FROM pages WHERE document_version_id=v.id AND page_number=p_page);
 IF NOT FOUND THEN RAISE EXCEPTION 'ocr_review_not_found';END IF;
 SELECT * INTO e FROM document_ocr_enhancements WHERE document_version_id=p_version AND page_number=p_page;
 SELECT jobs.* INTO j FROM document_ocr_review_jobs r JOIN jobs ON jobs.id=r.job_id WHERE r.document_version_id=p_version AND r.page_number=p_page;
 IF j.id IS NULL AND e.job_id IS NOT NULL THEN SELECT * INTO j FROM jobs WHERE id=e.job_id;END IF;
 SELECT x->>'reason' INTO risk FROM document_versions v CROSS JOIN LATERAL jsonb_array_elements(coalesce(v.parse_coverage->'pages','[]')) x WHERE v.id=p_version AND (x->>'pageNumber')::integer=p_page;
 RETURN jsonb_build_object('enabled',(read_document_ocr_policy_v1()->>'enabled')::boolean,'canEnhance',can_write AND supported,'state',coalesce(CASE WHEN e.state='settled' THEN e.state ELSE j.state::text END,e.state,'none'),'errorCode',coalesce(e.error_code,j.error_code),'riskReason',coalesce(e.reason,(SELECT b.risk FROM document_ocr_basic_results b WHERE b.document_version_id=p_version AND b.page_number=p_page),risk),'enhancementError',(SELECT b.enhancement_error FROM document_ocr_basic_results b WHERE b.document_version_id=p_version AND b.page_number=p_page),'result',e.result);
END $$;
REVOKE ALL ON FUNCTION read_document_ocr_policy_v1(),console_document_ocr_read_v1(),console_document_ocr_save_v1(jsonb),claim_document_ocr_enhancement_v1(uuid,integer,integer,text,text,uuid),finish_document_ocr_enhancement_v1(uuid,integer,integer,text,text,jsonb,text),request_document_ocr_review_v1(uuid,integer,uuid),start_document_ocr_review_v1(uuid,integer),read_document_ocr_review_v1(uuid,integer) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'start_document_parse_v1(uuid,timestamptz)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION read_document_ocr_policy_v1(),claim_document_ocr_enhancement_v1(uuid,integer,integer,text,text,uuid),finish_document_ocr_enhancement_v1(uuid,integer,integer,text,text,jsonb,text),request_document_ocr_review_v1(uuid,integer,uuid),start_document_ocr_review_v1(uuid,integer),read_document_ocr_review_v1(uuid,integer) TO %I',r.rolname);
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='sushua_console_read') THEN GRANT EXECUTE ON FUNCTION console_document_ocr_read_v1() TO sushua_console_read;END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='sushua_console_write') THEN GRANT EXECUTE ON FUNCTION console_document_ocr_save_v1(jsonb) TO sushua_console_write;END IF;
END $$;
CREATE FUNCTION document_ocr_basic_result_v1(p_job uuid,p_attempt integer,p_page integer,p_hash text,p_result jsonb DEFAULT NULL,p_risk text DEFAULT NULL,p_error text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j jobs%ROWTYPE;r document_ocr_basic_results%ROWTYPE;BEGIN
 SELECT * INTO j FROM jobs WHERE id=p_job AND type='document.parse' AND state='running' AND attempt=p_attempt AND timeout_at>now() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'document_parse_job_not_running';END IF;
 IF p_page NOT BETWEEN 1 AND 10000 OR p_hash!~'^[0-9a-f]{64}$' OR (p_risk IS NOT NULL AND p_risk!~'^[a-z_]{1,60}$') OR (p_error IS NOT NULL AND p_error!~'^[a-z_]{1,120}$') THEN RAISE EXCEPTION 'invalid_ocr_basic_result';END IF;
 IF p_result IS NOT NULL THEN
  IF p_result->>'irObjectKey' NOT LIKE 'tenant/'||j.workspace_id||'/%/'||j.resource_id||'/ir/%' OR length(p_result::text)>16384 THEN RAISE EXCEPTION 'invalid_ocr_basic_result';END IF;
  INSERT INTO document_ocr_basic_results VALUES(j.resource_id,p_page,p_hash,p_result,p_risk,p_error)
  ON CONFLICT(document_version_id,page_number) DO UPDATE SET result=excluded.result,risk=excluded.risk,enhancement_error=excluded.enhancement_error WHERE document_ocr_basic_results.source_sha256=excluded.source_sha256;
 END IF;
 SELECT * INTO r FROM document_ocr_basic_results WHERE document_version_id=j.resource_id AND page_number=p_page AND source_sha256=p_hash;RETURN to_jsonb(r);
END $$;
REVOKE ALL ON FUNCTION document_ocr_basic_result_v1(uuid,integer,integer,text,jsonb,text,text) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'start_document_parse_v1(uuid,timestamptz)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION document_ocr_basic_result_v1(uuid,integer,integer,text,jsonb,text,text) TO %I',r.rolname);END LOOP;
END $$;
CREATE FUNCTION read_document_ocr_notice_v1(p_version uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE notice jsonb;BEGIN
 IF NOT EXISTS(SELECT 1 FROM document_versions v JOIN workspace_members m ON m.workspace_id=v.workspace_id AND m.learner_id=app_current_learner_id() WHERE v.id=p_version) THEN RAISE EXCEPTION 'ocr_review_not_found';END IF;
 SELECT CASE WHEN count(*)>0 THEN jsonb_build_object('pageCount',count(*),'budgetLimited',bool_or(b.enhancement_error IN('enhanced_ocr_budget_exceeded','enhanced_ocr_page_limit','parse_budget_exceeded'))) END INTO notice
 FROM document_ocr_basic_results b LEFT JOIN document_ocr_enhancements e ON e.document_version_id=b.document_version_id AND e.page_number=b.page_number
 WHERE b.document_version_id=p_version AND b.enhancement_error IS NOT NULL AND e.state IS DISTINCT FROM 'settled';
 RETURN notice;
END $$;
REVOKE ALL ON FUNCTION read_document_ocr_notice_v1(uuid) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'start_document_parse_v1(uuid,timestamptz)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION read_document_ocr_notice_v1(uuid) TO %I',r.rolname);END LOOP;END $$;
