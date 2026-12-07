-- A shared-workspace editor may request and read their own explicit check. This
-- does not expose another learner's private course notes or check reports.
CREATE POLICY course_check_private ON course_jobs FOR ALL
 USING(learner_id=app_current_learner_id() AND kind='note' AND input->>'mode'='ai-check' AND EXISTS(SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=course_jobs.workspace_id AND m.learner_id=app_current_learner_id() AND m.role IN('owner','editor') AND w.deleted_at IS NULL))
 WITH CHECK(learner_id=app_current_learner_id() AND kind='note' AND input->>'mode'='ai-check' AND EXISTS(SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=course_jobs.workspace_id AND m.learner_id=app_current_learner_id() AND m.role IN('owner','editor') AND w.deleted_at IS NULL));
CREATE POLICY course_check_private ON course_artifacts FOR ALL
 USING(learner_id=app_current_learner_id() AND kind='note' AND body->>'noteRole'='ai-check' AND EXISTS(SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=course_artifacts.workspace_id AND m.learner_id=app_current_learner_id() AND m.role IN('owner','editor') AND w.deleted_at IS NULL))
 WITH CHECK(learner_id=app_current_learner_id() AND kind='note' AND body->>'noteRole'='ai-check' AND EXISTS(SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=course_artifacts.workspace_id AND m.learner_id=app_current_learner_id() AND m.role IN('owner','editor') AND w.deleted_at IS NULL));
CREATE POLICY course_check_private ON course_artifact_versions FOR SELECT
 USING(learner_id=app_current_learner_id() AND body->>'noteRole'='ai-check' AND EXISTS(SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=course_artifact_versions.workspace_id AND m.learner_id=app_current_learner_id() AND m.role IN('owner','editor') AND w.deleted_at IS NULL));
