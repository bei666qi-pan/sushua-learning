-- Finalization may be created before later audio windows close into sections.
-- Keep it eligible only after its own prerequisites settle; preserve the
-- existing learner/session fairness, leases, protocol gates and permissions.
CREATE INDEX course_work_unsettled_session ON course_work_items(session_id)
 WHERE state IN ('queued','running') AND kind<>'live_summary';
DO $$ DECLARE definition text;previous text;BEGIN
 definition:=pg_get_functiondef('claim_course_work_v1(text)'::regprocedure);previous:=definition;
 definition:=replace(definition,$old$i.state='queued' AND i.run_after<=now()$old$,
  $new$i.state='queued' AND i.run_after<=now()
 AND (i.kind<>'finalize' OR NOT EXISTS(SELECT 1 FROM course_work_items dependency WHERE dependency.session_id=i.session_id AND dependency.id<>i.id AND dependency.kind<>'live_summary' AND dependency.state IN ('queued','running')))$new$);
 IF definition=previous THEN RAISE EXCEPTION 'course_finalize_dependency_boundary_not_found';END IF;
 EXECUTE definition;
END $$;
