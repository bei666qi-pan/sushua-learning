-- Preserve existing Bilibili sessions; new providers share the video kind.
ALTER TABLE course_sessions DROP CONSTRAINT course_sessions_kind_check;
ALTER TABLE course_sessions ADD CONSTRAINT course_sessions_kind_check CHECK(kind IN ('classroom','file','bilibili','video'));

DO $$ DECLARE definition text; updated text; BEGIN
 definition:=pg_get_functiondef('console_requests_v2(timestamptz,timestamptz)'::regprocedure);
 updated:=replace(definition, 'WHEN ''bilibili'' THEN ''link''', 'WHEN ''bilibili'' THEN ''link'' WHEN ''video'' THEN ''link''');
 IF updated=definition THEN RAISE EXCEPTION 'console_video_projection_not_updated'; END IF;
 EXECUTE updated;
END $$;
