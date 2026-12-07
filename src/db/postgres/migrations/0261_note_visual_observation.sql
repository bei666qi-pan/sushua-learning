-- Automatic visual rendering is a child of the note request. Keep paid ledgers
-- and queue records intact; only the shared user-request projection excludes it.
DO $$ DECLARE definition text;previous text;BEGIN
 definition:=pg_get_functiondef('console_requests_v2(timestamptz,timestamptz)'::regprocedure);previous:=definition;
 definition:=replace(definition,'WHERE c.created_at>=p_from AND c.created_at<p_to AND',
  'WHERE c.created_at>=p_from AND c.created_at<p_to AND coalesce(c.input->>''mode'','''')<>''note-visual'' AND');
 IF definition=previous THEN RAISE EXCEPTION 'note_visual_request_projection_missing';END IF;
 EXECUTE definition;
END $$;
