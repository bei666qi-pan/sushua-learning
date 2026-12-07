-- Existing synchronous admissions must link to the same v2 root as the worker.
ALTER FUNCTION energy_work_begin_v1(text,uuid) RENAME TO energy_work_begin_legacy_v1;
CREATE FUNCTION energy_work_begin_v1(p_source text,p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE data jsonb;c course_jobs%ROWTYPE;kind text;key text;BEGIN
 IF p_source='job' THEN data:=energy_usage_job_open_v2(p_id);
 ELSIF p_source='work' THEN data:=energy_usage_session_open_v2(p_id);
 ELSIF p_source='course' THEN
  SELECT * INTO c FROM course_jobs WHERE id=p_id AND learner_id=app_current_learner_id();
  IF FOUND AND c.kind IN('chat','note','audio','recording','link') THEN
   kind:=CASE WHEN c.kind='audio' THEN 'speech' WHEN c.kind='recording' OR c.kind='link' AND (c.input ? 'episodeId' OR c.input->>'url' LIKE '%bilibili.com%') THEN 'audio' WHEN c.kind='chat' OR c.input->>'mode' IN('ai-check','short-answer-feedback') THEN 'chat' ELSE 'document' END;
   key:='course_jobs:'||p_id::text;data:=energy_usage_root_open_v2(key,kind,encode(sha256(convert_to(key,'UTF8')),'hex'),'course_jobs',p_id);
  END IF;
 END IF;
 IF data IS NULL THEN RETURN energy_work_begin_legacy_v1(p_source,p_id);END IF;
 PERFORM energy_usage_link_v2((data->>'id')::uuid,p_source,p_id);
 RETURN data||jsonb_build_object('requestId',data->'id','usageVersion',2);
END $$;
REVOKE ALL ON FUNCTION energy_work_begin_v1(text,uuid) FROM PUBLIC;
-- Embedding is an internal part of the parent action. A funded prefix remains
-- indexable even when its unpaid tail is awaiting more energy.
DO $$ DECLARE definition text;BEGIN
 definition:=pg_get_functiondef('library_embedding_energy_v1(uuid,text,text,uuid)'::regprocedure);
 definition:=replace(definition,' IF r.state=''released''', ' IF EXISTS(SELECT 1 FROM energy_usage_requests WHERE request_id=rid) THEN RETURN rid;END IF; IF r.state=''released''');
 EXECUTE definition;
 -- Original-answer jobs have the same explicit preparation relation as other batches.
 definition:=pg_get_functiondef('energy_usage_job_open_v2(uuid)'::regprocedure);
 definition:=replace(definition,$old$j.type::text='question.generate'$old$,$new$j.type::text IN('question.generate','question.answer')$new$);
 EXECUTE definition;
 -- Link selection checks only the first recoverable window in v2, preserving
 -- the original full-operation preflight for already frozen legacy requests.
 definition:=pg_get_functiondef('check_course_link_energy_v1(uuid[])'::regprocedure);
 definition:=replace(definition,'   PERFORM energy_reserve_v1(''course:''', $patch$   IF episode.policy->>'usageVersion'='2' THEN
    IF NOT energy_usage_hold_v2((energy_usage_root_open_v2('course_jobs:'||coalesce(episode.job_id,episode.id)::text,'audio',encode(sha256(convert_to('course_jobs:'||coalesce(episode.job_id,episode.id)::text,'UTF8')),'hex'),'course_jobs',coalesce(episode.job_id,episode.id))->>'id')::uuid,jsonb_build_object('inputChars',0,'outputChars',2000,'audioMs',least(60000,ceil(episode.duration*1000)::bigint),'images',0)) THEN RAISE EXCEPTION 'energy_insufficient';END IF;CONTINUE;END IF;
   PERFORM energy_reserve_v1('course:'$patch$);
 EXECUTE definition;
END $$;
DO $$ DECLARE r record;BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_work_begin_legacy_v1(text,uuid)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION energy_work_begin_v1(text,uuid) TO %I',r.rolname);END LOOP;END $$;
