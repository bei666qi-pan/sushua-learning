-- Public-bank annotations are learner-owned and intentionally have no workspace.
-- Keep their original learner policy; apply the deletion fence only to course-scoped rows.
CREATE OR REPLACE FUNCTION learning_data_workspace_available(p_workspace uuid,p_learner uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT p_workspace IS NULL OR (
  EXISTS(SELECT 1 FROM workspaces WHERE id=p_workspace AND deleted_at IS NULL)
  AND NOT EXISTS(SELECT 1 FROM learning_data_erased_courses WHERE workspace_id=p_workspace AND learner_id=p_learner)
 )
$$;
