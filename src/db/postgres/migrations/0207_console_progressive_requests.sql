-- A progressive session is one user request; its slices and sections are children.
DO $$ DECLARE definition text; BEGIN
 definition:=pg_get_functiondef('console_requests_v2(timestamptz,timestamptz)'::regprocedure);
 definition:=replace(definition,'UNION ALL
  SELECT j.id,''flashcards''', $new$UNION ALL
  SELECT s.id,'course',CASE s.kind WHEN 'classroom' THEN 'recording' WHEN 'bilibili' THEN 'link' ELSE 'note' END,s.title,
   CASE s.state WHEN 'active' THEN 'running' WHEN 'finishing' THEN 'running' ELSE s.state END,
   s.created_at,s.updated_at,s.workspace_id,
   (SELECT i.error FROM course_work_items i WHERE i.session_id=s.id AND i.state='failed' ORDER BY i.created_at DESC LIMIT 1),
   coalesce((SELECT jsonb_agg(jsonb_build_object('id',i.id,'source','task','state',i.state,'type',i.kind) ORDER BY i.created_at,i.id) FROM course_work_items i WHERE i.session_id=s.id),'[]'::jsonb),
   '一次课程或课堂请求；录音分片、笔记分段和重试不重复计数'
  FROM course_sessions s WHERE s.created_at>=p_from AND s.created_at<p_to
  UNION ALL
  SELECT j.id,'flashcards'$new$);
 IF position('FROM course_sessions s WHERE s.created_at' in definition)=0 THEN RAISE EXCEPTION 'console_request_projection_not_updated'; END IF;
 -- Imported source files and generated section documents belong to the session.
 definition:=replace(definition,'AND NOT EXISTS(SELECT 1 FROM course_link_episodes e WHERE e.document_version_id=v.id)',
  'AND NOT EXISTS(SELECT 1 FROM course_link_episodes e WHERE e.document_version_id=v.id)
   AND NOT EXISTS(SELECT 1 FROM course_sessions s WHERE s.source_document_id=v.id)
   AND NOT EXISTS(SELECT 1 FROM course_note_sections s WHERE s.document_version_id=v.id)');
 EXECUTE definition;
 definition:=pg_get_functiondef('console_attention_v2()'::regprocedure);
 definition:=replace(definition,'''coursePending'',(SELECT count(*) FROM course_jobs WHERE state IN(''queued'',''running''))',
 '''coursePending'',(SELECT (SELECT count(*) FROM course_jobs WHERE state IN(''queued'',''running''))+(SELECT count(*) FROM course_sessions WHERE state IN(''active'',''finishing'')))');
 EXECUTE definition;
END $$;

ALTER FUNCTION console_business_outcome_v2(text,uuid) RENAME TO console_business_outcome_before_progressive_v2;
CREATE FUNCTION console_business_outcome_v2(p_source text,p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 IF p_source='course' THEN
  SELECT jsonb_build_object('noteSaved',EXISTS(SELECT 1 FROM course_note_sections n WHERE n.session_id=s.id AND n.note_id IS NOT NULL),
   'audioSaved',EXISTS(SELECT 1 FROM course_session_slices x WHERE x.session_id=s.id AND x.object_key IS NOT NULL),
   'transcriptSaved',EXISTS(SELECT 1 FROM course_session_slices x WHERE x.session_id=s.id AND x.text_content<>''),
   'artifactSaved',EXISTS(SELECT 1 FROM course_note_sections n WHERE n.session_id=s.id AND n.note_id IS NOT NULL))
  INTO result FROM course_sessions s WHERE s.id=p_id;
 END IF;
 RETURN coalesce(result,console_business_outcome_before_progressive_v2(p_source,p_id));
END $$;
REVOKE ALL ON FUNCTION console_business_outcome_v2(text,uuid) FROM PUBLIC;
