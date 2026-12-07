CREATE TABLE energy_policy_snapshots(source text NOT NULL,resource_id uuid NOT NULL,policy jsonb NOT NULL,PRIMARY KEY(source,resource_id));
ALTER TABLE energy_policy_snapshots ENABLE ROW LEVEL SECURITY;ALTER TABLE energy_policy_snapshots FORCE ROW LEVEL SECURITY;REVOKE ALL ON energy_policy_snapshots FROM PUBLIC;
CREATE FUNCTION energy_capture_policy_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$ BEGIN
 IF TG_OP='UPDATE' AND to_jsonb(NEW)->>'round_number' IS NOT DISTINCT FROM to_jsonb(OLD)->>'round_number' THEN RETURN NEW;END IF;
 INSERT INTO energy_policy_snapshots(source,resource_id,policy) SELECT TG_TABLE_NAME,NEW.id,jsonb_build_object('version',version,'config',config,'unlimited',unlimited) FROM energy_policy WHERE id ON CONFLICT(source,resource_id) DO UPDATE SET policy=excluded.policy;RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION energy_capture_policy_v1() FROM PUBLIC;
DO $$ DECLARE t text;BEGIN FOREACH t IN ARRAY ARRAY['jobs','course_jobs','course_sessions','document_versions','learning_preparations'] LOOP EXECUTE format('CREATE TRIGGER energy_request_policy AFTER INSERT ON %I FOR EACH ROW EXECUTE FUNCTION energy_capture_policy_v1()',t);END LOOP;END $$;
CREATE TRIGGER energy_round_policy AFTER UPDATE OF round_number ON learning_preparations FOR EACH ROW EXECUTE FUNCTION energy_capture_policy_v1();
CREATE TABLE energy_work_links(source text NOT NULL,resource_id uuid NOT NULL,learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,request_id uuid NOT NULL REFERENCES energy_requests(id),PRIMARY KEY(source,resource_id));
ALTER TABLE energy_work_links ENABLE ROW LEVEL SECURITY;ALTER TABLE energy_work_links FORCE ROW LEVEL SECURITY;REVOKE ALL ON energy_work_links FROM PUBLIC;
ALTER TABLE energy_requests ADD COLUMN required_quantity bigint,ADD COLUMN metered_quantity bigint;
CREATE TABLE energy_included_sources(document_version_id uuid PRIMARY KEY REFERENCES document_versions(id) ON DELETE CASCADE,request_id uuid NOT NULL REFERENCES energy_requests(id));
ALTER TABLE energy_included_sources ENABLE ROW LEVEL SECURITY;ALTER TABLE energy_included_sources FORCE ROW LEVEL SECURITY;REVOKE ALL ON energy_included_sources FROM PUBLIC;
CREATE FUNCTION energy_work_begin_v1(p_source text,p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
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
  IF c.kind IN('chat','note') THEN kind:=CASE WHEN c.kind='chat' OR c.input->>'mode'='short-answer-feedback' THEN 'chat' ELSE 'document' END;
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
-- A verified quantity increase is persisted without starting another paid call.
CREATE FUNCTION energy_work_require_v1(p_source text,p_id uuid,p_quantity bigint) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r energy_requests%ROWTYPE;BEGIN
 IF p_quantity NOT BETWEEN 0 AND 86400000 THEN RAISE EXCEPTION 'invalid_energy_quantity';END IF;
 SELECT e.* INTO r FROM energy_requests e JOIN energy_work_links w ON w.request_id=e.id WHERE w.source=p_source AND w.resource_id=p_id AND w.learner_id=app_current_learner_id();
 IF NOT FOUND THEN RETURN NULL;END IF;PERFORM assert_learner_access_v1(app_current_learner_id());
 UPDATE energy_requests SET metered_quantity=greatest(coalesce(metered_quantity,0),p_quantity) WHERE id=r.id;
 IF p_quantity>r.authorized_quantity AND NOT r.unlimited THEN
  UPDATE energy_requests SET required_quantity=greatest(coalesce(required_quantity,0),p_quantity) WHERE id=r.id;
  RETURN jsonb_build_object('ready',false,'requestId',r.id,'requiredQuantity',p_quantity);
 END IF;
 IF r.unlimited AND p_quantity>r.authorized_quantity THEN UPDATE energy_requests SET authorized_quantity=p_quantity WHERE id=r.id;END IF;
 RETURN jsonb_build_object('ready',true,'requestId',r.id);
END $$;
CREATE FUNCTION energy_work_finish_v1(p_source text,p_id uuid,p_success boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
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
CREATE FUNCTION energy_terminal_session_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r energy_requests%ROWTYPE;old_l text;BEGIN
 IF NEW.state=OLD.state OR NEW.state NOT IN('complete','partial','failed','paused','cancelled') THEN RETURN NEW;END IF;
 SELECT e.* INTO r FROM energy_requests e JOIN energy_accounts a ON a.id=e.account_id WHERE a.learner_id=NEW.learner_id AND e.request_key=CASE WHEN TG_TABLE_NAME='course_sessions' THEN 'session:'||NEW.id::text ELSE 'preparation:'||NEW.id::text||':'||(to_jsonb(NEW)->>'round_number') END;
 IF FOUND THEN old_l:=current_setting('app.learner_id',true);PERFORM set_config('app.learner_id',NEW.learner_id::text,true);PERFORM energy_finish_v1(r.id,r.delivered_quantity,true);PERFORM set_config('app.learner_id',coalesce(old_l,''),true);END IF;RETURN NEW;
END $$;
CREATE TRIGGER energy_session_terminal AFTER UPDATE OF state ON course_sessions FOR EACH ROW EXECUTE FUNCTION energy_terminal_session_v1();
CREATE TRIGGER energy_preparation_terminal AFTER UPDATE OF state ON learning_preparations FOR EACH ROW EXECUTE FUNCTION energy_terminal_session_v1();
CREATE FUNCTION energy_pending_v1() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',r.id,'kind',r.kind,'requiredQuantity',r.required_quantity,'authorizedQuantity',r.authorized_quantity,'points',ceil(r.required_quantity::numeric/(r.price->>'units')::integer)*(r.price->>'points')::integer-r.spent-r.held_daily-r.held_bonus)),'[]'::jsonb) FROM energy_requests r JOIN energy_accounts a ON a.id=r.account_id WHERE a.learner_id=app_current_learner_id() AND r.required_quantity>r.authorized_quantity
$$;
-- Output status changes are persisted before settlement, making recovery safe after a crash.
CREATE FUNCTION energy_terminal_job_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE work_source text;old_l text;BEGIN
 work_source:=CASE TG_TABLE_NAME WHEN 'jobs' THEN 'job' WHEN 'course_jobs' THEN 'course' ELSE 'work' END;
 IF NEW.state=OLD.state OR NEW.state::text NOT IN('succeeded','partially_succeeded','failed','dead_lettered','cancelled','complete') THEN RETURN NEW;END IF;
 IF EXISTS(SELECT 1 FROM energy_work_links WHERE energy_work_links.source=work_source AND resource_id=NEW.id) THEN
 old_l:=current_setting('app.learner_id',true);PERFORM set_config('app.learner_id',NEW.learner_id::text,true);
 PERFORM energy_work_finish_v1(work_source,NEW.id,NEW.state::text IN('succeeded','partially_succeeded','complete'));
 PERFORM set_config('app.learner_id',coalesce(old_l,''),true);END IF;RETURN NEW;
END $$;
CREATE TRIGGER energy_job_terminal AFTER UPDATE OF state ON jobs FOR EACH ROW EXECUTE FUNCTION energy_terminal_job_v1();
CREATE TRIGGER energy_course_terminal AFTER UPDATE OF state ON course_jobs FOR EACH ROW EXECUTE FUNCTION energy_terminal_job_v1();
CREATE TRIGGER energy_work_terminal AFTER UPDATE OF state ON course_work_items FOR EACH ROW EXECUTE FUNCTION energy_terminal_job_v1();
DO $$ DECLARE f record;r record;BEGIN
 FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN('energy_work_begin_v1','energy_work_require_v1','energy_work_finish_v1','energy_terminal_job_v1','energy_terminal_session_v1','energy_pending_v1') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f.sig);END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND (has_function_privilege(rolname,'resolve_authenticated_learner(uuid)','EXECUTE') OR has_function_privilege(rolname,'claim_job_v2(uuid,integer)','EXECUTE')) LOOP
 EXECUTE format('GRANT EXECUTE ON FUNCTION energy_work_begin_v1(text,uuid),energy_work_require_v1(text,uuid,bigint),energy_work_finish_v1(text,uuid,boolean),energy_pending_v1(),energy_unlimited_v1(),assert_learner_access_v1(uuid),energy_reserve_v1(text,text,bigint,boolean),energy_finish_v1(uuid,bigint,boolean) TO %I',r.rolname);END LOOP;
END $$;
CREATE FUNCTION energy_resume_v1(p_request uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r energy_requests%ROWTYPE;result jsonb;BEGIN
 SELECT e.* INTO r FROM energy_requests e JOIN energy_accounts a ON a.id=e.account_id WHERE e.id=p_request AND a.learner_id=app_current_learner_id();
 IF NOT FOUND OR r.required_quantity IS NULL THEN RAISE EXCEPTION 'energy_not_found';END IF;
 PERFORM energy_reserve_v1(r.request_key,r.kind,r.required_quantity,true);
 UPDATE energy_requests SET required_quantity=NULL WHERE id=r.id;
 UPDATE jobs SET state='queued',error_code=NULL,run_after=now(),timeout_at=NULL,max_attempts=least(10,greatest(max_attempts,attempt+1)) WHERE id IN(SELECT resource_id FROM energy_work_links WHERE request_id=r.id AND source='job') AND learner_id=app_current_learner_id() AND error_code IN('energy_insufficient','energy_confirmation_required') AND state IN('failed','dead_lettered');
 UPDATE course_jobs SET state='queued',error=NULL,run_after=now(),lease_token=NULL WHERE id IN(SELECT resource_id FROM energy_work_links WHERE request_id=r.id AND source='course') AND learner_id=app_current_learner_id() AND state='failed';
 UPDATE course_work_items SET state='queued',error=NULL,run_after=now(),lease_token=NULL WHERE id IN(SELECT resource_id FROM energy_work_links WHERE request_id=r.id AND source='work') AND learner_id=app_current_learner_id() AND state='failed';
 SELECT coalesce(jsonb_agg(to_jsonb(j)),'[]'::jsonb) INTO result FROM jobs j WHERE j.id IN(SELECT resource_id FROM energy_work_links WHERE request_id=r.id AND source='job') AND j.state='queued';
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION energy_resume_v1(uuid) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_read_v1(integer)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION energy_resume_v1(uuid) TO %I',r.rolname);END LOOP;END $$;

CREATE FUNCTION energy_include_source_v1(p_source text,p_id uuid,p_document uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE rid uuid;BEGIN
 SELECT request_id INTO rid FROM energy_work_links WHERE source=p_source AND resource_id=p_id AND learner_id=app_current_learner_id();
 IF rid IS NULL THEN RETURN;END IF;
 IF NOT EXISTS(SELECT 1 FROM document_versions v JOIN workspace_members m ON m.workspace_id=v.workspace_id WHERE v.id=p_document AND m.learner_id=app_current_learner_id() AND m.role IN('owner','editor')) THEN RAISE EXCEPTION 'energy_forbidden';END IF;
 INSERT INTO energy_included_sources VALUES(p_document,rid) ON CONFLICT DO NOTHING;
END $$;
REVOKE ALL ON FUNCTION energy_include_source_v1(text,uuid,uuid) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_work_begin_v1(text,uuid)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION energy_include_source_v1(text,uuid,uuid) TO %I',r.rolname);END LOOP;END $$;
