-- Explicitly requested notes can run after a classroom has finished, without
-- reopening or finalizing the whole recording.
DO $$ DECLARE definition text; previous text; BEGIN
 definition:=pg_get_functiondef('claim_course_work_v1(text)'::regprocedure);previous:=definition;
 definition:=replace(definition,$old$(s.state <> 'complete'::text OR i.kind = 'live_summary'::text)$old$,
  $new$(s.state <> 'complete'::text OR i.kind = 'live_summary'::text OR (i.kind = 'section'::text AND i.input->>'manualSection' = 'true'))$new$);
 IF definition=previous THEN
  definition:=replace(definition,$old$(s.state<>'complete' OR i.kind='live_summary')$old$,
   $new$(s.state<>'complete' OR i.kind='live_summary' OR (i.kind='section' AND i.input->>'manualSection'='true'))$new$);
 END IF;
 IF definition=previous THEN RAISE EXCEPTION 'manual_section_note_claim_boundary_not_found'; END IF;
 EXECUTE definition;
END $$;
