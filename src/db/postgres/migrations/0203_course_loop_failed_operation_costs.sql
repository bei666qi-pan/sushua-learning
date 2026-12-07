-- An attempted note operation can incur fees even when validation fails before its usage checkpoint.
-- Count operations once, regardless of retry attempts; their monetary total remains unknown.
-- Keep recorded as the settled subtotal; pending or unpriced operations make the total unknown.
-- Aggregate only persisted classroom, answer and retest facts. No raw sources or identities leave this function.
CREATE OR REPLACE FUNCTION console_course_loop_v1(p_from timestamptz,p_to timestamptz,p_excluded uuid[] DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;BEGIN
 IF p_to<=p_from OR p_to-p_from>interval '366 days' OR cardinality(p_excluded)>100 THEN RAISE EXCEPTION 'invalid_course_loop_range';END IF;
 WITH sessions AS (
  SELECT s.* FROM course_sessions s JOIN workspaces w ON w.id=s.workspace_id
  WHERE s.kind='classroom' AND s.created_at>=p_from AND s.created_at<p_to AND w.deleted_at IS NULL
   AND NOT(s.learner_id=ANY(p_excluded))
 ), recorded AS (
  SELECT s.id,s.workspace_id,s.learner_id FROM sessions s WHERE EXISTS(
   SELECT 1 FROM course_session_slices slice WHERE slice.session_id=s.id AND slice.object_key IS NOT NULL
  )
 ), notes AS (
  SELECT DISTINCT s.id,s.learner_id FROM sessions s JOIN course_note_sections n ON n.session_id=s.id
  JOIN course_artifacts a ON a.id=n.note_id AND a.learner_id=s.learner_id WHERE n.state='ready'
 ), checked AS (
  SELECT c.id,c.session_id,c.learner_id FROM course_learning_checks c JOIN sessions s ON s.id=c.session_id
  JOIN course_learning_check_items i ON i.round_id=c.id
  WHERE c.automatic AND i.question_version_id IS NOT NULL
  GROUP BY c.id,c.session_id,c.learner_id HAVING count(*)=3 AND bool_and(EXISTS(
   SELECT 1 FROM responses r JOIN attempts attempt ON attempt.id=r.attempt_id AND attempt.learner_id=c.learner_id
   WHERE r.question_version_id=i.question_version_id AND r.workspace_id=i.workspace_id AND r.correctness<>'ungraded' AND r.answered_at<p_to
  ))
 ), retests AS (
  SELECT r.* FROM course_retests r JOIN workspaces w ON w.id=r.workspace_id
  WHERE r.created_at>=p_from AND r.created_at<p_to AND w.deleted_at IS NULL AND NOT(r.learner_id=ANY(p_excluded))
 ), observed AS (
  SELECT * FROM retests WHERE due_at<=p_to-interval '72 hours'
 ), repeated AS (
  SELECT r.learner_id FROM recorded r WHERE EXISTS(SELECT 1 FROM checked c WHERE c.session_id=r.id)
  GROUP BY r.learner_id HAVING count(DISTINCT r.id)>=2
 ), linked_jobs AS (
  SELECT b.job_id AS id FROM course_learning_check_items i JOIN course_learning_checks c ON c.id=i.round_id
   JOIN sessions s ON s.id=c.session_id JOIN learning_batches b ON b.preparation_id=i.preparation_id WHERE b.job_id IS NOT NULL
  UNION SELECT explain_job_id FROM retests WHERE explain_job_id IS NOT NULL
  UNION SELECT check_job_id FROM retests WHERE check_job_id IS NOT NULL
 ), priced AS (
  SELECT r.* FROM ai_budget_reservations r JOIN linked_jobs j ON j.id=r.job_id WHERE r.created_at>=p_from AND r.created_at<p_to
 ), unpriced AS (
  SELECT i.id FROM course_work_items i JOIN sessions s ON s.id=i.session_id
  WHERE i.kind='section' AND (i.checkpoint ? 'usage' OR i.attempt>0 OR i.state IN ('running','complete','failed')) OR i.kind='asr' AND EXISTS(
   SELECT 1 FROM course_session_slices slice WHERE slice.session_id=i.session_id AND slice.sequence=(i.input->>'sequence')::integer AND slice.object_key IS NOT NULL
  )
 )
 SELECT jsonb_build_object(
  'schemaVersion',1,'basis','persisted_classroom_learning','timeZone','Asia/Shanghai','from',p_from,'asOf',p_to,'excludedLearnerCount',cardinality(p_excluded),
  'recordedSessions',(SELECT count(*) FROM recorded),'recordedLearners',(SELECT count(DISTINCT learner_id) FROM recorded),
  'notesReadySessions',(SELECT count(*) FROM notes),'threeQuestionChecks',(SELECT count(*) FROM checked),'threeQuestionLearners',(SELECT count(DISTINCT learner_id) FROM checked),
  'retestScheduled',(SELECT count(*) FROM retests),'retestObservedLearners',(SELECT count(DISTINCT learner_id) FROM observed),
  'retestCompletedWithin72hLearners',(SELECT count(DISTINCT learner_id) FROM observed WHERE state='complete' AND selected_answer IS NOT NULL AND completed_at>=due_at AND completed_at<=due_at+interval '72 hours'),
  'retestCompleted',(SELECT count(*) FROM retests WHERE state='complete' AND selected_answer IS NOT NULL AND completed_at<p_to),
  'repeatSessionLearners',(SELECT count(*) FROM repeated),
  'costs',jsonb_build_object('recorded',coalesce((SELECT sum(actual_cost) FROM priced WHERE state='settled'),0),'unknown',(SELECT count(*) FROM priced WHERE state='unknown'),'pending',(SELECT count(*) FROM priced WHERE state='reserved'),'total',CASE WHEN EXISTS(SELECT 1 FROM priced WHERE state IN ('unknown','reserved')) OR EXISTS(SELECT 1 FROM unpriced) THEN NULL ELSE coalesce((SELECT sum(actual_cost) FROM priced WHERE state='settled'),0) END,'unpricedCourseOperations',(SELECT count(*) FROM unpriced),'coverage','已结算检查和辅导账本；录课转写、课程笔记未完整核价，不能作为总费用')
 ) INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION console_course_loop_v1(timestamptz,timestamptz,uuid[]) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_read_v1(text,integer,integer,text,text,uuid)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION console_course_loop_v1(timestamptz,timestamptz,uuid[]) TO %I',r.rolname);
 END LOOP;
END $$;
