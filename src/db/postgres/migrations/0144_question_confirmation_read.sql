-- Review state is readable by the same active owners/editors as the review API.
-- Writes still go exclusively through confirm_question_v1 and its validation.
CREATE POLICY question_confirmation_review_read ON question_confirmations
FOR SELECT USING (
  EXISTS (
    SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id
    WHERE m.workspace_id=question_confirmations.workspace_id
      AND m.learner_id=app_current_learner_id()
      AND m.role IN ('owner','editor') AND w.deleted_at IS NULL
  )
);
CREATE INDEX question_confirmations_version_idx
  ON question_confirmations(workspace_id,question_version_id);
