-- The preparation scheduler counts attempts that actually reached a paid provider.
-- Expose only the columns it needs, within the active learner/workspace boundary.
CREATE POLICY preparation_budget_attempt_read ON ai_budget_reservations FOR SELECT
USING (workspace_id=app_current_workspace_id() AND learner_id=app_current_learner_id()
 AND EXISTS (SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id
 WHERE m.workspace_id=ai_budget_reservations.workspace_id
 AND m.learner_id=app_current_learner_id() AND w.deleted_at IS NULL));
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles
 WHERE NOT rolsuper AND has_table_privilege(rolname,'learning_preparations','SELECT')
 AND has_table_privilege(rolname,'learning_preparations','UPDATE') LOOP
 EXECUTE format('GRANT SELECT (job_id,task_type,state) ON ai_budget_reservations TO %I',r.rolname);
 END LOOP;
END $$;
