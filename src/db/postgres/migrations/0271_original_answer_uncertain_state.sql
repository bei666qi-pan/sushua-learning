-- Reveal only whether this authorized preparation has an unresolved answer
-- call, including calls made by another member of the same workspace.
CREATE FUNCTION original_answer_outcome_unknown_v1(p_preparation uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT EXISTS(
  SELECT 1 FROM learning_preparations p
  JOIN learning_batch_jobs h ON h.preparation_id=p.id AND h.workspace_id=p.workspace_id
  JOIN jobs j ON j.id=h.job_id AND j.workspace_id=p.workspace_id
  JOIN ai_budget_reservations r ON r.job_id=j.id AND r.workspace_id=p.workspace_id
  WHERE p.id=p_preparation AND p.workspace_id=app_current_workspace_id()
   AND EXISTS(SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id
    WHERE m.workspace_id=p.workspace_id AND m.learner_id=app_current_learner_id() AND w.deleted_at IS NULL)
   AND j.type='question.answer' AND j.state NOT IN ('queued','running','cancel_requested')
   AND r.task_type='question.validate' AND r.state IN ('reserved','unknown')
 )
$$;
REVOKE ALL ON FUNCTION original_answer_outcome_unknown_v1(uuid) FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper
  AND has_table_privilege(rolname,'learning_preparations','SELECT') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION original_answer_outcome_unknown_v1(uuid) TO %I',r.rolname);
 END LOOP;
END $$;
