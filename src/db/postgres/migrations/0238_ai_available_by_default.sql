-- AI processing is available by default; preserve ownership, account access, budgets and idempotency.

-- Historical grants remain unchanged. New availability must never be written as a user consent.

CREATE OR REPLACE FUNCTION public.claim_course_job_v1()
 RETURNS SETOF course_jobs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ DECLARE target uuid;BEGIN
 UPDATE course_jobs SET state='failed',error='worker_interrupted',updated_at=now() WHERE state='running' AND lease_until<now();
 SELECT j.id INTO target FROM course_jobs j JOIN workspaces w ON w.id=j.workspace_id WHERE j.state='queued' AND j.run_after<=now() AND w.deleted_at IS NULL AND (SELECT NOT coalesce(u.banned,false) FROM learners available_learner LEFT JOIN account_access u ON u.user_id=available_learner.user_id WHERE available_learner.id=j.learner_id)
 ORDER BY (SELECT max(x.last_served_at) FROM course_jobs x WHERE x.learner_id=j.learner_id),j.last_served_at,j.created_at FOR UPDATE OF j SKIP LOCKED LIMIT 1;
 RETURN QUERY UPDATE course_jobs SET state='running',attempt=attempt+1,last_served_at=now(),lease_token=gen_random_uuid(),lease_until=now()+interval '15 minutes',updated_at=now() WHERE id=target RETURNING *;END $function$;

CREATE OR REPLACE FUNCTION public.pending_course_learning_checks_v1()
 RETURNS TABLE(workspace_id uuid, learner_id uuid, session_id uuid)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT s.workspace_id,s.learner_id,s.id FROM course_sessions s JOIN workspaces w ON w.id=s.workspace_id
 WHERE w.deleted_at IS NULL AND s.kind='classroom' AND s.state IN ('complete','partial')
 AND (SELECT NOT coalesce(u.banned,false) FROM learners available_learner LEFT JOIN account_access u ON u.user_id=available_learner.user_id WHERE available_learner.id=s.learner_id)
 AND ((s.learning_checks_requested AND NOT EXISTS(SELECT 1 FROM course_learning_checks r WHERE r.session_id=s.id AND r.automatic)) OR EXISTS(SELECT 1 FROM course_learning_checks r WHERE r.session_id=s.id AND r.state IN ('queued','running')))
 ORDER BY s.updated_at,s.id LIMIT 4
$function$;

CREATE OR REPLACE FUNCTION public.dispatch_course_links_v1()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE pending record; n integer; active integer; target uuid;
BEGIN
 -- The dispatcher serializes admission, not the work. Match the existing per-learner budget lock.
 IF NOT pg_try_advisory_xact_lock(hashtext('course-link-dispatch')) THEN RETURN; END IF;
 UPDATE course_jobs j SET state='queued',lease_token=NULL,lease_until=NULL,updated_at=now()
 FROM course_link_episodes e WHERE e.job_id=j.id AND j.state='running' AND j.lease_until<now()
 AND e.stage NOT IN ('cancelled','complete','failed') AND learning_data_workspace_available(e.workspace_id,e.learner_id);
 UPDATE course_link_episodes e SET stage=j.state,error=j.error,updated_at=now() FROM course_jobs j
 WHERE e.job_id=j.id AND j.state IN ('failed','cancelled') AND e.stage NOT IN ('complete','failed','cancelled','waiting')
 AND learning_data_workspace_available(e.workspace_id,e.learner_id);
 FOR pending IN SELECT x.* FROM course_link_episodes x JOIN workspaces w ON w.id=x.workspace_id
 WHERE x.stage='waiting' AND w.deleted_at IS NULL AND learning_data_workspace_available(x.workspace_id,x.learner_id)
 AND (SELECT NOT coalesce(u.banned,false) FROM learners available_learner LEFT JOIN account_access u ON u.user_id=available_learner.user_id WHERE available_learner.id=x.learner_id)
 ORDER BY x.created_at,x.page LIMIT 1000 LOOP
  PERFORM pg_advisory_xact_lock(hashtext('course-budget:'||pending.learner_id::text));
  SELECT count(*) FILTER(WHERE created_at>=date_trunc('day',now())),count(*) FILTER(WHERE state IN ('queued','running')) INTO n,active FROM course_jobs WHERE learner_id=pending.learner_id;
  IF (NOT energy_unlimited_v1() AND n>=30) OR active>=3 THEN CONTINUE; END IF;
  target:=coalesce(pending.job_id,pending.id);
  INSERT INTO course_jobs(id,workspace_id,learner_id,kind,input,input_hash,request_key)
   VALUES(target,pending.workspace_id,pending.learner_id,'link',jsonb_build_object('episodeId',pending.id),'episode:'||pending.id::text,'link-episode:'||pending.id::text)
   ON CONFLICT(id) DO UPDATE SET state='queued',error=NULL,lease_token=NULL,lease_until=NULL;
  UPDATE course_link_episodes SET job_id=target,stage='queued',error=NULL,updated_at=now() WHERE id=pending.id AND stage='waiting';
 END LOOP;
END $function$;

CREATE OR REPLACE FUNCTION public.model_job_consent_v1(p_job uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT EXISTS(SELECT 1 FROM jobs j WHERE j.id=p_job AND (
  (j.type='question.generate' AND EXISTS(SELECT 1 FROM question_generation_requests r WHERE r.job_id=j.id AND r.workspace_id=j.workspace_id AND r.ai_consent='{"generation":true,"independentValidation":true}'::jsonb AND r.ai_consented_at IS NOT NULL))
  OR ((SELECT NOT coalesce(u.banned,false) FROM learners available_learner LEFT JOIN account_access u ON u.user_id=available_learner.user_id WHERE available_learner.id=j.learner_id) AND (
   (j.type='flashcards.generate' AND EXISTS(SELECT 1 FROM flashcard_generation_requests r WHERE r.job_id=j.id AND r.workspace_id=j.workspace_id AND r.deck_id=j.resource_id AND r.consented_at IS NOT NULL))
   OR (j.type='question.answer' AND EXISTS(SELECT 1 FROM original_answer_requests a WHERE a.job_id=j.id AND a.workspace_id=j.workspace_id))
   OR (j.type='question.validate' AND EXISTS(SELECT 1 FROM answer_quality_requests a WHERE a.job_id=j.id AND a.workspace_id=j.workspace_id AND a.consented_at IS NOT NULL))
   OR (j.type='learning.assist' AND EXISTS(SELECT 1 FROM learning_assists l WHERE l.job_id=j.id AND l.workspace_id=j.workspace_id AND l.learner_id=j.learner_id AND l.question_version_id=j.resource_id))
  ))
 ));
$function$;

CREATE OR REPLACE FUNCTION public.reserve_library_embedding_call_v1(p_id uuid, p_workspace uuid, p_kind text, p_hash text, p_characters integer, p_source text, p_resource uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE actor uuid:=app_current_learner_id();energy_id uuid;
BEGIN
 IF actor IS NULL OR p_kind NOT IN('index','query') OR p_hash !~ '^[a-f0-9]{64}$' OR p_characters NOT BETWEEN 1 AND 64000 THEN RAISE EXCEPTION 'invalid_embedding_call';END IF;
 PERFORM assert_learner_access_v1(actor);
 IF NOT (SELECT NOT coalesce(u.banned,false) FROM learners available_learner LEFT JOIN account_access u ON u.user_id=available_learner.user_id WHERE available_learner.id=actor) THEN RAISE EXCEPTION 'ai_consent_required';END IF;
 IF p_workspace IS NOT NULL AND NOT EXISTS(SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id WHERE w.id=p_workspace AND w.deleted_at IS NULL AND m.learner_id=actor AND m.role IN('owner','editor')) THEN RAISE EXCEPTION 'not_found';END IF;
 IF p_kind='index' AND p_workspace IS NULL THEN RAISE EXCEPTION 'invalid_embedding_call';END IF;
 energy_id:=library_embedding_energy_v1(p_workspace,p_kind,p_source,p_resource);
 INSERT INTO library_embedding_calls(id,workspace_id,learner_id,kind,profile,input_hash,input_characters,energy_request_id,resource_id)
 VALUES(p_id,p_workspace,actor,p_kind,'doubao-embedding-vision-251215:1024:v1',p_hash,p_characters,energy_id,p_resource);
 RETURN true;
END $function$;

CREATE OR REPLACE FUNCTION public.claim_library_embeddings_v1()
 RETURNS TABLE(id uuid, workspace_id uuid, document_version_id uuid, learner_id uuid, lease_token uuid, text_content text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE target uuid;target_version uuid;token uuid:=gen_random_uuid();
BEGIN
 -- A worker crash after sending may have consumed quota: do not replay it.
 UPDATE library_embedding_calls a SET state='unknown',error_code='embedding_worker_interrupted',finished_at=now() WHERE a.state='reserved' AND a.id IN(SELECT c.call_id FROM library_embedding_chunks c WHERE c.state='running' AND c.lease_until<now());
 UPDATE library_embedding_chunks c SET state='unknown',lease_token=NULL,lease_until=NULL,updated_at=now() WHERE c.state='running' AND c.lease_until<now();
 SELECT c.workspace_id,c.document_version_id INTO target,target_version FROM library_embedding_chunks c JOIN blocks b ON b.id=c.block_id AND b.deleted_at IS NULL AND b.source_hash=c.source_hash
 JOIN documents d ON d.current_version_id=c.document_version_id AND d.deleted_at IS NULL
 JOIN document_versions v ON v.id=d.current_version_id AND v.status='ready'
 JOIN workspaces w ON w.id=c.workspace_id AND w.deleted_at IS NULL
 JOIN workspace_members m ON m.workspace_id=w.id AND m.learner_id=w.created_by_learner_id AND m.role IN('owner','editor')
 JOIN learners l ON l.id=w.created_by_learner_id
 WHERE c.state='queued' AND c.run_after<=now() AND c.attempts<3
 AND NOT EXISTS(SELECT 1 FROM account_access a WHERE a.user_id=l.user_id AND a.banned)
 AND (SELECT NOT coalesce(u.banned,false) FROM learners available_learner LEFT JOIN account_access u ON u.user_id=available_learner.user_id WHERE available_learner.id=w.created_by_learner_id)
 ORDER BY c.run_after,c.created_at FOR UPDATE OF c SKIP LOCKED LIMIT 1;
 IF target IS NULL THEN RETURN;END IF;
 RETURN QUERY WITH picked AS(
  SELECT c.id FROM library_embedding_chunks c JOIN blocks b ON b.id=c.block_id AND b.deleted_at IS NULL AND b.source_hash=c.source_hash
  JOIN documents d ON d.current_version_id=c.document_version_id AND d.deleted_at IS NULL
  JOIN document_versions v ON v.id=d.current_version_id AND v.status='ready'
  WHERE c.workspace_id=target AND c.document_version_id=target_version AND c.state='queued' AND c.run_after<=now() AND c.attempts<3
  ORDER BY c.created_at,c.block_id,c.start_character FOR UPDATE OF c SKIP LOCKED LIMIT 10
 ),updated AS(
  UPDATE library_embedding_chunks c SET state='running',attempts=c.attempts+1,lease_token=token,lease_until=now()+interval '2 minutes',updated_at=now()
  WHERE c.id IN(SELECT p.id FROM picked p) RETURNING c.*
 ) SELECT u.id,u.workspace_id,u.document_version_id,w.created_by_learner_id,token,u.text_content FROM updated u JOIN workspaces w ON w.id=u.workspace_id ORDER BY u.block_id,u.start_character;
END $function$;

CREATE OR REPLACE FUNCTION public.claim_course_work_v1(p_lane text)
 RETURNS SETOF course_work_items
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE target uuid;owner uuid;sess uuid;BEGIN
 UPDATE course_work_items SET state='queued',lease_token=NULL,run_after=now() WHERE state='running' AND lease_until<now();
 SELECT i.id,i.learner_id,i.session_id INTO target,owner,sess FROM course_work_items i JOIN course_sessions s ON s.id=i.session_id JOIN workspaces w ON w.id=i.workspace_id
 WHERE i.state='queued' AND i.run_after<=now() AND s.state<>'cancelled' AND (s.state<>'complete' OR i.kind='live_summary') AND w.deleted_at IS NULL
 AND (current_setting('app.classroom_recording_protocol',true)='2' OR NOT EXISTS(SELECT 1 FROM classroom_records r WHERE r.id=s.id))
 AND (i.kind<>'live_summary' OR current_setting('app.classroom_summary_protocol',true)='1')
 AND ((p_lane='live' AND i.kind='asr') OR (p_lane='notes' AND i.kind<>'asr'))
 AND (SELECT NOT coalesce(u.banned,false) FROM learners available_learner LEFT JOIN account_access u ON u.user_id=available_learner.user_id WHERE available_learner.id=i.learner_id)
 ORDER BY (SELECT max(x.last_served_at) FROM course_work_items x WHERE x.learner_id=i.learner_id),(SELECT max(x.last_served_at) FROM course_work_items x WHERE x.session_id=i.session_id),i.created_at
 FOR UPDATE OF i SKIP LOCKED LIMIT 1;
 UPDATE course_work_items SET last_served_at=now() WHERE learner_id=owner AND session_id=sess AND id=target;
 RETURN QUERY UPDATE course_work_items SET state='running',attempt=attempt+1,lease_token=gen_random_uuid(),lease_until=now()+interval '3 minutes' WHERE id=target RETURNING *;
END $function$;

CREATE OR REPLACE FUNCTION public.reserve_library_embedding_paid_v1(p_id uuid, p_tokens integer, p_version integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE c library_embedding_calls%ROWTYPE;p library_embedding_policy%ROWTYPE;l record;k text;bucket timestamptz;person text;cap numeric;a ai_budget_accounts%ROWTYPE;
BEGIN
 SELECT * INTO c FROM library_embedding_calls WHERE id=p_id AND learner_id=app_current_learner_id() AND state='reserved' AND route='metered' FOR UPDATE;
 IF NOT FOUND OR p_tokens NOT BETWEEN 1 AND 20000 OR EXISTS(SELECT 1 FROM library_embedding_paid WHERE id=p_id) THEN RAISE EXCEPTION 'invalid_embedding_call';END IF;
 PERFORM assert_learner_access_v1(c.learner_id);
 IF NOT (SELECT NOT coalesce(u.banned,false) FROM learners available_learner LEFT JOIN account_access u ON u.user_id=available_learner.user_id WHERE available_learner.id=c.learner_id) THEN RAISE EXCEPTION 'ai_consent_required';END IF;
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
END $function$;

CREATE OR REPLACE FUNCTION public.claim_course_job_lane_v1(p_lane text)
 RETURNS SETOF course_jobs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ DECLARE target uuid;BEGIN
 UPDATE course_jobs SET state='failed',error='worker_interrupted',updated_at=now() WHERE state='running' AND lease_until<now();
 SELECT j.id INTO target FROM course_jobs j JOIN workspaces w ON w.id=j.workspace_id WHERE j.state='queued' AND j.run_after<=now() AND w.deleted_at IS NULL AND (j.input->>'mode' IS DISTINCT FROM 'short-answer-feedback' OR current_setting('app.assistant_flow_protocol',true)='1') AND (p_lane='all' OR (p_lane='chat' AND j.kind='chat') OR (p_lane='background' AND j.kind<>'chat')) AND (SELECT NOT coalesce(u.banned,false) FROM learners available_learner LEFT JOIN account_access u ON u.user_id=available_learner.user_id WHERE available_learner.id=j.learner_id)
 ORDER BY (SELECT max(x.last_served_at) FROM course_jobs x WHERE x.learner_id=j.learner_id),j.last_served_at,j.created_at FOR UPDATE OF j SKIP LOCKED LIMIT 1;
 RETURN QUERY UPDATE course_jobs SET state='running',attempt=attempt+1,last_served_at=now(),lease_token=gen_random_uuid(),lease_until=now()+interval '15 minutes',updated_at=now() WHERE id=target RETURNING *;END $function$;
