-- Evaluate membership inside a narrow definer function so unrelated financial
-- readers retain default-deny behavior without needing identity-table grants.
CREATE FUNCTION can_read_preparation_budget_attempt_v1(p_workspace uuid,p_learner uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT p_workspace=app_current_workspace_id() AND p_learner=app_current_learner_id()
 AND EXISTS (SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id
 WHERE m.workspace_id=p_workspace AND m.learner_id=app_current_learner_id()
 AND w.deleted_at IS NULL);
$$;
ALTER POLICY preparation_budget_attempt_read ON ai_budget_reservations
USING (can_read_preparation_budget_attempt_v1(workspace_id,learner_id));
