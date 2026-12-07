-- Count one submission, retaining episode/session delivery and original failures.
CREATE FUNCTION console_link_delivery_v1(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH episodes AS (
  SELECT e.id,e.title,e.page,
   CASE WHEN s.id IS NULL THEN CASE WHEN e.stage IN('complete','failed','cancelled') THEN e.stage ELSE 'running' END
    WHEN s.state IN('active','finishing') THEN 'running'
    WHEN s.state='complete' AND facts.value->>'deliveryError' IS NOT NULL THEN 'partial'
    WHEN s.state='failed' AND (facts.value->>'noteSaved')::boolean THEN 'partial'
    ELSE s.state END AS state,
   CASE WHEN s.id IS NULL THEN e.error ELSE coalesce(
    (SELECT coalesce(w.error_code,w.error) FROM course_work_items w WHERE w.session_id=s.id AND w.state='failed' ORDER BY w.created_at,w.id LIMIT 1),facts.value->>'deliveryError') END AS error,
   coalesce((facts.value->>'noteSaved')::boolean,e.note_id IS NOT NULL) AS note_saved,
   coalesce((facts.value->>'transcriptSaved')::boolean,e.document_version_id IS NOT NULL) AS transcript_saved,
   coalesce((facts.value->>'audioSaved')::boolean,false) AS audio_saved,
   CASE WHEN s.id IS NULL THEN 'episode' ELSE 'course' END AS source
  FROM course_link_episodes e LEFT JOIN course_sessions s ON s.id=e.id AND s.workspace_id=e.workspace_id AND s.learner_id=e.learner_id
  LEFT JOIN LATERAL console_course_session_outcome_v1(s.id) facts(value) ON s.id IS NOT NULL
  WHERE e.batch_id=p_id
 ) SELECT jsonb_build_object(
  'state',CASE WHEN count(*)=0 THEN 'unknown' WHEN bool_or(state IN('running','queued')) THEN 'running'
   WHEN bool_and(state='complete') THEN 'complete' WHEN bool_and(state='cancelled') THEN 'cancelled'
   WHEN bool_or(state IN('complete','partial') OR note_saved) THEN 'partial' ELSE 'failed' END,
  'errorCode',(array_agg(error ORDER BY page,id) FILTER(WHERE state NOT IN('complete','cancelled') AND error IS NOT NULL))[1],
  'children',coalesce(jsonb_agg(jsonb_build_object('id',id,'source',source,'title',title,'state',state,'errorCode',error) ORDER BY page,id),'[]'::jsonb),
  'noteSaved',coalesce(bool_or(note_saved),false),'artifactSaved',coalesce(bool_or(note_saved),false),
  'transcriptSaved',coalesce(bool_or(transcript_saved),false),'audioSaved',coalesce(bool_or(audio_saved),false)) FROM episodes
$$;
REVOKE ALL ON FUNCTION console_link_delivery_v1(uuid) FROM PUBLIC;
DO $$ DECLARE definition text;old text;replacement text;BEGIN
 definition:=pg_get_functiondef('console_requests_v2(timestamptz,timestamptz)'::regprocedure);
 old:='FROM course_sessions s CROSS JOIN LATERAL console_course_session_outcome_v1(s.id) delivery(outcome) WHERE s.created_at>=p_from AND s.created_at<p_to';
 IF position(old in definition)=0 THEN RAISE EXCEPTION 'console_link_session_boundary_missing';END IF;
 definition:=replace(definition,old,old||' AND NOT EXISTS(SELECT 1 FROM course_link_episodes e WHERE e.id=s.id AND e.workspace_id=s.workspace_id AND e.learner_id=s.learner_id)');
 old:=substring(definition from $pattern$SELECT b.id,'link','link',b.title,[\s\S]*?FROM course_link_batches b WHERE b.created_at>=p_from AND b.created_at<p_to$pattern$);
 IF old IS NULL THEN RAISE EXCEPTION 'console_link_batch_boundary_missing';END IF;
 replacement:=$new$SELECT b.id,'link','link',b.title,delivery.value->>'state',
 b.created_at,coalesce((SELECT max(e.updated_at) FROM course_link_episodes e WHERE e.batch_id=b.id),b.created_at),b.workspace_id,delivery.value->>'errorCode',
 delivery.value->'children','一次链接导入；分集与小节不重复计数'
 FROM course_link_batches b CROSS JOIN LATERAL console_link_delivery_v1(b.id) delivery(value) WHERE b.created_at>=p_from AND b.created_at<p_to$new$;
 EXECUTE replace(definition,old,replacement);
 definition:=pg_get_functiondef('console_business_outcome_v2(text,uuid)'::regprocedure);
 old:='IF p_source=''course'' THEN';
 IF position(old in definition)=0 THEN RAISE EXCEPTION 'console_link_outcome_boundary_missing';END IF;
 EXECUTE replace(definition,old,$new$IF p_source='link' THEN RETURN console_link_delivery_v1(p_id)-'state'-'errorCode'-'children';END IF;
 IF p_source='course' THEN$new$);
END $$;
