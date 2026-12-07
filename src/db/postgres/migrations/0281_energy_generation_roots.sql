-- Freeze the parent's round and price when a durable batch-job relation is
-- recorded. A later continuation cannot rebind an older job to its new round.
CREATE OR REPLACE FUNCTION record_learning_batch_job_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF NEW.job_id IS NOT NULL AND (TG_OP='INSERT' OR NEW.job_id IS DISTINCT FROM OLD.job_id) THEN
  INSERT INTO learning_batch_jobs(workspace_id,preparation_id,batch_ordinal,job_id,energy_round,energy_policy)
  SELECT NEW.workspace_id,NEW.preparation_id,NEW.ordinal,NEW.job_id,p.round_number,s.policy
  FROM jobs j JOIN learning_preparations p ON p.id=NEW.preparation_id AND p.workspace_id=NEW.workspace_id AND p.learner_id=j.learner_id
  LEFT JOIN energy_policy_snapshots s ON s.source='learning_preparations' AND s.resource_id=p.id
  WHERE j.id=NEW.job_id AND j.workspace_id=NEW.workspace_id ON CONFLICT(job_id) DO NOTHING;
 END IF;RETURN NEW;
END $$;
CREATE FUNCTION energy_usage_job_open_v2(p_job uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j jobs%ROWTYPE;link learning_batch_jobs%ROWTYPE;key text;source text:='jobs';kind text;BEGIN
 SELECT * INTO STRICT j FROM jobs WHERE id=p_job AND learner_id=app_current_learner_id();
 IF j.type::text='question.generate' THEN
  kind:='questions';SELECT * INTO link FROM learning_batch_jobs WHERE job_id=j.id;
  IF FOUND THEN
   IF link.energy_round IS NULL OR link.energy_policy->>'usageVersion' IS DISTINCT FROM '2' THEN RETURN NULL;END IF;
   key:='preparation:'||link.preparation_id::text||':'||link.energy_round::text;source:='learning_batch_jobs';
  END IF;
 ELSIF j.type::text='flashcards.generate' THEN kind:='cards';
 ELSE RETURN NULL;END IF;
 key:=coalesce(key,'job:'||j.id::text);
 RETURN energy_usage_open_v2(key,kind,encode(sha256(convert_to(key,'UTF8')),'hex'),'{"inputChars":0,"outputChars":0,"audioMs":0,"images":0}',source,j.id);
END $$;
-- The existing terminal trigger closes the same usage request for both queues.
CREATE OR REPLACE FUNCTION energy_usage_link_v2(p_request uuid,p_source text,p_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE owner_id uuid;prior uuid;BEGIN
 IF p_source='course' THEN SELECT learner_id INTO owner_id FROM course_jobs WHERE id=p_id;
 ELSIF p_source='job' THEN SELECT learner_id INTO owner_id FROM jobs WHERE id=p_id;
 ELSE RAISE EXCEPTION 'invalid_energy_work';END IF;
 IF owner_id IS DISTINCT FROM app_current_learner_id() OR NOT EXISTS(SELECT 1 FROM energy_usage_requests u JOIN energy_requests r ON r.id=u.request_id JOIN energy_accounts a ON a.id=r.account_id WHERE r.id=p_request AND a.learner_id=owner_id) THEN RAISE EXCEPTION 'energy_forbidden';END IF;
 INSERT INTO energy_work_links(source,resource_id,learner_id,request_id) VALUES(p_source,p_id,owner_id,p_request) ON CONFLICT DO NOTHING;
 SELECT request_id INTO prior FROM energy_work_links WHERE source=p_source AND resource_id=p_id;
 IF prior IS DISTINCT FROM p_request THEN RAISE EXCEPTION 'energy_idempotency_conflict';END IF;
END $$;
REVOKE ALL ON FUNCTION energy_usage_job_open_v2(uuid) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_work_begin_v1(text,uuid)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION energy_usage_job_open_v2(uuid) TO %I',r.rolname);
 END LOOP;
END $$;
