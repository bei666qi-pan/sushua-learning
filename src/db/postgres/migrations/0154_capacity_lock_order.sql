-- Stored write entrypoints may also be called without PostgresRuntime (admin,
-- dispatch recovery). Acquire the admission lock before their first row lock.
DO $$ DECLARE r record; definition text; BEGIN
 FOR r IN SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang
 WHERE n.nspname='public' AND l.lanname='plpgsql' AND p.proname IN(
 'complete_source_upload_v1','cancel_source_upload_v1','schedule_document_parse_v1',
 'submit_job_v1','claim_job_v2','heartbeat_job_v1','transition_job_v2','request_job_cancel',
 'start_document_parse_v1','record_document_parse_v1','schedule_question_generation_v2',
 'claim_learning_preparations_v1','console_retry_v1') LOOP
  definition:=pg_get_functiondef(r.oid);
  definition:=regexp_replace(definition,'\mBEGIN\M',E'BEGIN\n PERFORM pg_advisory_xact_lock(815101);','i');
  EXECUTE definition;
 END LOOP;
END $$;
