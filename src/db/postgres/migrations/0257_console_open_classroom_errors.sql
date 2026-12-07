-- An unfinished recording is a lifecycle fact, not a processing exception.
-- Preserve actual failed work-item errors even while a classroom remains active.
DO $$ DECLARE definition text;previous text;BEGIN
 definition:=pg_get_functiondef('console_requests_v2(timestamptz,timestamptz)'::regprocedure);previous:=definition;
 definition:=replace(definition,$old$CASE WHEN s.state='active' AND s.kind='classroom' THEN 'recording_incomplete' ELSE coalesce((SELECT i.error FROM course_work_items i WHERE i.session_id=s.id AND i.state='failed' ORDER BY i.created_at DESC LIMIT 1),delivery.outcome->>'deliveryError') END$old$,$new$coalesce((SELECT i.error FROM course_work_items i WHERE i.session_id=s.id AND i.state='failed' ORDER BY i.created_at DESC LIMIT 1),delivery.outcome->>'deliveryError')$new$);
 IF definition=previous THEN RAISE EXCEPTION 'console_open_classroom_error_boundary_missing';END IF;EXECUTE definition;
END $$;
