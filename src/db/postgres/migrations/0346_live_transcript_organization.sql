-- Live topic drafts and post-class drafts share the same reading-version store.
ALTER TABLE course_transcript_edits ALTER COLUMN section_id DROP NOT NULL;
ALTER TABLE course_transcript_edits ADD COLUMN session_id uuid GENERATED ALWAYS AS ((snapshot#>>'{section,sessionId}')::uuid) STORED REFERENCES course_sessions(id) ON DELETE CASCADE;
ALTER TABLE course_transcript_edits ADD COLUMN range_key text GENERATED ALWAYS AS (CASE WHEN section_id IS NULL THEN snapshot#>>'{section,id}' END) STORED;
ALTER TABLE course_transcript_edits ADD CONSTRAINT transcript_edit_target CHECK(section_id IS NOT NULL OR (coalesce(snapshot->>'kind','')='live' AND range_key IS NOT NULL AND range_key LIKE 'live:%' AND session_id IS NOT NULL));
CREATE INDEX transcript_edits_session ON course_transcript_edits(session_id,created_at DESC);
CREATE UNIQUE INDEX transcript_edits_live_applied ON course_transcript_edits(session_id,range_key) WHERE section_id IS NULL AND state='applied';
ALTER POLICY transcript_edits_private ON course_transcript_edits WITH CHECK(
 learner_id=app_current_learner_id() AND
 EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.created_by_learner_id=app_current_learner_id() AND w.deleted_at IS NULL) AND
 EXISTS(SELECT 1 FROM course_jobs j WHERE j.id=job_id AND j.workspace_id=course_transcript_edits.workspace_id AND j.learner_id=app_current_learner_id()) AND
 ((section_id IS NOT NULL AND EXISTS(SELECT 1 FROM course_note_sections s WHERE s.id=section_id AND s.workspace_id=course_transcript_edits.workspace_id AND s.learner_id=app_current_learner_id())) OR
 (section_id IS NULL AND EXISTS(SELECT 1 FROM course_sessions s WHERE s.id=course_transcript_edits.session_id AND s.workspace_id=course_transcript_edits.workspace_id AND s.learner_id=app_current_learner_id() AND s.kind='classroom')))
);

-- Older consumers must not spend a model call on a live range they cannot publish.
DO $$ DECLARE definition text;boundary text:='WHERE j.state=''queued''';BEGIN
 definition:=pg_get_functiondef('claim_course_job_lane_v1(text)'::regprocedure);
 IF position(boundary IN definition)=0 THEN RAISE EXCEPTION 'live_transcript_claim_boundary_missing';END IF;
 EXECUTE replace(definition,boundary,boundary||' AND (NOT (j.input ? ''liveTranscriptRange'') OR current_setting(''app.live_transcript_organization_protocol'',true)=''1'')');
END $$;
CREATE FUNCTION claim_course_job_lane_v6(p_lane text) RETURNS SETOF course_jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$ DECLARE previous text;BEGIN
 previous:=current_setting('app.live_transcript_organization_protocol',true);
 PERFORM set_config('app.live_transcript_organization_protocol','1',true);
 RETURN QUERY SELECT * FROM claim_course_job_lane_v5(p_lane);
 PERFORM set_config('app.live_transcript_organization_protocol',coalesce(previous,''),true);
END $$;
REVOKE ALL ON FUNCTION claim_course_job_lane_v6(text) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'claim_course_job_lane_v5(text)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION claim_course_job_lane_v6(text) TO %I',r.rolname);
 END LOOP;
END $$;
