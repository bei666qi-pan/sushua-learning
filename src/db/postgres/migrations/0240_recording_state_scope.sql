-- File/video sessions can be active while their saved sources are being
-- processed. Only classroom capture waits for a complete recording manifest.
DO $$ DECLARE definition text;previous text;BEGIN
 definition:=pg_get_functiondef('console_requests_v2(timestamptz,timestamptz)'::regprocedure);previous:=definition;
 definition:=replace(definition,$old$CASE s.state WHEN 'active' THEN 'paused' WHEN 'finishing' THEN 'running' ELSE s.state END$old$,
  $new$CASE s.state WHEN 'active' THEN CASE WHEN s.kind='classroom' THEN 'paused' ELSE 'running' END WHEN 'finishing' THEN 'running' ELSE s.state END$new$);
 definition:=replace(definition,$old$CASE WHEN s.state='active' THEN 'recording_incomplete'$old$,
  $new$CASE WHEN s.state='active' AND s.kind='classroom' THEN 'recording_incomplete'$new$);
 IF definition=previous THEN RAISE EXCEPTION 'console_recording_scope_not_updated';END IF;
 EXECUTE definition;
 definition:=pg_get_functiondef('console_attention_v2()'::regprocedure);previous:=definition;
 definition:=replace(definition,$old$FROM course_sessions WHERE state='finishing'$old$,
  $new$FROM course_sessions WHERE state='finishing' OR (state='active' AND kind<>'classroom')$new$);
 IF definition=previous THEN RAISE EXCEPTION 'console_recording_attention_scope_not_updated';END IF;
 EXECUTE definition;
END $$;
