-- Internal attempts remain immutable facts; show their authoritative parent delivery separately.
CREATE FUNCTION console_task_delivery_v1(p_job uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT jsonb_build_object('id',p.id,'source','preparation',
  'state',CASE WHEN p.document_kind='auto' THEN 'unknown' WHEN console_preparation_source_complete_v1(p.id) THEN 'complete' ELSE console_request_state_v2(p.state) END,
  'targetCount',coalesce(p.target_questions,p.target_count),'sourceLimited',console_preparation_source_complete_v1(p.id),
  'publishedCount',(SELECT count(DISTINCT question_version_id) FROM learning_generation_items WHERE preparation_id=p.id AND question_version_id IS NOT NULL))
 FROM jobs j JOIN learning_batch_jobs h ON h.job_id=j.id AND h.workspace_id=j.workspace_id
 JOIN learning_preparations p ON p.id=h.preparation_id
  AND p.workspace_id=j.workspace_id AND p.learner_id=j.learner_id AND p.document_version_id=j.resource_id
 WHERE j.id=p_job AND j.type IN('question.generate','question.answer')
 AND NOT EXISTS(SELECT 1 FROM console_course_dependencies d WHERE d.preparation_id=p.id AND d.owned)
$$;
REVOKE ALL ON FUNCTION console_task_delivery_v1(uuid) FROM PUBLIC;
ALTER FUNCTION console_read_v1(text,integer,integer,text,text,uuid) RENAME TO console_read_before_task_delivery_v1;
CREATE FUNCTION console_read_v1(p_kind text,p_days integer,p_page integer,p_state text,p_type text,p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 result:=console_read_before_task_delivery_v1(p_kind,p_days,p_page,p_state,p_type,p_id);
 IF p_kind='tasks' THEN
  RETURN result||jsonb_build_object('items',coalesce((SELECT jsonb_agg(item||jsonb_build_object(
   'delivery',console_task_delivery_v1((item->>'id')::uuid),
   'tutorMode',(SELECT mode FROM learning_assists WHERE job_id=(item->>'id')::uuid)) ORDER BY ordinal)
   FROM jsonb_array_elements(result->'items') WITH ORDINALITY t(item,ordinal)),'[]'::jsonb));
 END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION console_read_v1(text,integer,integer,text,text,uuid) FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(oid,'console_read_before_task_delivery_v1(text,integer,integer,text,text,uuid)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION console_read_v1(text,integer,integer,text,text,uuid) TO %I',r.rolname);
 END LOOP;
END $$;
