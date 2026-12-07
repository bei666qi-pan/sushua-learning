-- Preserve the effective pre-image contracts, including every incremental DO patch.

CREATE OR REPLACE FUNCTION public.energy_work_begin_v1(p_source text, p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE j jobs%ROWTYPE;c course_jobs%ROWTYPE;w course_work_items%ROWTYPE;s course_sessions%ROWTYPE;
 lid uuid;kind text;qty bigint:=1;key text;rid uuid;old_learner text;prep uuid;round integer;created timestamptz;frozen jsonb;old_policy text;policy_source text;policy_id uuid;BEGIN
 IF p_source='job' THEN
  SELECT * INTO j FROM jobs WHERE id=p_id;lid:=j.learner_id;created:=j.requested_at;
  IF j.type='question.generate' THEN
   kind:='questions';SELECT requested_count INTO qty FROM question_generation_requests WHERE job_id=j.id;
   SELECT preparation_id INTO prep FROM learning_batch_jobs WHERE job_id=j.id LIMIT 1;
   IF prep IS NOT NULL THEN SELECT round_number INTO round FROM learning_preparations WHERE id=prep;qty:=coalesce(qty,1)+coalesce((SELECT e.delivered_quantity FROM energy_requests e JOIN energy_accounts a ON a.id=e.account_id WHERE a.learner_id=lid AND e.request_key='preparation:'||prep::text||':'||round::text),0);key:='preparation:'||prep::text||':'||round::text;END IF;
  ELSIF j.type='flashcards.generate' THEN kind:='cards';SELECT requested_count INTO qty FROM flashcard_generation_requests WHERE job_id=j.id;
  ELSIF j.type='question.variant' THEN kind:='questions';qty:=1;
  ELSIF j.type IN('learning.assist','explanation.generate','question.validate') THEN kind:='chat';
  ELSIF j.type='document.parse' THEN
   IF EXISTS(SELECT 1 FROM energy_included_sources WHERE document_version_id=j.resource_id) THEN RETURN NULL;END IF;
   -- Synthetic transcript/source indexing is included in its parent's audio operation.
   IF EXISTS(SELECT 1 FROM course_note_sections WHERE document_version_id=j.resource_id) OR EXISTS(SELECT 1 FROM course_jobs transcript_job WHERE transcript_job.id::text=j.idempotency_key AND transcript_job.kind='link') THEN RETURN NULL;END IF;
   SELECT CASE WHEN sa.mime_type LIKE 'audio/%' OR sa.mime_type LIKE 'video/%' THEN 'audio' ELSE 'document' END INTO kind FROM source_assets sa WHERE sa.document_version_id=j.resource_id AND sa.kind='original' LIMIT 1;
   qty:=CASE WHEN kind='audio' THEN 300000 ELSE 10 END;
  ELSE RETURN NULL;END IF;
 ELSIF p_source='course' THEN
  SELECT * INTO c FROM course_jobs WHERE id=p_id;lid:=c.learner_id;created:=c.created_at;
  IF c.input->>'mode'='visualize' THEN kind:='image';qty:=1;
  ELSIF c.kind IN('chat','note') THEN kind:=CASE WHEN c.kind='chat' OR c.input->>'mode'='short-answer-feedback' THEN 'chat' ELSE 'document' END;
   qty:=CASE WHEN kind='chat' THEN 1 ELSE greatest(10,ceil(length(coalesce((c.input->'sourceNoteBody'->'content')::text,''))/1000.0)::bigint) END;
  ELSIF c.kind='audio' THEN kind:='speech';qty:=1000;
  ELSIF c.kind='link' THEN kind:=CASE WHEN c.input ? 'episodeId' OR c.input->>'url' LIKE '%bilibili.com%' THEN 'audio' ELSE 'document' END;qty:=CASE WHEN kind='audio' THEN greatest(300000,(SELECT duration::bigint*1000 FROM course_link_episodes WHERE id=(c.input->>'episodeId')::uuid)) ELSE 10 END;
  ELSE RETURN NULL;END IF;
 ELSIF p_source='work' THEN
  SELECT * INTO w FROM course_work_items WHERE id=p_id;lid:=w.learner_id;created:=w.created_at;SELECT * INTO s FROM course_sessions WHERE id=w.session_id;
  IF w.kind='asr' THEN kind:='audio';key:='session:'||s.id::text;SELECT greatest(1,ceil(coalesce(sum(end_ms-start_ms),0)/300000.0)::bigint)*300000 INTO qty FROM course_session_slices WHERE session_id=s.id AND object_key IS NOT NULL;
  ELSIF w.kind='finalize' AND s.kind='classroom' THEN kind:='audio';key:='session:'||s.id::text;qty:=greatest(300000,ceil(least(s.duration_ms,coalesce((SELECT coalesce(r.audio_duration_ms,0) FROM classroom_records r WHERE r.id=s.id AND NOT r.upload_complete),s.duration_ms))/300000.0)::bigint*300000);
  ELSIF w.kind='section' AND s.source_document_id IS NULL AND NOT EXISTS(SELECT 1 FROM course_link_episodes WHERE id=s.id) THEN
   kind:='audio';key:='session:'||s.id::text;qty:=greatest(300000,ceil(least(s.duration_ms,coalesce((SELECT coalesce(r.audio_duration_ms,0) FROM classroom_records r WHERE r.id=s.id AND NOT r.upload_complete),s.duration_ms))/300000.0)::bigint*300000);
  ELSE RETURN NULL;END IF;
 ELSE RAISE EXCEPTION 'invalid_energy_work';END IF;
 IF lid IS NULL OR kind IS NULL OR created<(SELECT activated_at FROM energy_policy WHERE id) THEN RETURN NULL;END IF;
 IF app_current_learner_id() IS DISTINCT FROM lid THEN RAISE EXCEPTION 'energy_forbidden';END IF;
 
 IF p_source='job' AND j.type='document.parse' AND kind='audio' THEN
  SELECT e.request_key,greatest(300000,e.authorized_quantity) INTO key,qty FROM document_versions v JOIN documents d ON d.id=v.document_id JOIN energy_accounts a ON a.learner_id=lid JOIN energy_requests e ON e.account_id=a.id AND e.request_key='live:'||d.idempotency_key
  WHERE v.id=j.resource_id AND d.created_by_learner_id=lid AND d.workspace_id=j.workspace_id;
  qty:=coalesce(qty,300000);
 END IF;
 policy_source:=CASE p_source WHEN 'job' THEN 'jobs' WHEN 'course' THEN 'course_jobs' ELSE 'course_sessions' END;policy_id:=CASE WHEN p_source='work' THEN s.id ELSE p_id END;
 IF prep IS NOT NULL THEN policy_source:='learning_preparations';policy_id:=prep;END IF;
 IF p_source='job' AND j.type='document.parse' THEN policy_source:='document_versions';policy_id:=j.resource_id;END IF;
 SELECT policy INTO frozen FROM energy_policy_snapshots WHERE source=policy_source AND resource_id=policy_id;
 IF frozen IS NULL THEN RETURN NULL;END IF;
 old_policy:=current_setting('app.energy_policy',true);PERFORM set_config('app.energy_policy',frozen::text,true);
 PERFORM assert_learner_access_v1(lid);key:=coalesce(key,p_source||':'||p_id::text);
 rid:=energy_reserve_v1(key,kind,coalesce(qty,1),p_source='work' OR kind='questions');
 PERFORM set_config('app.energy_policy',coalesce(old_policy,''),true);
 INSERT INTO energy_work_links(source,resource_id,learner_id,request_id) VALUES(p_source,p_id,lid,rid) ON CONFLICT DO NOTHING;
 RETURN jsonb_build_object('requestId',rid,'kind',kind,'quantity',qty);
END $function$;

CREATE OR REPLACE FUNCTION public.energy_work_finish_v1(p_source text, p_id uuid, p_success boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  IF c.input->>'mode'='visualize' AND c.state='complete' THEN qty:=1;END IF;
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
END $function$;

CREATE OR REPLACE FUNCTION public.energy_reserve_v1(p_key text, p_kind text, p_quantity bigint, p_extend boolean DEFAULT false)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE aid uuid;a energy_accounts%ROWTYPE;r energy_requests%ROWTYPE;p energy_policy%ROWTYPE;price jsonb;cost bigint;delta bigint;d bigint;b bigint;frozen jsonb;BEGIN
 IF p_kind NOT IN ('chat','document','audio','questions','cards','speech','image') OR p_quantity NOT BETWEEN 0 AND 86400000 OR length(p_key) NOT BETWEEN 1 AND 240 OR app_current_learner_id() IS NULL THEN RAISE EXCEPTION 'invalid_energy_request';END IF;
 aid:=energy_ensure_v1(app_current_learner_id());SELECT * INTO a FROM energy_accounts WHERE id=aid FOR UPDATE;
 SELECT * INTO r FROM energy_requests WHERE account_id=aid AND request_key=p_key FOR UPDATE;
 IF FOUND THEN
  IF r.kind<>p_kind THEN RAISE EXCEPTION 'energy_idempotency_conflict';END IF;
  IF p_quantity>r.authorized_quantity AND NOT p_extend THEN RAISE EXCEPTION 'energy_confirmation_required';END IF;
  IF p_quantity<=r.authorized_quantity AND (r.state='held' OR r.spent>=(CASE WHEN r.unlimited THEN 0 ELSE ceil(p_quantity::numeric/(r.price->>'units')::integer)::bigint*(r.price->>'points')::integer END)) THEN RETURN r.id;END IF;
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
END $function$;

CREATE OR REPLACE FUNCTION public.console_energy_save_v1(p_version integer, p_config jsonb, p_unlimited boolean, p_key uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
 IF jsonb_typeof(p_config->'prices')<>'object' OR (SELECT count(*) FROM jsonb_object_keys(p_config->'prices'))<>7 THEN RAISE EXCEPTION 'invalid_energy_config';END IF;
 FOREACH k IN ARRAY ARRAY['chat','document','audio','questions','cards','speech','image'] LOOP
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
END $function$;
