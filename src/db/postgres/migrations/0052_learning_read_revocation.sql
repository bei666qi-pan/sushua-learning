-- This predicate reveals only whether the caller is a member of an active workspace.
-- Definer rights avoid requiring direct workspaces/member table grants on every reader.
CREATE FUNCTION app_learning_workspace_active(p_workspace_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM workspaces w
    JOIN workspace_members m ON m.workspace_id=w.id
    WHERE w.id=p_workspace_id AND w.deleted_at IS NULL
      AND m.learner_id=app_current_learner_id()
      AND (app_current_workspace_id() IS NULL OR w.id=app_current_workspace_id())
  );
$$;

-- Restrictive policies combine with, never replace, the existing learner-only policies.
CREATE POLICY learning_workspace_active ON attempts AS RESTRICTIVE
  FOR SELECT USING (app_learning_workspace_active(workspace_id));
CREATE POLICY learning_workspace_active ON responses AS RESTRICTIVE
  FOR SELECT USING (app_learning_workspace_active(workspace_id));
CREATE POLICY learning_workspace_active ON mastery_states AS RESTRICTIVE
  FOR SELECT USING (app_learning_workspace_active(workspace_id));
CREATE POLICY learning_workspace_active ON mastery_events AS RESTRICTIVE
  FOR SELECT USING (app_learning_workspace_active(workspace_id));
CREATE POLICY learning_workspace_active ON error_events AS RESTRICTIVE
  FOR SELECT USING (app_learning_workspace_active(workspace_id));
