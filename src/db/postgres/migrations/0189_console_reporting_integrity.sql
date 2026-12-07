-- Keep missing modules visible and uncertain historical associations out of rates.
DO $$ DECLARE definition text; BEGIN
 definition:=pg_get_functiondef('console_requests_v2(timestamptz,timestamptz)'::regprocedure);
 definition:=replace(definition,'WITH cards AS (', $replace$WITH suspect_preparations AS (
  SELECT DISTINCT p.id FROM learning_preparations p JOIN course_jobs c ON c.workspace_id=p.workspace_id AND c.learner_id=p.learner_id AND c.kind='recording' AND p.created_at>=c.created_at
  JOIN course_artifacts a ON a.id=c.id
  WHERE p.round_number=0 AND a.body->'followUps'->'documentVersionIds' ? p.document_version_id::text
   AND NOT EXISTS(SELECT 1 FROM console_course_dependencies dep WHERE dep.course_id=c.id AND dep.preparation_id=p.id)
 ), cards AS ($replace$);
 definition:=replace(definition,$literal$WHEN p.document_kind='auto' THEN 'unknown'$literal$, $literal$WHEN p.document_kind='auto' OR p.id IN(SELECT id FROM suspect_preparations) THEN 'unknown'$literal$);
 definition:=replace(definition,$literal$WHEN p.document_kind='auto' THEN '历史用途未确认，未计入完成率'$literal$, $literal$WHEN p.document_kind='auto' OR p.id IN(SELECT id FROM suspect_preparations) THEN '历史用途或课程关联未确认，未计入完成率'$literal$);
 definition:=replace(definition,$literal$a.body->'followUps'->'preparationIds' IS NULL OR EXISTS$literal$, $replace$a.body->'followUps'->'preparationIds' IS NULL OR a.body->'followUps'->'cardJobIds' IS NULL
    OR jsonb_array_length(coalesce(a.body->'followUps'->'preparationIds','[]'::jsonb)) < jsonb_array_length(coalesce(a.body->'followUps'->'documentVersionIds','[]'::jsonb))
    OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(coalesce(a.body->'followUps'->'cardJobIds','[]'::jsonb)) x WHERE NOT EXISTS(SELECT 1 FROM course_children cc WHERE cc.course_id=c.id AND cc.source='flashcards' AND cc.id::text=x.value))
    OR EXISTS$replace$);
 EXECUTE definition;
 definition:=pg_get_functiondef('console_business_v2(integer,integer,text,text,uuid)'::regprocedure);
 definition:=replace(definition,'modules AS(SELECT module,count(*) AS total,count(*) FILTER(WHERE state=', 'modules AS(SELECT catalogue.module,count(r.id) AS total,count(r.id) FILTER(WHERE state=');
 definition:=replace(definition,$literal$AS unknown FROM all_rows GROUP BY module)$literal$, $literal$AS unknown FROM (VALUES('material'),('questions'),('note'),('recording'),('audio'),('chat'),('link'),('flashcards')) catalogue(module) LEFT JOIN all_rows r ON r.module=catalogue.module GROUP BY catalogue.module)$literal$);
 definition:=replace(definition,'jsonb_agg(m ORDER BY module)',$literal$jsonb_agg(m ORDER BY array_position(ARRAY['material','questions','note','recording','audio','chat','link','flashcards'],module))$literal$);
 EXECUTE definition;
END $$;

CREATE FUNCTION console_attention_v2() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT jsonb_build_object('pendingFeedback',(SELECT count(*) FROM user_feedback f LEFT JOIN console_feedback c ON c.feedback_id=f.id WHERE coalesce(c.status,'pending')<>'resolved'),
 'pendingJobs',(SELECT count(*) FROM jobs WHERE state IN('queued','running','cancel_requested')),
 'coursePending',(SELECT count(*) FROM course_jobs WHERE state IN('queued','running')),
 'online',(SELECT count(*) FROM learner_presence WHERE last_seen_at>=now()-interval '45 seconds'),'asOf',now())
$$;
REVOKE ALL ON FUNCTION console_attention_v2() FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_read_v1(text,integer,integer,text,text,uuid)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION console_attention_v2() TO %I',r.rolname);
 END LOOP;
END $$;

CREATE FUNCTION console_business_outcome_v2(p_source text,p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 IF p_source='preparation' THEN
  SELECT jsonb_build_object('kind',p.document_kind,'targetCount',CASE WHEN p.document_kind='material' THEN p.target_count END,
   'publishedCount',CASE WHEN p.document_kind='material' THEN (SELECT count(DISTINCT i.question_version_id) FROM learning_generation_items i WHERE i.preparation_id=p.id AND i.question_version_id IS NOT NULL) END,
   'sourceItems',CASE WHEN p.document_kind='questions' THEN jsonb_array_length(coalesce(p.original_manifest,'[]'::jsonb)) END)
  INTO result FROM learning_preparations p WHERE p.id=p_id;
 ELSIF p_source='course' THEN
  SELECT jsonb_build_object('noteSaved',a.kind='note','audioSaved',a.kind='audio' AND a.body ? 'audioKey','transcriptSaved',a.body ? 'transcript','artifactSaved',a.id IS NOT NULL)
  INTO result FROM course_jobs c LEFT JOIN course_artifacts a ON a.id=c.result WHERE c.id=p_id;
 ELSIF p_source='document' THEN
  SELECT jsonb_build_object('pages',v.page_count,'parsed',v.status='ready') INTO result FROM documents d JOIN document_versions v ON v.id=d.current_version_id WHERE d.id=p_id;
 ELSE result:='{}'::jsonb;
 END IF;
 RETURN coalesce(result,'{}'::jsonb);
END $$;
REVOKE ALL ON FUNCTION console_business_outcome_v2(text,uuid) FROM PUBLIC;
DO $$ DECLARE definition text; BEGIN
 definition:=pg_get_functiondef('console_business_v2(integer,integer,text,text,uuid)'::regprocedure);
 definition:=replace(definition,'SELECT * FROM filtered ORDER BY','SELECT f.*,CASE WHEN p_id IS NOT NULL THEN console_business_outcome_v2(f.source,f.id) ELSE NULL END AS outcome FROM filtered f ORDER BY');
 EXECUTE definition;
END $$;
