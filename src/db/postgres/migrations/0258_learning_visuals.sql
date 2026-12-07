-- Manual learning visuals share course leases, tenant boundaries and cost accounts.
CREATE TABLE learning_visuals (
 id uuid PRIMARY KEY REFERENCES course_jobs(id) ON DELETE CASCADE,
 workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
 learner_id uuid NOT NULL REFERENCES learners(id),
 note_id uuid REFERENCES course_artifacts(id) ON DELETE CASCADE,
 note_version integer, selection_range jsonb, instruction text NOT NULL,
 snapshot jsonb NOT NULL, plan jsonb, checkpoint jsonb NOT NULL DEFAULT '{}',
 image_key text, inserted_version integer, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX learning_visuals_note ON learning_visuals(learner_id,note_id,created_at DESC);
ALTER TABLE learning_visuals ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_visuals FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_visuals_owner ON learning_visuals USING(
 learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.created_by_learner_id=learner_id AND w.deleted_at IS NULL)
) WITH CHECK(learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.created_by_learner_id=learner_id AND w.deleted_at IS NULL));

-- Monetary receipts survive course deletion and are distinct from student energy.
CREATE TABLE visual_cost_reservations (
 visual_id uuid NOT NULL, learner_id uuid NOT NULL,
 stage text NOT NULL CHECK(stage IN('plan','image')), cap numeric(14,6) NOT NULL,
 cost numeric(14,6), accounts jsonb NOT NULL, receipt jsonb,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(visual_id,stage)
);
ALTER TABLE visual_cost_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE visual_cost_reservations FORCE ROW LEVEL SECURITY;
CREATE POLICY visual_cost_owner ON visual_cost_reservations FOR SELECT USING(learner_id=app_current_learner_id());

CREATE FUNCTION reserve_visual_cost_v1(p_id uuid,p_lease uuid,p_stage text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v learning_visuals%ROWTYPE;j course_jobs%ROWTYPE;l record;a ai_budget_accounts%ROWTYPE;
 cap numeric;k text;bucket timestamptz;person text;refs jsonb:='[]';BEGIN
 IF p_stage NOT IN('plan','image') THEN RAISE EXCEPTION 'invalid_request';END IF;
 SELECT * INTO j FROM course_jobs WHERE id=p_id AND learner_id=app_current_learner_id() AND lease_token=p_lease AND state='running' AND lease_until>now() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'job_cancelled';END IF;
 SELECT * INTO v FROM learning_visuals WHERE id=p_id AND learner_id=j.learner_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'not_found';END IF;
 IF EXISTS(SELECT 1 FROM visual_cost_reservations WHERE visual_id=p_id AND stage=p_stage) THEN RAISE EXCEPTION 'visual_receipt_unknown';END IF;
 IF NOT EXISTS(SELECT 1 FROM learner_feature_consents WHERE learner_id=j.learner_id AND feature='site_ai' AND revoked_at IS NULL) THEN RAISE EXCEPTION 'ai_consent_required';END IF;
 PERFORM assert_learner_access_v1(j.learner_id);
 cap:=CASE p_stage WHEN 'image' THEN 0.025 ELSE 0.2 END;
 SELECT CASE WHEN user_id IS NULL THEN 'guest' ELSE 'learner' END INTO person FROM learners WHERE id=j.learner_id;
 IF (SELECT count(*) FROM ai_budget_limits)<>5 THEN RAISE EXCEPTION 'model_budget_not_configured';END IF;
 FOR l IN SELECT * FROM ai_budget_limits ORDER BY scope FOR SHARE LOOP
  IF l.scope IN('guest','learner') AND l.scope<>person THEN CONTINUE;END IF;
  k:=CASE l.scope WHEN 'site' THEN 'site' WHEN 'function' THEN 'learning.visualize' WHEN 'task' THEN p_id::text ELSE j.learner_id::text END;
  bucket:=CASE WHEN l.scope='task' THEN '1970-01-01'::timestamptz ELSE date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' END;
  INSERT INTO ai_budget_accounts(scope,scope_key,bucket_start) VALUES(l.scope,k,bucket) ON CONFLICT DO NOTHING;
  SELECT * INTO a FROM ai_budget_accounts WHERE scope=l.scope AND scope_key=k AND bucket_start=bucket FOR UPDATE;
  IF budget_threshold_exceeded_v1('learning.visualize',l.scope,p_id::text||':'||p_stage,a.actual_cost+a.reserved_cost+cap,l.limit_cost) THEN RAISE EXCEPTION 'teacher_budget_exceeded';END IF;
  refs:=refs||jsonb_build_array(jsonb_build_object('scope',l.scope,'key',k,'bucket',bucket));
 END LOOP;
 INSERT INTO visual_cost_reservations(visual_id,learner_id,stage,cap,accounts) VALUES(p_id,j.learner_id,p_stage,cap,refs);
 FOR l IN SELECT * FROM jsonb_array_elements(refs) LOOP
  UPDATE ai_budget_accounts SET reserved_cost=reserved_cost+cap,calls=calls+1 WHERE scope=l.value->>'scope' AND scope_key=l.value->>'key' AND bucket_start=(l.value->>'bucket')::timestamptz;
 END LOOP;
 UPDATE learning_visuals SET checkpoint=checkpoint||jsonb_build_object('pending',p_stage) WHERE id=p_id;
END $$;
CREATE FUNCTION finish_visual_cost_v1(p_id uuid,p_stage text,p_cost numeric,p_receipt jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r visual_cost_reservations%ROWTYPE;l record;BEGIN
 SELECT * INTO r FROM visual_cost_reservations WHERE visual_id=p_id AND stage=p_stage AND learner_id=app_current_learner_id() FOR UPDATE;
 IF NOT FOUND OR p_cost<0 OR p_cost>=100000000 THEN RAISE EXCEPTION 'invalid_visual_receipt';END IF;
 IF p_cost IS NULL THEN UPDATE visual_cost_reservations SET receipt=p_receipt WHERE visual_id=p_id AND stage=p_stage;RETURN;END IF;
 IF r.cost IS NOT NULL THEN IF r.cost IS DISTINCT FROM p_cost OR r.receipt IS DISTINCT FROM p_receipt THEN RAISE EXCEPTION 'invalid_visual_receipt';END IF;RETURN;END IF;
 FOR l IN SELECT * FROM jsonb_array_elements(r.accounts) ORDER BY value->>'scope' LOOP
  UPDATE ai_budget_accounts SET reserved_cost=reserved_cost-r.cap,actual_cost=actual_cost+p_cost WHERE scope=l.value->>'scope' AND scope_key=l.value->>'key' AND bucket_start=(l.value->>'bucket')::timestamptz;
 END LOOP;
 UPDATE visual_cost_reservations SET cost=p_cost,receipt=p_receipt WHERE visual_id=p_id AND stage=p_stage;
END $$;
REVOKE ALL ON learning_visuals,visual_cost_reservations FROM PUBLIC;
REVOKE ALL ON FUNCTION reserve_visual_cost_v1(uuid,uuid,text),finish_visual_cost_v1(uuid,text,numeric,jsonb) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'course_artifacts','SELECT') LOOP
  EXECUTE format('GRANT SELECT ON learning_visuals,visual_cost_reservations TO %I',r.rolname);
  IF has_table_privilege(r.rolname,'course_artifacts','INSERT') THEN EXECUTE format('GRANT INSERT,UPDATE,DELETE ON learning_visuals TO %I',r.rolname);END IF;
  IF has_function_privilege(r.rolname,'claim_course_job_lane_v2(text)','EXECUTE') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION reserve_visual_cost_v1(uuid,uuid,text),finish_visual_cost_v1(uuid,text,numeric,jsonb) TO %I',r.rolname);END IF;
 END LOOP;
END $$;

ALTER TABLE energy_requests DROP CONSTRAINT energy_requests_kind_check;
ALTER TABLE energy_requests ADD CONSTRAINT energy_requests_kind_check CHECK(kind IN('chat','document','audio','questions','cards','speech','visual','image'));
UPDATE energy_policy SET config=jsonb_set(config,'{prices}',config->'prices'||'{"visual":{"units":1,"points":1},"image":{"units":1,"points":3}}'::jsonb),version=version+1 WHERE id;

ALTER FUNCTION snapshot_learning_data_v1(uuid) RENAME TO snapshot_learning_data_before_visuals_v1;
CREATE FUNCTION snapshot_learning_data_v1(p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;c jsonb;cs jsonb:='[]';rows jsonb;op learning_data_operations%ROWTYPE;BEGIN
 SELECT * INTO STRICT op FROM learning_data_operations WHERE id=p_id;
 result:=snapshot_learning_data_before_visuals_v1(p_id);
 FOR c IN SELECT value FROM jsonb_array_elements(result->'courses') LOOP
  SELECT coalesce(jsonb_agg(to_jsonb(v)-'checkpoint'),'[]') INTO rows FROM learning_visuals v WHERE v.workspace_id=(c->>'id')::uuid AND v.learner_id=op.learner_id;
  cs:=cs||jsonb_build_array(c||jsonb_build_object('records',coalesce(c->'records','{}')||jsonb_build_object('learning_visuals',rows)));
 END LOOP;
 IF op.scope='all' THEN
  SELECT coalesce(jsonb_agg(to_jsonb(v)-'checkpoint'),'[]') INTO rows FROM learning_visuals v WHERE v.learner_id=op.learner_id AND NOT(v.workspace_id=ANY(op.course_ids));
  result:=jsonb_set(result,'{personal}',coalesce(result->'personal','{}')||jsonb_build_object('learning_visuals',rows));
 END IF;
 RETURN result||jsonb_build_object('courses',cs);
END $$;
REVOKE ALL ON FUNCTION snapshot_learning_data_v1(uuid) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'snapshot_learning_data_before_visuals_v1(uuid)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION snapshot_learning_data_v1(uuid) TO %I',r.rolname);END LOOP;END $$;

-- Extend the existing energy contracts; historical snapshots retain their prices.
CREATE OR REPLACE FUNCTION energy_reserve_v1(p_key text,p_kind text,p_quantity bigint,p_extend boolean DEFAULT false) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE aid uuid;a energy_accounts%ROWTYPE;r energy_requests%ROWTYPE;p energy_policy%ROWTYPE;price jsonb;cost bigint;delta bigint;d bigint;b bigint;frozen jsonb;BEGIN
 IF p_kind NOT IN ('chat','document','audio','questions','cards','speech','visual','image') OR p_quantity NOT BETWEEN 0 AND 86400000 OR length(p_key) NOT BETWEEN 1 AND 240 OR app_current_learner_id() IS NULL THEN RAISE EXCEPTION 'invalid_energy_request';END IF;
 aid:=energy_ensure_v1(app_current_learner_id());SELECT * INTO a FROM energy_accounts WHERE id=aid FOR UPDATE;
 SELECT * INTO r FROM energy_requests WHERE account_id=aid AND request_key=p_key FOR UPDATE;
 IF FOUND THEN
  IF r.kind<>p_kind THEN RAISE EXCEPTION 'energy_idempotency_conflict';END IF;
  IF p_quantity>r.authorized_quantity AND NOT p_extend THEN RAISE EXCEPTION 'energy_confirmation_required';END IF;
  IF p_quantity<=r.authorized_quantity AND r.state<>'released' THEN RETURN r.id;END IF;
  price:=r.price;
 ELSE
  SELECT * INTO p FROM energy_policy WHERE id;
  frozen:=nullif(current_setting('app.energy_policy',true),'')::jsonb;
  IF frozen IS NOT NULL THEN p.config:=frozen->'config';p.version:=(frozen->>'version')::integer;p.unlimited:=(frozen->>'unlimited')::boolean;END IF;
  price:=p.config->'prices'->p_kind;
  INSERT INTO energy_requests(account_id,request_key,kind,price,policy_version,unlimited,authorized_quantity) VALUES(aid,p_key,p_kind,price,p.version,p.unlimited,p_quantity) RETURNING * INTO r;
 END IF;
 cost:=CASE WHEN r.unlimited THEN 0 ELSE ceil(p_quantity::numeric/(price->>'units')::integer)::bigint*(price->>'points')::integer END;
 delta:=greatest(0,cost-r.spent-r.held_daily-r.held_bonus);
 IF a.daily+a.bonus<delta THEN RAISE EXCEPTION 'energy_insufficient';END IF;
 d:=least(a.daily,delta);b:=delta-d;
 UPDATE energy_accounts SET daily=daily-d,bonus=bonus-b,version=version+CASE WHEN delta>0 THEN 1 ELSE 0 END WHERE id=aid;
 UPDATE energy_requests SET authorized_quantity=greatest(authorized_quantity,p_quantity),held_daily=held_daily+d,held_bonus=held_bonus+b,state='held',updated_at=now() WHERE id=r.id;
 IF delta>0 THEN INSERT INTO energy_ledger(account_id,request_id,event_key,kind,daily_delta,bonus_delta) VALUES(aid,r.id,'reserve:'||r.id::text||':'||a.version::text,'reserve',-d,-b) ON CONFLICT DO NOTHING;END IF;
 RETURN r.id;
END $$;

CREATE OR REPLACE FUNCTION console_energy_save_v1(p_version integer,p_config jsonb,p_unlimited boolean,p_key uuid,p_reason text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE old energy_policy%ROWTYPE;payload jsonb;prior energy_admin_operations%ROWTYPE;v jsonb;k text;result jsonb;BEGIN
 payload:=jsonb_build_object('version',p_version,'config',p_config,'unlimited',p_unlimited,'reason',p_reason);
 PERFORM pg_advisory_xact_lock(hashtextextended('energy-admin:'||p_key::text,0));SELECT * INTO prior FROM energy_admin_operations WHERE key=p_key;
 IF FOUND THEN IF prior.payload<>payload THEN RAISE EXCEPTION 'energy_idempotency_conflict';END IF;RETURN prior.result;END IF;
 IF p_unlimited IS NULL OR length(trim(p_reason)) NOT BETWEEN 1 AND 500 OR p_config IS NULL OR jsonb_typeof(p_config)<>'object' THEN RAISE EXCEPTION 'invalid_energy_config';END IF;
 IF (SELECT count(*) FROM jsonb_object_keys(p_config))<>6 OR NOT p_config ?& ARRAY['registered','guest','registrationReward','invitationReward','invitationDailyLimit','prices'] THEN RAISE EXCEPTION 'invalid_energy_config';END IF;
 FOREACH k IN ARRAY ARRAY['registered','guest'] LOOP
  v:=p_config->k;
  IF jsonb_typeof(v)<>'object' OR (SELECT count(*) FROM jsonb_object_keys(v))<>2 OR NOT v ?& ARRAY['capacity','recoverySeconds'] OR (v->>'capacity')!~'^[0-9]+$' OR (v->>'recoverySeconds')!~'^[0-9]+$' OR (v->>'capacity')::bigint NOT BETWEEN 1 AND 1000000 OR (v->>'recoverySeconds')::bigint NOT BETWEEN 1 AND 86400 THEN RAISE EXCEPTION 'invalid_energy_config';END IF;
 END LOOP;
 FOREACH k IN ARRAY ARRAY['registrationReward','invitationReward','invitationDailyLimit'] LOOP
 IF (p_config->>k)!~'^[0-9]+$' OR (p_config->>k)::bigint NOT BETWEEN 0 AND 1000000 THEN RAISE EXCEPTION 'invalid_energy_config';END IF;END LOOP;
 IF jsonb_typeof(p_config->'prices')<>'object' OR (SELECT count(*) FROM jsonb_object_keys(p_config->'prices'))<>8 THEN RAISE EXCEPTION 'invalid_energy_config';END IF;
 FOREACH k IN ARRAY ARRAY['chat','document','audio','questions','cards','speech','visual','image'] LOOP
 v:=p_config->'prices'->k;
 IF v IS NULL OR jsonb_typeof(v)<>'object' OR (SELECT count(*) FROM jsonb_object_keys(v))<>2 OR NOT v ?& ARRAY['units','points'] OR (v->>'units')!~'^[0-9]+$' OR (v->>'points')!~'^[0-9]+$' OR (v->>'units')::bigint NOT BETWEEN 1 AND 86400000 OR (v->>'points')::bigint NOT BETWEEN 1 AND 1000000 THEN RAISE EXCEPTION 'invalid_energy_config';END IF;END LOOP;
 SELECT * INTO STRICT old FROM energy_policy WHERE id FOR UPDATE;IF old.version<>p_version THEN RAISE EXCEPTION 'energy_version_conflict';END IF;
 -- Materialize earned recovery under the previous schedule before changing it.
 IF p_config->'registered' IS DISTINCT FROM old.config->'registered' OR p_config->'guest' IS DISTINCT FROM old.config->'guest' THEN
  PERFORM energy_refresh_v1(id) FROM energy_accounts;UPDATE energy_accounts SET recovered_at=now();
 END IF;
 IF p_unlimited<>old.unlimited THEN
  IF p_unlimited THEN UPDATE energy_policy SET previous_budget_mode=(SELECT mode FROM budget_policy WHERE id) WHERE id;UPDATE budget_policy SET mode='observe',version=version+1 WHERE id;
  ELSE UPDATE budget_policy SET mode=coalesce(old.previous_budget_mode,'enforce'),version=version+1 WHERE id;END IF;
 END IF;
 UPDATE energy_policy SET config=p_config,unlimited=p_unlimited,version=version+1 WHERE id;
 INSERT INTO console_audit(action,target,details) VALUES('energy.policy','site',jsonb_build_object('actor',session_user,'reason',p_reason,'before',to_jsonb(old)-'activated_at','after',payload));
 result:=console_energy_read_v1();INSERT INTO energy_admin_operations VALUES(p_key,payload,result,now());RETURN result;
END $$;

CREATE OR REPLACE FUNCTION energy_work_begin_v1(p_source text,p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j jobs%ROWTYPE;c course_jobs%ROWTYPE;w course_work_items%ROWTYPE;s course_sessions%ROWTYPE;
 lid uuid;kind text;qty bigint:=1;key text;rid uuid;old_learner text;prep uuid;round integer;created timestamptz;frozen jsonb;old_policy text;policy_source text;policy_id uuid;BEGIN
 IF p_source='job' THEN
  SELECT * INTO j FROM jobs WHERE id=p_id;lid:=j.learner_id;created:=j.requested_at;
  IF j.type='question.generate' THEN
   kind:='questions';SELECT requested_count INTO qty FROM question_generation_requests WHERE job_id=j.id;
   SELECT preparation_id INTO prep FROM learning_batch_jobs WHERE job_id=j.id LIMIT 1;
   IF prep IS NOT NULL THEN SELECT greatest(target_count,coalesce(target_questions,0)),round_number INTO qty,round FROM learning_preparations WHERE id=prep;key:='preparation:'||prep::text||':'||round::text;END IF;
  ELSIF j.type='flashcards.generate' THEN kind:='cards';SELECT requested_count INTO qty FROM flashcard_generation_requests WHERE job_id=j.id;
  ELSIF j.type='question.variant' THEN kind:='questions';qty:=1;
  ELSIF j.type IN('learning.assist','explanation.generate','question.validate') THEN kind:='chat';
  ELSIF j.type='document.parse' THEN
   IF EXISTS(SELECT 1 FROM energy_included_sources WHERE document_version_id=j.resource_id) THEN RETURN NULL;END IF;
   -- Synthetic transcript/source indexing is included in its parent's audio operation.
   IF EXISTS(SELECT 1 FROM course_note_sections WHERE document_version_id=j.resource_id) OR EXISTS(SELECT 1 FROM course_jobs WHERE id::text=j.idempotency_key AND kind='link') THEN RETURN NULL;END IF;
   SELECT CASE WHEN sa.mime_type LIKE 'audio/%' OR sa.mime_type LIKE 'video/%' THEN 'audio' ELSE 'document' END INTO kind FROM source_assets sa WHERE sa.document_version_id=j.resource_id AND sa.kind='original' LIMIT 1;
   qty:=CASE WHEN kind='audio' THEN 300000 ELSE 10 END;
  ELSE RETURN NULL;END IF;
 ELSIF p_source='course' THEN
  SELECT * INTO c FROM course_jobs WHERE id=p_id;lid:=c.learner_id;created:=c.created_at;
  IF c.input->>'mode'='visualize' THEN
   kind:=CASE WHEN (SELECT ceil((policy->'config'->'prices'->'image'->>'points')::numeric/(policy->'config'->'prices'->'image'->>'units')::numeric)>=ceil((policy->'config'->'prices'->'visual'->>'points')::numeric/(policy->'config'->'prices'->'visual'->>'units')::numeric) FROM energy_policy_snapshots WHERE source='course_jobs' AND resource_id=p_id) THEN 'image' ELSE 'visual' END;qty:=1;
  ELSIF c.kind IN('chat','note') THEN kind:=CASE WHEN c.kind='chat' OR c.input->>'mode'='short-answer-feedback' THEN 'chat' ELSE 'document' END;
   qty:=CASE WHEN kind='chat' THEN 1 ELSE greatest(10,ceil(length(coalesce((c.input->'sourceNoteBody'->'content')::text,''))/1000.0)::bigint) END;
  ELSIF c.kind='audio' THEN kind:='speech';qty:=1000;
  ELSIF c.kind='link' THEN kind:=CASE WHEN c.input ? 'episodeId' OR c.input->>'url' LIKE '%bilibili.com%' THEN 'audio' ELSE 'document' END;qty:=CASE WHEN kind='audio' THEN greatest(300000,(SELECT duration::bigint*1000 FROM course_link_episodes WHERE id=(c.input->>'episodeId')::uuid)) ELSE 10 END;
  ELSE RETURN NULL;END IF;
 ELSIF p_source='work' THEN
  SELECT * INTO w FROM course_work_items WHERE id=p_id;lid:=w.learner_id;created:=w.created_at;SELECT * INTO s FROM course_sessions WHERE id=w.session_id;
  IF w.kind='asr' THEN kind:='audio';key:='session:'||s.id::text;SELECT greatest(1,ceil(coalesce(sum(end_ms-start_ms),0)/300000.0)::bigint)*300000 INTO qty FROM course_session_slices WHERE session_id=s.id AND object_key IS NOT NULL;
  ELSIF w.kind='finalize' AND s.kind='classroom' THEN kind:='audio';key:='session:'||s.id::text;qty:=greatest(300000,ceil(s.duration_ms/300000.0)::bigint*300000);
  ELSIF w.kind='section' AND s.source_document_id IS NULL AND NOT EXISTS(SELECT 1 FROM course_link_episodes WHERE id=s.id) THEN
   kind:='audio';key:='session:'||s.id::text;qty:=greatest(300000,ceil(s.duration_ms/300000.0)::bigint*300000);
  ELSE RETURN NULL;END IF;
 ELSE RAISE EXCEPTION 'invalid_energy_work';END IF;
 IF lid IS NULL OR kind IS NULL OR created<(SELECT activated_at FROM energy_policy WHERE id) THEN RETURN NULL;END IF;
 IF app_current_learner_id() IS DISTINCT FROM lid THEN RAISE EXCEPTION 'energy_forbidden';END IF;
 policy_source:=CASE p_source WHEN 'job' THEN 'jobs' WHEN 'course' THEN 'course_jobs' ELSE 'course_sessions' END;policy_id:=CASE WHEN p_source='work' THEN s.id ELSE p_id END;
 IF prep IS NOT NULL THEN policy_source:='learning_preparations';policy_id:=prep;END IF;
 IF p_source='job' AND j.type='document.parse' THEN policy_source:='document_versions';policy_id:=j.resource_id;END IF;
 SELECT policy INTO frozen FROM energy_policy_snapshots WHERE source=policy_source AND resource_id=policy_id;
 IF frozen IS NULL THEN RETURN NULL;END IF;
 old_policy:=current_setting('app.energy_policy',true);PERFORM set_config('app.energy_policy',frozen::text,true);
 PERFORM assert_learner_access_v1(lid);key:=coalesce(key,p_source||':'||p_id::text);
 rid:=energy_reserve_v1(key,kind,coalesce(qty,1),p_source='work');
 PERFORM set_config('app.energy_policy',coalesce(old_policy,''),true);
 INSERT INTO energy_work_links(source,resource_id,learner_id,request_id) VALUES(p_source,p_id,lid,rid) ON CONFLICT DO NOTHING;
 RETURN jsonb_build_object('requestId',rid,'kind',kind,'quantity',qty);
END $$;

CREATE OR REPLACE FUNCTION energy_work_finish_v1(p_source text,p_id uuid,p_success boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r energy_requests%ROWTYPE;j jobs%ROWTYPE;c course_jobs%ROWTYPE;w course_work_items%ROWTYPE;qty bigint:=0;final boolean:=true;prep uuid;BEGIN
 SELECT e.* INTO r FROM energy_requests e JOIN energy_work_links l ON l.request_id=e.id WHERE l.source=p_source AND l.resource_id=p_id AND l.learner_id=app_current_learner_id();
 IF NOT FOUND THEN RETURN;END IF;
 IF p_source='job' THEN
  SELECT * INTO j FROM jobs WHERE id=p_id;
  IF j.type='question.generate' THEN
   SELECT preparation_id INTO prep FROM learning_batch_jobs WHERE job_id=p_id LIMIT 1;
   SELECT count(DISTINCT q.id) INTO qty FROM questions q JOIN question_versions v ON v.id=q.current_version_id JOIN ai_generations g ON g.id=v.ai_generation_id WHERE q.status='ready' AND (g.job_id=p_id OR (prep IS NOT NULL AND g.job_id IN(SELECT job_id FROM learning_batch_jobs WHERE preparation_id=prep)));
   final:=prep IS NULL;
  ELSIF j.type='flashcards.generate' THEN SELECT coalesce(jsonb_array_length(result->'cards'),0) INTO qty FROM flashcard_generation_publications WHERE job_id=p_id;
  ELSIF j.type='document.parse' THEN
   IF EXISTS(SELECT 1 FROM energy_included_sources WHERE document_version_id=j.resource_id) THEN RETURN;END IF;
   IF p_success AND r.metered_quantity IS NOT NULL THEN qty:=r.metered_quantity;ELSE
   SELECT CASE WHEN r.kind='audio' THEN coalesce(max(source_end_ms),0)::bigint ELSE greatest(count(DISTINCT page_id),ceil(sum(length(coalesce(text,markdown,'')))/1000.0)::bigint) END INTO qty FROM blocks WHERE document_version_id=j.resource_id AND deleted_at IS NULL;END IF;
  ELSE qty:=CASE WHEN p_success THEN 1 ELSE 0 END;END IF;
 ELSIF p_source='course' THEN
  SELECT * INTO c FROM course_jobs WHERE id=p_id;
  IF c.input->>'mode'='visualize' AND c.state='complete' THEN
   qty:=1;
   UPDATE energy_requests SET kind=CASE WHEN (SELECT plan->>'kind' FROM learning_visuals WHERE id=p_id)='image' THEN 'image' ELSE 'visual' END,price=(SELECT policy->'config'->'prices'->(CASE WHEN (SELECT plan->>'kind' FROM learning_visuals WHERE id=p_id)='image' THEN 'image' ELSE 'visual' END) FROM energy_policy_snapshots WHERE source='course_jobs' AND resource_id=p_id) WHERE id=r.id;
  END IF;
  IF c.result IS NOT NULL THEN qty:=coalesce(r.metered_quantity,r.authorized_quantity);END IF;
  IF c.kind='audio' AND NOT EXISTS(SELECT 1 FROM course_artifacts WHERE id=c.result AND body ? 'audioKey') THEN qty:=0;END IF;
  IF c.kind='chat' AND c.usage='{}'::jsonb THEN qty:=0;END IF;
 ELSIF p_source='work' THEN
  SELECT * INTO w FROM course_work_items WHERE id=p_id;
  SELECT coalesce(sum(upper(span)-lower(span)),0)::bigint INTO qty FROM unnest((SELECT range_agg(int8range(start_ms,end_ms,'[)')) FROM course_session_slices WHERE session_id=w.session_id AND state='ready' AND EXISTS(SELECT 1 FROM course_session_slices useful WHERE useful.session_id=w.session_id AND useful.state='ready' AND useful.text_content<>''))) span;
  final:=NOT p_success;
 END IF;
 qty:=greatest(r.delivered_quantity,least(r.authorized_quantity,coalesce(qty,0)));
 PERFORM energy_finish_v1(r.id,qty,final);
END $$;

-- Image and planning receipts participate in the existing cost dashboard.
CREATE OR REPLACE FUNCTION console_costs_v2(p_from timestamptz,p_to timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH ledger AS(SELECT created_at,state,actual_cost,reserved_cost FROM ai_budget_reservations WHERE created_at>=p_from AND created_at<p_to UNION ALL SELECT created_at,state,actual_cost,reserved_cost FROM library_embedding_paid WHERE created_at>=p_from AND created_at<p_to UNION ALL SELECT r.created_at,CASE WHEN r.cost IS NOT NULL THEN 'settled' WHEN j.state IN('queued','running') THEN 'reserved' ELSE 'unknown' END,r.cost,r.cap FROM visual_cost_reservations r LEFT JOIN course_jobs j ON j.id=r.visual_id WHERE r.created_at>=p_from AND r.created_at<p_to),
 totals AS(SELECT date_trunc(CASE WHEN p_to-p_from<=interval '1 day' THEN 'hour' ELSE 'day' END,created_at AT TIME ZONE 'Asia/Shanghai') AS at,sum(actual_cost) AS cost FROM ledger WHERE state='settled' GROUP BY 1),
 buckets AS(SELECT generate_series(date_trunc(CASE WHEN p_to-p_from<=interval '1 day' THEN 'hour' ELSE 'day' END,p_from AT TIME ZONE 'Asia/Shanghai'),date_trunc(CASE WHEN p_to-p_from<=interval '1 day' THEN 'hour' ELSE 'day' END,p_to AT TIME ZONE 'Asia/Shanghai'),CASE WHEN p_to-p_from<=interval '1 day' THEN interval '1 hour' ELSE interval '1 day' END) AS at)
 SELECT jsonb_build_object('recorded',coalesce((SELECT sum(actual_cost) FROM ledger WHERE state='settled'),0),'reserved',coalesce((SELECT sum(reserved_cost) FROM ledger WHERE state IN('reserved','unknown')),0),'unknown',(SELECT count(*) FROM ledger WHERE state='unknown'),'calls',(SELECT count(*) FROM ledger),'courseUnpriced',(SELECT count(*) FROM course_jobs WHERE created_at>=p_from AND created_at<p_to AND usage IS NOT NULL AND coalesce(input->>'mode','')<>'visualize'),'parsing',(SELECT jsonb_build_object('cost',coalesce(sum(cost) FILTER(WHERE state='settled'),0),'calls',count(*),'unknown',count(*) FILTER(WHERE state='unknown'),'pages',coalesce(sum(billed_pages) FILTER(WHERE state='settled'),0)) FROM document_parse_usage WHERE created_at>=p_from AND created_at<p_to),'trend',(SELECT jsonb_agg(jsonb_build_object('at',b.at,'cost',coalesce(t.cost,0)) ORDER BY b.at) FROM buckets b LEFT JOIN totals t ON t.at=b.at),'from',p_from,'asOf',p_to,'coverage','含模型、图解与按量资料编码预算账本已结算金额；解析按页费用与历史估算另列；课程用量未逐条核价，不合并为全站账单')
$$;
