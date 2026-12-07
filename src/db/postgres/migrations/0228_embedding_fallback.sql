ALTER INDEX library_embedding_call_budget RENAME TO library_embedding_call_created;
-- Separate metered credentials/policy; reuse the site's five budget accounts.
CREATE TABLE library_embedding_policy(
 id boolean PRIMARY KEY DEFAULT true CHECK(id),version integer NOT NULL DEFAULT 0,
 mode text NOT NULL DEFAULT 'auto' CHECK(mode IN('auto','subscription_only','metered_only','disabled')),
 model text NOT NULL DEFAULT 'doubao-embedding-vision-251215' CHECK(model ~ '^(doubao-embedding-vision(-251215)?|ep-[a-zA-Z0-9-]{1,120})$'),
 timeout_ms integer NOT NULL DEFAULT 15000 CHECK(timeout_ms BETWEEN 1000 AND 30000),
 input_per_million numeric(14,6) CHECK(input_per_million>0 AND input_per_million<=100000),rate_version text NOT NULL DEFAULT 'unconfigured' CHECK(rate_version ~ '^[a-zA-Z0-9_.-]{1,120}$'),
 secret jsonb,updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO library_embedding_policy(id) VALUES(true);
CREATE TABLE library_embedding_policy_history(version integer PRIMARY KEY,config jsonb NOT NULL,changed_by text NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE library_embedding_calls ADD COLUMN route text NOT NULL DEFAULT 'subscription' CHECK(route IN('subscription','metered'));
ALTER TABLE library_embedding_calls ADD COLUMN parent_call_id uuid REFERENCES library_embedding_calls(id) ON DELETE SET NULL;
ALTER TABLE library_embedding_calls ADD COLUMN fallback_reason text;
-- Financial audit survives erasure of derived passages and learning documents.
CREATE TABLE library_embedding_paid(
 id uuid PRIMARY KEY,learner_id uuid NOT NULL REFERENCES learners(id),source_workspace_id uuid REFERENCES workspaces(id) ON DELETE SET NULL,
 policy_version integer NOT NULL,model text NOT NULL,input_per_million numeric(14,6) NOT NULL,rate_version text NOT NULL,
 max_input_tokens integer NOT NULL,reserved_cost numeric(14,6) NOT NULL,
 actual_cost numeric(14,6),state text NOT NULL DEFAULT 'reserved' CHECK(state IN('reserved','unknown','settled','released')),
 usage jsonb,created_at timestamptz NOT NULL DEFAULT now(),finished_at timestamptz
);
CREATE TABLE library_embedding_paid_accounts(
 call_id uuid NOT NULL REFERENCES library_embedding_paid(id),scope text NOT NULL,scope_key text NOT NULL,bucket_start timestamptz NOT NULL,
 PRIMARY KEY(call_id,scope),FOREIGN KEY(scope,scope_key,bucket_start) REFERENCES ai_budget_accounts(scope,scope_key,bucket_start)
);
ALTER TABLE library_embedding_policy ENABLE ROW LEVEL SECURITY;ALTER TABLE library_embedding_policy FORCE ROW LEVEL SECURITY;
ALTER TABLE library_embedding_policy_history ENABLE ROW LEVEL SECURITY;ALTER TABLE library_embedding_policy_history FORCE ROW LEVEL SECURITY;
ALTER TABLE library_embedding_paid ENABLE ROW LEVEL SECURITY;ALTER TABLE library_embedding_paid FORCE ROW LEVEL SECURITY;
ALTER TABLE library_embedding_paid_accounts ENABLE ROW LEVEL SECURITY;ALTER TABLE library_embedding_paid_accounts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON library_embedding_policy,library_embedding_policy_history,library_embedding_paid,library_embedding_paid_accounts FROM PUBLIC;

CREATE FUNCTION library_embedding_policy_v1() RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$ SELECT to_jsonb(p) FROM library_embedding_policy p WHERE id $$;
CREATE FUNCTION reserve_library_embedding_call_v2(p_id uuid,p_workspace uuid,p_kind text,p_hash text,p_characters integer,p_source text,p_resource uuid,p_route text,p_parent uuid,p_reason text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF p_route NOT IN('subscription','metered') THEN RAISE EXCEPTION 'invalid_embedding_route';END IF;
 IF p_parent IS NOT NULL AND NOT EXISTS(SELECT 1 FROM library_embedding_calls WHERE id=p_parent AND learner_id=app_current_learner_id() AND state='rejected' AND kind=p_kind AND workspace_id IS NOT DISTINCT FROM p_workspace AND resource_id=p_resource AND error_code=p_reason AND error_code IN('embedding_http_429','capacity_site_full') AND created_at>now()-interval '2 minutes') THEN RAISE EXCEPTION 'invalid_embedding_fallback';END IF;
 PERFORM reserve_library_embedding_call_v1(p_id,p_workspace,p_kind,p_hash,p_characters,p_source,p_resource);
 UPDATE library_embedding_calls SET route=p_route,parent_call_id=p_parent,fallback_reason=p_reason WHERE id=p_id;
END $$;
CREATE FUNCTION reserve_library_embedding_paid_v1(p_id uuid,p_tokens integer,p_version integer) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE c library_embedding_calls%ROWTYPE;p library_embedding_policy%ROWTYPE;l record;k text;bucket timestamptz;person text;cap numeric;a ai_budget_accounts%ROWTYPE;
BEGIN
 SELECT * INTO c FROM library_embedding_calls WHERE id=p_id AND learner_id=app_current_learner_id() AND state='reserved' AND route='metered' FOR UPDATE;
 IF NOT FOUND OR p_tokens NOT BETWEEN 1 AND 20000 OR EXISTS(SELECT 1 FROM library_embedding_paid WHERE id=p_id) THEN RAISE EXCEPTION 'invalid_embedding_call';END IF;
 PERFORM assert_learner_access_v1(c.learner_id);
 IF NOT EXISTS(SELECT 1 FROM learner_feature_consents WHERE learner_id=c.learner_id AND feature='site_ai' AND revoked_at IS NULL) THEN RAISE EXCEPTION 'ai_consent_required';END IF;
 SELECT * INTO p FROM library_embedding_policy WHERE id FOR SHARE;
 p_tokens:=c.input_characters*4+512; -- derive the conservative hold from the bound input, never caller pricing
 IF p.version<>p_version THEN RAISE EXCEPTION 'embedding_policy_changed';END IF;
 IF p.mode='auto' AND c.parent_call_id IS NULL THEN RAISE EXCEPTION 'invalid_embedding_fallback';END IF;
 IF p.mode NOT IN('auto','metered_only') OR p.secret IS NULL OR p.input_per_million IS NULL THEN RAISE EXCEPTION 'embedding_metered_not_configured';END IF;
 IF (SELECT count(*) FROM ai_budget_limits)<>5 THEN RAISE EXCEPTION 'model_budget_not_configured';END IF;
 SELECT CASE WHEN user_id IS NULL THEN 'guest' ELSE 'learner' END INTO person FROM learners WHERE id=c.learner_id;
 cap:=ceil(p_tokens*p.input_per_million)/1000000;
 FOR l IN SELECT * FROM ai_budget_limits ORDER BY scope FOR SHARE LOOP
  IF l.scope IN('learner','guest') AND l.scope<>person THEN CONTINUE;END IF;
  k:=CASE l.scope WHEN 'site' THEN 'site' WHEN 'function' THEN 'library.embedding' WHEN 'task' THEN coalesce(c.energy_request_id,c.resource_id)::text ELSE c.learner_id::text END;
  bucket:=CASE WHEN l.scope='task' THEN '1970-01-01Z'::timestamptz ELSE date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' END;
  INSERT INTO ai_budget_accounts(scope,scope_key,bucket_start) VALUES(l.scope,k,bucket) ON CONFLICT DO NOTHING;
  SELECT * INTO a FROM ai_budget_accounts WHERE scope=l.scope AND scope_key=k AND bucket_start=bucket FOR UPDATE;
  IF budget_threshold_exceeded_v1('model.'||l.scope,k,p_id::text,a.reserved_cost+a.actual_cost+cap,l.limit_cost) THEN RETURN NULL;END IF;
 END LOOP;
 INSERT INTO library_embedding_paid(id,learner_id,source_workspace_id,policy_version,model,input_per_million,rate_version,max_input_tokens,reserved_cost)
 VALUES(p_id,c.learner_id,c.workspace_id,p.version,p.model,p.input_per_million,p.rate_version,p_tokens,cap);
 FOR l IN SELECT * FROM ai_budget_limits ORDER BY scope LOOP
  IF l.scope IN('learner','guest') AND l.scope<>person THEN CONTINUE;END IF;
  k:=CASE l.scope WHEN 'site' THEN 'site' WHEN 'function' THEN 'library.embedding' WHEN 'task' THEN coalesce(c.energy_request_id,c.resource_id)::text ELSE c.learner_id::text END;
  bucket:=CASE WHEN l.scope='task' THEN '1970-01-01Z'::timestamptz ELSE date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' END;
  UPDATE ai_budget_accounts SET reserved_cost=reserved_cost+cap,reserved_tokens=reserved_tokens+p_tokens,calls=calls+1 WHERE scope=l.scope AND scope_key=k AND bucket_start=bucket;
  INSERT INTO library_embedding_paid_accounts VALUES(p_id,l.scope,k,bucket);
 END LOOP;
 RETURN to_jsonb(p);
END $$;
CREATE FUNCTION finish_library_embedding_paid_v1(p_id uuid,p_state text,p_usage jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r library_embedding_paid%ROWTYPE;tokens integer;cost numeric;result jsonb;
BEGIN
 SELECT * INTO r FROM library_embedding_paid WHERE id=p_id AND learner_id=app_current_learner_id() FOR UPDATE;
 IF NOT FOUND OR p_state NOT IN('succeeded','rejected','unknown') THEN RAISE EXCEPTION 'invalid_embedding_outcome';END IF;
 IF r.state NOT IN('reserved','unknown') THEN RETURN r.usage;END IF;
 IF p_state='unknown' THEN UPDATE library_embedding_paid SET state='unknown',usage=p_usage WHERE id=p_id;RETURN p_usage;END IF;
 tokens:=CASE WHEN p_state='rejected' THEN 0 ELSE (p_usage->>'inputTokens')::integer END;
 IF tokens IS NULL OR tokens<0 OR tokens>2147483647 THEN RAISE EXCEPTION 'invalid_embedding_usage';END IF;
 cost:=ceil(tokens::numeric*r.input_per_million)/1000000;
 result:=coalesce(p_usage,'{}')||jsonb_build_object('basis','rate_calculated','cost',cost::text,'currency','CNY','inputPerMillion',r.input_per_million,'rateVersion',r.rate_version);
 UPDATE ai_budget_accounts a SET reserved_cost=greatest(0,a.reserved_cost-r.reserved_cost),reserved_tokens=greatest(0,a.reserved_tokens-r.max_input_tokens),actual_cost=a.actual_cost+cost,actual_tokens=a.actual_tokens+tokens
 FROM library_embedding_paid_accounts l WHERE l.call_id=p_id AND a.scope=l.scope AND a.scope_key=l.scope_key AND a.bucket_start=l.bucket_start;
 UPDATE library_embedding_paid SET state=CASE WHEN p_state='rejected' THEN 'released' ELSE 'settled' END,actual_cost=cost,usage=result,finished_at=now() WHERE id=p_id;
 RETURN result;
END $$;

CREATE FUNCTION console_embedding_save_v1(p_version integer,p_config jsonb,p_secret jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE p library_embedding_policy%ROWTYPE;
BEGIN
 SELECT * INTO p FROM library_embedding_policy WHERE id FOR UPDATE;
 IF p.version<>p_version THEN RAISE EXCEPTION 'embedding_version_conflict';END IF;
 IF (SELECT count(*) FROM jsonb_object_keys(p_config))<>5 OR NOT(p_config ?& ARRAY['mode','model','timeoutMs','inputPerMillion','rateVersion']) THEN RAISE EXCEPTION 'invalid_embedding_config';END IF;
 IF p_secret IS NOT NULL AND (NOT(p_secret ?& ARRAY['iv','tag','body']) OR length(p_secret::text)>10000) THEN RAISE EXCEPTION 'invalid_embedding_secret';END IF;
 UPDATE library_embedding_policy SET version=version+1,mode=p_config->>'mode',model=p_config->>'model',timeout_ms=(p_config->>'timeoutMs')::integer,input_per_million=(p_config->>'inputPerMillion')::numeric,rate_version=p_config->>'rateVersion',secret=coalesce(p_secret,secret),updated_at=now() WHERE id;
 IF (p_config->>'mode')='metered_only' AND (SELECT secret IS NULL OR input_per_million IS NULL FROM library_embedding_policy WHERE id) THEN RAISE EXCEPTION 'invalid_embedding_config';END IF;
 INSERT INTO library_embedding_policy_history SELECT version,to_jsonb(c)-'secret',session_user,now() FROM library_embedding_policy c WHERE id;
 INSERT INTO console_audit(action,target,details) VALUES('embedding.config','site',jsonb_build_object('version',p_version+1,'config',p_config,'credentialChanged',p_secret IS NOT NULL,'actor',session_user));
 RETURN jsonb_build_object('version',p_version+1);
END $$;
CREATE FUNCTION console_embedding_read_v1() RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT jsonb_build_object('version',p.version,'config',jsonb_build_object('mode',p.mode,'model',p.model,'timeoutMs',p.timeout_ms,'inputPerMillion',p.input_per_million::text,'rateVersion',p.rate_version),'configured',p.secret IS NOT NULL,'asOf',now(),
 'queue',(SELECT coalesce(jsonb_object_agg(state,n),'{}') FROM(SELECT state,count(*) n FROM library_embedding_chunks GROUP BY state)t),
 'summary',(SELECT jsonb_build_object('calls',count(*),'fallbacks',count(*) FILTER(WHERE route='metered'),'failures',count(*) FILTER(WHERE state IN('rejected','unknown')),'unknown',count(*) FILTER(WHERE state='unknown')) FROM library_embedding_calls WHERE created_at>=now()-interval '24 hours'),
 'costs',(SELECT jsonb_build_object('actual',coalesce(sum(actual_cost),0),'held',coalesce(sum(reserved_cost) FILTER(WHERE state IN('reserved','unknown')),0),'unknown',count(*) FILTER(WHERE state='unknown')) FROM library_embedding_paid WHERE created_at>=now()-interval '24 hours'),
 'recent',(SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]') FROM(SELECT c.id,c.kind,c.route,c.state,c.error_code AS "errorCode",c.fallback_reason AS "fallbackReason",c.parent_call_id AS "parentId",c.created_at AS "createdAt",c.usage->>'requestId' AS "requestId",c.usage->>'model' AS model,r.actual_cost AS cost FROM library_embedding_calls c LEFT JOIN library_embedding_paid r ON r.id=c.id ORDER BY c.created_at DESC LIMIT 30)t))
 FROM library_embedding_policy p WHERE id
$$;
CREATE FUNCTION console_embedding_retry_v1() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE n integer;BEGIN
 UPDATE library_embedding_chunks c SET state='queued',attempts=0,run_after=now(),updated_at=now() WHERE c.state='failed' AND EXISTS(SELECT 1 FROM library_embedding_calls a WHERE a.id=c.call_id AND a.state='rejected');GET DIAGNOSTICS n=ROW_COUNT;
 INSERT INTO console_audit(action,target,details) VALUES('embedding.retry','site',jsonb_build_object('count',n,'actor',session_user));RETURN n;
END $$;
CREATE FUNCTION console_embedding_costs_v1(p_days integer) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]') FROM(SELECT 'volcano'::text AS provider,model,'library.embedding'::text AS feature,count(*) AS calls,coalesce(sum(actual_cost),0) AS cost,coalesce(sum(reserved_cost) FILTER(WHERE state IN('reserved','unknown')),0) AS reserved,count(*) FILTER(WHERE state='unknown') AS unknown FROM library_embedding_paid WHERE created_at>=now()-make_interval(days=>p_days) GROUP BY model)t
$$;
REVOKE ALL ON FUNCTION console_embedding_retry_v1(),console_embedding_costs_v1(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION library_embedding_policy_v1(),reserve_library_embedding_call_v2(uuid,uuid,text,text,integer,text,uuid,text,uuid,text),reserve_library_embedding_paid_v1(uuid,integer,integer),finish_library_embedding_paid_v1(uuid,text,jsonb),console_embedding_save_v1(integer,jsonb,jsonb),console_embedding_read_v1() FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'reserve_library_embedding_call_v1(uuid,uuid,text,text,integer,text,uuid)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION library_embedding_policy_v1(),reserve_library_embedding_call_v2(uuid,uuid,text,text,integer,text,uuid,text,uuid,text),reserve_library_embedding_paid_v1(uuid,integer,integer),finish_library_embedding_paid_v1(uuid,text,jsonb) TO %I',r.rolname);
 END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_budget_v1(text,numeric,integer)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION console_embedding_save_v1(integer,jsonb,jsonb),console_embedding_retry_v1() TO %I',r.rolname);END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_read_v1(text,integer,integer,text,text,uuid)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION console_embedding_read_v1(),console_embedding_costs_v1(integer) TO %I',r.rolname);END LOOP;
END $$;

CREATE OR REPLACE FUNCTION console_costs_v2(p_from timestamptz,p_to timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH ledger AS(SELECT created_at,state,actual_cost,reserved_cost FROM ai_budget_reservations WHERE created_at>=p_from AND created_at<p_to UNION ALL SELECT created_at,state,actual_cost,reserved_cost FROM library_embedding_paid WHERE created_at>=p_from AND created_at<p_to),
 totals AS(SELECT date_trunc(CASE WHEN p_to-p_from<=interval '1 day' THEN 'hour' ELSE 'day' END,created_at AT TIME ZONE 'Asia/Shanghai') AS at,sum(actual_cost) AS cost FROM ledger WHERE state='settled' GROUP BY 1),
 buckets AS(SELECT generate_series(date_trunc(CASE WHEN p_to-p_from<=interval '1 day' THEN 'hour' ELSE 'day' END,p_from AT TIME ZONE 'Asia/Shanghai'),date_trunc(CASE WHEN p_to-p_from<=interval '1 day' THEN 'hour' ELSE 'day' END,p_to AT TIME ZONE 'Asia/Shanghai'),CASE WHEN p_to-p_from<=interval '1 day' THEN interval '1 hour' ELSE interval '1 day' END) AS at)
 SELECT jsonb_build_object('recorded',coalesce((SELECT sum(actual_cost) FROM ledger WHERE state='settled'),0),'reserved',coalesce((SELECT sum(reserved_cost) FROM ledger WHERE state IN('reserved','unknown')),0),'unknown',(SELECT count(*) FROM ledger WHERE state='unknown'),'calls',(SELECT count(*) FROM ledger),'courseUnpriced',(SELECT count(*) FROM course_jobs WHERE created_at>=p_from AND created_at<p_to AND usage IS NOT NULL),'parsing',(SELECT jsonb_build_object('cost',coalesce(sum(cost) FILTER(WHERE state='settled'),0),'calls',count(*),'unknown',count(*) FILTER(WHERE state='unknown'),'pages',coalesce(sum(billed_pages) FILTER(WHERE state='settled'),0)) FROM document_parse_usage WHERE created_at>=p_from AND created_at<p_to),'trend',(SELECT jsonb_agg(jsonb_build_object('at',b.at,'cost',coalesce(t.cost,0)) ORDER BY b.at) FROM buckets b LEFT JOIN totals t ON t.at=b.at),'from',p_from,'asOf',p_to,'coverage','含模型与按量资料编码预算账本已结算金额；解析按页费用与历史估算另列；课程用量未逐条核价，不合并为全站账单')
$$;
REVOKE ALL ON FUNCTION console_costs_v2(timestamptz,timestamptz) FROM PUBLIC;

