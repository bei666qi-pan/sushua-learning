-- A later-applied compatibility backfill can replace the v2 admission bridge
-- with its older definition. Restore one entry point for Web and workers.
-- Existing legacy links keep their original request and price; do not rebind
-- or reprice historical work when it resumes.
CREATE OR REPLACE FUNCTION energy_work_begin_v1(p_source text,p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE data jsonb;c course_jobs%ROWTYPE;kind text;key text;BEGIN
 IF EXISTS(SELECT 1 FROM energy_work_links l WHERE l.source=p_source AND l.resource_id=p_id
   AND l.learner_id=app_current_learner_id()
   AND NOT EXISTS(SELECT 1 FROM energy_usage_requests u WHERE u.request_id=l.request_id)) THEN
  RETURN energy_work_begin_legacy_v1(p_source,p_id);
 END IF;
 IF p_source='job' THEN data:=energy_usage_job_open_v2(p_id);
 ELSIF p_source='work' THEN data:=energy_usage_session_open_v2(p_id);
 ELSIF p_source='course' THEN
  SELECT * INTO c FROM course_jobs WHERE id=p_id AND learner_id=app_current_learner_id();
  IF FOUND AND c.input->>'mode'='visualize' THEN RETURN energy_work_begin_legacy_v1(p_source,p_id);END IF;
  IF FOUND AND c.kind IN('chat','note','audio','recording','link') THEN
   kind:=CASE WHEN c.kind='audio' THEN 'speech'
    WHEN c.kind='recording' OR c.kind='link' AND (c.input ? 'episodeId' OR c.input->>'url' LIKE '%bilibili.com%') THEN 'audio'
    WHEN c.kind='chat' OR c.input->>'mode' IN('ai-check','short-answer-feedback') THEN 'chat' ELSE 'document' END;
   key:='course_jobs:'||p_id::text;
   data:=energy_usage_root_open_v2(key,kind,encode(sha256(convert_to(key,'UTF8')),'hex'),'course_jobs',p_id);
  END IF;
 END IF;
 IF data IS NULL THEN RETURN energy_work_begin_legacy_v1(p_source,p_id);END IF;
 PERFORM energy_usage_link_v2((data->>'id')::uuid,p_source,p_id);
 RETURN data||jsonb_build_object('requestId',data->'id','usageVersion',2);
END $$;
REVOKE ALL ON FUNCTION energy_work_begin_v1(text,uuid) FROM PUBLIC;
